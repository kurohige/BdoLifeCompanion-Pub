//! The app's data files, and the one way a command may touch one.
//!
//! A command without `async` runs on the UI thread, so a disk that does not
//! answer froze every window, kept the app from quitting and Windows from
//! shutting down. Every command that reads or writes a data file therefore takes
//! the file's turn (`DataFile::in_turn`) and works on a thread of its own.
//!
//! On the UI thread two commands could never overlap. The turn gives that back
//! per file: save, load, recovery of a corrupt file, migration and "Clear All
//! Data" of one file follow each other, strictly in the order they came. Files do
//! not wait for each other, so one that hangs holds up nothing else.
//!
//! Never take a second turn inside a turn: that is what keeps this free of
//! deadlocks, whatever order the files are used in.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{de::DeserializeOwned, Serialize};
use tauri::async_runtime::{spawn_blocking, Mutex};

use crate::{atomic_write, ensure_app_data_dir, load_json_with_recovery};

pub(crate) struct DataFile {
    pub name: &'static str,
    /// What error texts and the notice about a recovered file call it.
    pub label: &'static str,
    /// Counts the writes of this run. Notes and settings use the count as the
    /// revision their change events carry; nothing persists it.
    ///
    /// The async lock on purpose: it lets waiters in strictly in the order they
    /// came (the standard one does not, so an older save could land last), and
    /// one that waits holds no thread.
    turn: Mutex<u64>,
}

macro_rules! data_files {
    ($($id:ident = $name:literal, $label:literal;)*) => {
        $(pub(crate) static $id: DataFile = DataFile::new($name, $label);)*

        /// The data file with this file name.
        pub(crate) fn data_file(name: &str) -> Option<&'static DataFile> {
            match name {
                $($name => Some(&$id),)*
                // Archive of barter_log.json, written by its migration.
                "barter_log.legacy.json" => Some(&BARTER_LOG),
                _ => None,
            }
        }
    };
}

data_files! {
    SETTINGS = "settings.json", "settings";
    NOTES = "notes.json", "notes";
    INVENTORY = "inventory.csv", "inventory";
    CRAFTING_LOG = "crafting_log.json", "crafting log";
    GRINDING_LOG = "grinding_log.json", "grinding log";
    HUNTING_LOG = "hunting_log.json", "hunting log";
    PLANNER = "planner.json", "planner";
    CRAFT_QUEUE = "craft_queue.json", "craft queue";
    TREASURE_PROGRESS = "treasure_progress.json", "treasure progress";
    BARTER_INVENTORY = "barter_inventory.json", "barter inventory";
    BARTER_LOG = "barter_log.json", "barter log";
    BARTER_ROUTE_CURRENT = "barter_route_current.json", "current route";
    BARTER_ROUTE_LOG = "barter_route_log.json", "route log";
    BARTER_MAP_LAYOUT = "barter_map_layout.json", "map layout";
    SHIP_PROGRESS = "ship_progress.json", "ship progress";
    SAILOR_ROSTER = "sailor_roster.json", "sailor roster";
    WEEKLY_TASKS = "weekly_tasks.json", "weekly tasks";
    MARKET_PRICES = "market_prices.json", "market prices";
    LOOT_SETTINGS = "loot_settings.json", "loot settings";
    LOOT_CURRENT = "loot_current.json", "loot current session";
    LOOT_LOG = "loot_log.json", "loot log";
    // The extension is the one of the imported file.
    BOSS_SOUND = "boss_alert_sound", "boss alert sound";
    // Left by a feature that is gone; only "Clear All Data" touches it.
    ANNOUNCEMENTS_CACHE = "announcements_cache.json", "announcements cache";
}

/// Run `work` on a thread that may wait for the disk: neither the UI thread nor
/// one of the few that serve the async commands.
pub(crate) async fn off_ui_thread<T: Send + 'static>(
    what: &str,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    spawn_blocking(work)
        .await
        .map_err(|e| format!("The task for {} failed: {}", what, e))?
}

impl DataFile {
    pub(crate) const fn new(name: &'static str, label: &'static str) -> Self {
        Self {
            name,
            label,
            turn: Mutex::const_new(0),
        }
    }

    /// Run `work` (anything that touches this file, with its write count) when
    /// its turn comes, off the UI thread.
    pub(crate) async fn in_turn<T: Send + 'static>(
        &'static self,
        work: impl FnOnce(&mut u64) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let mut writes = self.turn.lock().await;
        // The turn moves along and ends with the work, also when that panics.
        off_ui_thread(self.label, move || work(&mut writes)).await
    }

    /// The file's content, or the default when it is missing or corrupt. Caller has the turn.
    pub(crate) fn read<T: DeserializeOwned>(&self, dir: &Path, default: impl FnOnce() -> T) -> Result<T, String> {
        load_json_with_recovery(&dir.join(self.name), self.label, default)
    }

    /// Replace the file's content. Caller has the turn.
    pub(crate) fn write(&self, dir: &Path, data: &impl Serialize) -> Result<(), String> {
        let content = serde_json::to_string_pretty(data)
            .map_err(|e| format!("Failed to serialize {}: {}", self.label, e))?;
        atomic_write(&dir.join(self.name), content).map_err(|e| format!("Failed to write {}: {}", self.label, e))
    }

    pub(crate) async fn load<T: DeserializeOwned + Send + 'static>(
        &'static self,
        default: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, String> {
        self.in_turn(move |_| self.read(&ensure_app_data_dir()?, default)).await
    }

    pub(crate) async fn save<T: Serialize + Send + 'static>(&'static self, data: T) -> Result<(), String> {
        self.in_turn(move |_| self.write(&ensure_app_data_dir()?, &data)).await
    }

    /// Delete `path` (this file, or one that shares its turn), unless `decided` is
    /// set by then: the caller gave up and said the file stays. True: it is gone.
    ///
    /// The deletion counts as a write: a window still holding the old notes then
    /// has its late save refused instead of putting them back. A file that could
    /// not be deleted did not change, so nothing is counted and that save goes through.
    pub(crate) async fn delete(&'static self, path: PathBuf, decided: Arc<AtomicBool>) -> bool {
        self.in_turn(move |writes| {
            if decided.swap(true, Ordering::SeqCst) {
                return Ok(false);
            }
            // No `exists()` first: it also says "no" for a file it cannot look at.
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to delete {}: {}", path.display(), e)),
            }
            *writes += 1;
            Ok(true)
        })
        .await
        .unwrap_or_else(|e| {
            eprintln!("{}", e);
            false
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clear_data;
    use std::fs;
    use std::future::{poll_fn, Future};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use tauri::async_runtime::{block_on, spawn, JoinHandle};

    const SOON: Duration = Duration::from_secs(10);
    const A_MOMENT: Duration = Duration::from_millis(200);

    /// A data file of this test alone.
    fn file(name: &'static str) -> &'static DataFile {
        Box::leak(Box::new(DataFile::new(name, name)))
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bdo-data-file-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// `save` and `load`, in a folder of the test.
    async fn save(file: &'static DataFile, dir: PathBuf, data: i32) -> Result<(), String> {
        file.in_turn(move |_| file.write(&dir, &data)).await
    }
    async fn load(file: &'static DataFile, dir: PathBuf) -> Result<i32, String> {
        file.in_turn(move |_| file.read(&dir, || -1)).await
    }

    /// Start `work` as the runtime does. Returns when it runs or waits for its turn.
    async fn start<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static) -> JoinHandle<T> {
        let (tell, mut started) = tauri::async_runtime::channel(1);
        let task = spawn(async move {
            let mut work = Box::pin(work);
            let mut first = Some(tell);
            poll_fn(move |cx| {
                let now = work.as_mut().poll(cx);
                drop(first.take());
                now
            })
            .await
        });
        let _: Option<()> = started.recv().await;
        task
    }

    /// Work in the file's turn whose disk does not answer until the sender is dropped.
    /// Returns once it has the turn.
    async fn hang(file: &'static DataFile) -> mpsc::Sender<()> {
        let (release, hung) = mpsc::channel::<()>();
        let work = file.in_turn(move |_| {
            let _ = hung.recv();
            Ok(())
        });
        drop(start(work).await);
        release
    }

    /// Nothing that asks is held: not the thread that asks (the UI thread), not
    /// the threads of the async commands however many saves wait, and no other file.
    #[test]
    fn a_file_that_hangs_holds_up_no_thread_and_no_other_file() {
        let dir = temp_dir("hang");
        let (stuck, other) = (file("stuck.json"), file("other.json"));
        let (tell, done) = mpsc::channel();
        let asking = std::thread::spawn({
            let dir = dir.clone();
            move || {
                block_on(async {
                    let release = hang(stuck).await;
                    let waiting: Vec<_> = (0..200).map(|n| spawn(save(stuck, dir.clone(), n))).collect();
                    let saved = spawn(save(other, dir.clone(), 7)).await.unwrap();
                    let loaded = spawn(load(other, dir.clone())).await.unwrap();
                    tell.send((saved, loaded, dir.join("stuck.json").exists())).unwrap();
                    drop(release);
                    for w in waiting {
                        w.await.unwrap().unwrap();
                    }
                })
            }
        });
        assert_eq!(done.recv_timeout(SOON), Ok((Ok(()), Ok(7), false)));
        asking.join().unwrap();
        assert!(dir.join("stuck.json").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn saves_and_loads_of_one_file_follow_each_other_in_order() {
        let dir = temp_dir("order");
        let f = file("order.json");
        let seen = block_on(async {
            let release = hang(f).await;
            let mut loads = Vec::new();
            for n in 1..=20 {
                drop(start(save(f, dir.clone(), n)).await);
                loads.push(start(load(f, dir.clone())).await);
            }
            drop(release);
            let mut seen = Vec::new();
            for l in loads {
                seen.push(l.await.unwrap().unwrap());
            }
            seen
        });
        assert_eq!(seen, (1..=20).collect::<Vec<_>>());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_crash_is_an_error_and_lets_the_next_one_in() {
        let dir = temp_dir("crash");
        let f = file("crash.json");
        block_on(async {
            assert!(f.in_turn::<()>(|_| panic!("a test crash")).await.is_err());
            save(f, dir.clone(), 1).await.unwrap();
        });
        let _ = fs::remove_dir_all(dir);
    }

    /// Setting a corrupt file aside and a save that came meanwhile: the save must
    /// not be the file that is moved away.
    #[test]
    fn a_save_waits_until_a_corrupt_file_is_set_aside() {
        let dir = temp_dir("corrupt");
        let f = file("corrupt.json");
        fs::write(dir.join(f.name), "{ not json").unwrap();
        block_on(async {
            let release = hang(f).await;
            let loading = start(load(f, dir.clone())).await;
            let saving = start(save(f, dir.clone(), 5)).await;
            drop(release);
            assert_eq!(loading.await.unwrap(), Ok(-1));
            saving.await.unwrap().unwrap();
            assert_eq!(load(f, dir.clone()).await, Ok(5));
        });
        let aside = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).find(|p| !p.ends_with(f.name));
        assert_eq!(fs::read_to_string(aside.unwrap()).unwrap(), "{ not json");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_clear_takes_what_was_saved_before_it_and_leaves_what_comes_after() {
        let dir = temp_dir("clear-order");
        let (before, after) = (file("before.json"), file("after.json"));
        block_on(async {
            let releases = [hang(before).await, hang(after).await];
            let old = start(save(before, dir.clone(), 1)).await;
            let clear = start({
                let dir = dir.clone();
                async move { clear_data(&dir, vec![("before.json", before), ("after.json", after)], SOON).await }
            })
            .await;
            // The deletes are tasks of their own: let them queue up.
            std::thread::sleep(A_MOMENT);
            let new = start(save(after, dir.clone(), 2)).await;
            drop(releases);
            old.await.unwrap().unwrap();
            assert!(clear.await.unwrap().is_empty());
            new.await.unwrap().unwrap();
        });
        assert!(!dir.join("before.json").exists());
        assert_eq!(fs::read_to_string(dir.join("after.json")).unwrap(), "2");
        let _ = fs::remove_dir_all(dir);
    }

    /// The frontend holds every save back during a clear, so it must end.
    #[test]
    fn a_clear_gives_up_on_a_file_that_hangs_and_then_leaves_it_alone() {
        let dir = temp_dir("clear-hang");
        let (stuck, other) = (file("stuck.json"), file("other.json"));
        for f in [stuck, other] {
            fs::write(dir.join(f.name), "1").unwrap();
        }
        block_on(async {
            let release = hang(stuck).await;
            let start = Instant::now();
            let kept = clear_data(&dir, vec![("stuck.json", stuck), ("other.json", other)], A_MOMENT).await;
            assert!(start.elapsed() < SOON);
            assert_eq!(kept, ["stuck.json"]);
            assert!(!dir.join("other.json").exists());
            drop(release);
            assert_eq!(load(stuck, dir.clone()).await, Ok(1), "said to be there, so it stays");
        });
        let _ = fs::remove_dir_all(dir);
    }
}
