//! Append-only diagnostic logger.
//!
//! Writes timestamped lines to `<app_data>/diagnostic.log`. Rotates when the
//! file passes 5 MB (renames to `diagnostic.log.old`, starts fresh). Each
//! write flushes immediately so a Task-Manager-kill recovery still preserves
//! the last lines before the freeze.
//!
//! Logging never waits for the disk: a line goes into a short queue and one
//! thread writes the queue to the file, in order. So a log file that does not
//! answer holds up neither the panic stop, nor the scanner, nor the answer to a
//! Windows shutdown. When the queue is full, newer lines are dropped and counted.
//!
//! Two entry points:
//! - `log(category, message)` for Rust call sites (scanner thread, commands).
//! - `diagnostic_log` Tauri command, exposed to the frontend for JS-side
//!   heartbeats + key-event logs.

use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static QUEUE: Queue = Queue::new(QUEUE_LINES);

const ROTATE_BYTES: u64 = 5_000_000;

/// Minutes of a busy loot session, well under 1 MB of lines.
const QUEUE_LINES: usize = 2000;

/// Lines on their way to the file. The lock is never held during disk work.
struct Queue {
    state: Mutex<QueueState>,
    added: Condvar,
    limit: usize,
}

struct QueueState {
    lines: VecDeque<String>,
    /// Not taken in since the queue was full.
    dropped: u64,
}

impl Queue {
    const fn new(limit: usize) -> Self {
        Self {
            state: Mutex::new(QueueState {
                lines: VecDeque::new(),
                dropped: 0,
            }),
            added: Condvar::new(),
            limit,
        }
    }

    fn lock(&self) -> MutexGuard<'_, QueueState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn push(&self, category: &str, message: &str) {
        let mut s = self.lock();
        if s.lines.len() >= self.limit {
            s.dropped += 1;
            return;
        }
        // Stamped under the lock, so the times in the file go up.
        let stamp = fmt_timestamp();
        if s.dropped > 0 {
            let lost = format!("[{}] [LOG] {} lines dropped: the log file did not answer", stamp, s.dropped);
            s.lines.push_back(lost);
            s.dropped = 0;
        }
        s.lines.push_back(format!("[{}] [{}] {}", stamp, category, message));
        self.added.notify_one();
    }

    /// Wait for the next line and take it out.
    fn next(&self) -> String {
        let mut s = self.lock();
        loop {
            if let Some(line) = s.lines.pop_front() {
                return line;
            }
            s = self.added.wait(s).unwrap_or_else(|p| p.into_inner());
        }
    }
}

/// One-time init from the app entry point. After this returns, `log()` and
/// the Tauri command write to `<data_dir>/diagnostic.log`.
pub fn init(data_dir: PathBuf) {
    let path = data_dir.join("diagnostic.log");
    if LOG_PATH.set(path.clone()).is_err() {
        return;
    }
    let started = std::thread::Builder::new().name("diagnostic-log".into()).spawn(move || {
        let _ = fs::create_dir_all(&data_dir);
        loop {
            append(&path, &QUEUE.next());
        }
    });
    if let Err(e) = started {
        eprintln!("No diagnostic log: {}", e);
    }
    // Record session start so the log is easy to scan after a freeze.
    log("BOOT", "diagnostic logger initialized");
}

/// Append a single line. Best-effort — never waits, never panics, never errors
/// out to the caller. Categories are short uppercase tags (`SCANNER`, `JS`,
/// `SAVE`, etc.) to make grep'ing easier in the resulting file.
pub fn log(category: &str, message: &str) {
    if LOG_PATH.get().is_some() {
        QUEUE.push(category, message);
    }
}

/// Only the writer thread comes here.
fn append(path: &Path, line: &str) {
    // Rotate if the current file is too large. We keep at most one rotation
    // so the cap on disk usage is ~10 MB total.
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > ROTATE_BYTES {
            let rotated = path.with_extension("log.old");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(path, &rotated);
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", line);
        let _ = f.flush();
    }
}

/// `HH:MM:SS.mmm` in UTC. Cheap; no external time crate needed. We render UTC
/// not local because the user copy-pastes this back to us and there's no need
/// to translate offsets when comparing to commit timestamps.
fn fmt_timestamp() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = dur.as_secs();
    let ms = dur.subsec_millis();
    let h = (total_secs / 3600) % 24;
    let m = (total_secs / 60) % 60;
    let s = total_secs % 60;
    format!("{:02}:{:02}:{:02}.{:03} UTC", h, m, s, ms)
}

// =====================================================================
// Tauri command — exposed to the JS frontend.
// =====================================================================

/// Not `async`, unlike the commands that use a data file: it only adds to the
/// queue, and on the UI thread the lines stay in the order they were sent.
#[tauri::command]
pub fn diagnostic_log(category: String, message: String) -> Result<(), String> {
    log(&category, &message);
    Ok(())
}

/// Read the current log content (for in-app display or copy-to-clipboard).
/// Returns up to the last `max_bytes` bytes so we don't ship a 10 MB string
/// back through Tauri IPC.
#[tauri::command]
pub async fn diagnostic_log_read(max_bytes: Option<usize>) -> Result<String, String> {
    let Some(path) = LOG_PATH.get() else {
        return Ok(String::new());
    };
    let cap = max_bytes.unwrap_or(200_000);
    crate::data_file::off_ui_thread("diagnostic log", move || read_tail(path, cap)).await
}

fn read_tail(path: &Path, cap: usize) -> Result<String, String> {
    let content = fs::read(path).map_err(|e| format!("read diagnostic log: {}", e))?;
    if content.len() <= cap {
        return String::from_utf8(content).map_err(|e| format!("decode log: {}", e));
    }
    // Take the tail. from_utf8_lossy handles the case where we sliced mid-
    // multibyte char — for diagnostics we'd rather show a stray replacement
    // char than error out.
    let tail = &content[content.len() - cap..];
    Ok(String::from_utf8_lossy(tail).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    const SOON: Duration = Duration::from_secs(10);

    fn texts(lines: &[String]) -> Vec<&str> {
        // "[time] [T] text"
        lines.iter().map(|l| l.splitn(3, "] ").nth(2).unwrap()).collect()
    }

    /// The file does not answer: logging returns, keeps a limited number of
    /// lines in order, and tells how many it could not keep.
    #[test]
    fn a_log_file_that_hangs_holds_up_nobody_and_keeps_the_order() {
        let queue: &'static Queue = Box::leak(Box::new(Queue::new(5)));
        let (release, hung) = mpsc::channel::<()>();
        let (wrote, written) = mpsc::channel();
        let (begin, begun) = mpsc::channel();
        std::thread::spawn(move || loop {
            let line = queue.next();
            let _ = begin.send(());
            let _ = hung.recv(); // an error once the sender is gone: the disk is back
            let _ = wrote.send(line);
        });
        let (tell, returned) = mpsc::channel();
        std::thread::spawn(move || {
            queue.push("T", "first");
            begun.recv().unwrap();
            for n in 1..=8 {
                queue.push("T", &n.to_string());
            }
            tell.send(queue.lock().lines.len()).unwrap();
        });
        assert_eq!(returned.recv_timeout(SOON), Ok(5), "came back, and the queue has its limit");
        drop(release);
        let mut lines: Vec<String> = (0..6).map(|_| written.recv_timeout(SOON).unwrap()).collect();
        queue.push("T", "after");
        lines.extend((0..2).map(|_| written.recv_timeout(SOON).unwrap()));
        assert_eq!(
            texts(&lines),
            ["first", "1", "2", "3", "4", "5", "3 lines dropped: the log file did not answer", "after"]
        );
    }

    #[test]
    fn lines_of_several_threads_each_keep_their_order() {
        let queue: &'static Queue = Box::leak(Box::new(Queue::new(10_000)));
        let threads = ["a", "b", "c"].map(|who| {
            std::thread::spawn(move || (0..500).for_each(|n| queue.push(who, &n.to_string())))
        });
        threads.into_iter().for_each(|t| t.join().unwrap());
        let lines: Vec<String> = (0..1500).map(|_| queue.next()).collect();
        for who in ["a", "b", "c"] {
            let tag = format!("[{}] ", who);
            let numbers: Vec<usize> =
                lines.iter().filter_map(|l| l.split_once(&tag)).map(|(_, n)| n.parse().unwrap()).collect();
            assert_eq!(numbers, (0..500).collect::<Vec<_>>());
        }
    }

    #[test]
    fn append_writes_a_line_and_starts_a_new_file_when_the_old_one_is_full() {
        let dir = std::env::temp_dir().join(format!("bdo-diagnostic-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("diagnostic.log");
        append(&path, "one");
        append(&path, "two");
        assert_eq!(fs::read_to_string(&path).unwrap(), "one\ntwo\n");
        OpenOptions::new().write(true).open(&path).unwrap().set_len(ROTATE_BYTES + 1).unwrap();
        append(&path, "three");
        assert_eq!(fs::read_to_string(&path).unwrap(), "three\n");
        assert_eq!(fs::metadata(dir.join("diagnostic.log.old")).unwrap().len(), ROTATE_BYTES + 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
