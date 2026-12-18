//! Saving the last changes when Windows shuts down, restarts or signs out.
//!
//! Windows then sends WM_QUERYENDSESSION ("may I?") and WM_ENDSESSION ("it
//! ends") to every top-level window, and no close request. The window library
//! (tao) lets the question pass, and on WM_ENDSESSION it tears its event loop
//! down inside that message. From then on no webview can call Rust any more, so
//! every change still inside a save debounce was lost.
//!
//! So this module has a hidden window of its own, on its own thread: while its
//! answer to the question waits, the main thread is free and the webviews can
//! save. Nothing of tao's windows is hooked or replaced. The frontend half is
//! `services/session-end.ts`; it only writes, so a shutdown that another
//! program cancels leaves the app as it was.
//!
//! The answer is always yes, after `SAVE_LIMIT` at the latest: well under the
//! 5 seconds after which Windows tells the user that an app holds it up.

use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Longest wait for the frontend. Its own limit (SESSION_SAVE_LIMIT_MS) is shorter.
const SAVE_LIMIT: Duration = Duration::from_millis(1800);

/// Tells the main window to save; the payload is the request id it answers with.
pub const SESSION_ENDING_EVENT: &str = "session-ending";

#[derive(Default)]
struct GateState {
    /// The main window has loaded and answers. Before that there is nothing to save.
    listening: bool,
    asked: u64,
    /// The last request that was answered.
    answered: u64,
}

/// Where the hidden window's thread waits for the frontend's answer.
#[derive(Default)]
pub struct SaveGate {
    state: Mutex<GateState>,
    changed: Condvar,
}

impl SaveGate {
    fn lock(&self) -> MutexGuard<'_, GateState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn set_listening(&self) {
        self.lock().listening = true;
    }

    fn answer(&self, id: u64) {
        let mut s = self.lock();
        s.answered = s.answered.max(id);
        self.changed.notify_all();
    }

    /// Ask through `ask` and wait for that request's answer. True: answered in time.
    fn ask_and_wait(&self, limit: Duration, ask: impl FnOnce(u64) -> bool) -> bool {
        let id = {
            let mut s = self.lock();
            if !s.listening {
                return false;
            }
            s.asked += 1;
            s.asked
        };
        // Not under the lock: the answer needs it.
        if !ask(id) {
            return false;
        }
        let (s, _) = self
            .changed
            .wait_timeout_while(self.lock(), limit, |s| s.answered < id)
            .unwrap_or_else(|p| p.into_inner());
        s.answered >= id
    }
}

/// The main window can save on request from now on.
#[tauri::command]
pub fn session_end_listening(gate: tauri::State<'_, SaveGate>) {
    gate.set_listening();
}

/// The main window is done with request `id`.
#[tauri::command]
pub fn session_end_saved(id: u64, gate: tauri::State<'_, SaveGate>) {
    gate.answer(id);
}

/// Windows asks whether the session may end: let the frontend save first.
fn save_before_session_end(app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    let start = Instant::now();
    let answered = app
        .state::<SaveGate>()
        .ask_and_wait(SAVE_LIMIT, |id| app.emit(SESSION_ENDING_EVENT, id).is_ok());
    crate::diagnostic::log(
        "EXIT",
        &format!(
            "windows session end asked; saved={} in {}ms",
            answered,
            start.elapsed().as_millis()
        ),
    );
}

#[cfg(not(windows))]
pub fn watch(_app: tauri::AppHandle) {}

/// Start the hidden window. When that fails the app works as before, without this save.
#[cfg(windows)]
pub fn watch(app: tauri::AppHandle) {
    let started = std::thread::Builder::new()
        .name("session-end".into())
        .spawn(move || {
            if let Err(e) = hidden_window::run(Box::new(move || save_before_session_end(&app))) {
                crate::diagnostic::log("EXIT", &format!("no save on windows session end: {}", e));
            }
        });
    if let Err(e) = started {
        crate::diagnostic::log("EXIT", &format!("no save on windows session end: {}", e));
    }
}

#[cfg(windows)]
mod hidden_window {
    use std::sync::OnceLock;
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW, MSG,
        WM_CLOSE, WM_ENDSESSION, WM_QUERYENDSESSION, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_POPUP,
    };

    type OnQuery = Box<dyn Fn() + Send + Sync>;
    static ON_QUERY: OnceLock<OnQuery> = OnceLock::new();

    /// Create the window and serve its messages until the process ends.
    pub fn run(on_query: OnQuery) -> Result<(), String> {
        ON_QUERY
            .set(on_query)
            .map_err(|_| "already running".to_string())?;
        // SAFETY: plain window creation and message loop, all on this thread. The
        // class name and the title are static, and no pointer is kept in the window.
        unsafe {
            let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
            let class = w!("BdoLifeCompanionSessionEnd");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance.into(),
                lpszClassName: class,
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 {
                return Err(windows::core::Error::from_win32().to_string());
            }
            // Top-level, never shown: Windows sends nothing about the session
            // to a message-only window.
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class,
                w!("BDO Life Companion"),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                instance,
                None,
            )
            .map_err(|e| e.to_string())?;
            let mut msg = MSG::default();
            // 0: quit, -1: error.
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                DispatchMessageW(&msg);
            }
        }
        Ok(())
    }

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_QUERYENDSESSION => {
                // A panic must not cross into Windows; the answer is yes anyway.
                let _ = std::panic::catch_unwind(|| {
                    if let Some(on_query) = ON_QUERY.get() {
                        on_query();
                    }
                });
                LRESULT(1)
            }
            // Ends or not: everything was done at the question.
            WM_ENDSESSION => LRESULT(0),
            // Goes with the process, not before (a program that closes every window).
            WM_CLOSE => LRESULT(0),
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const SHORT: Duration = Duration::from_millis(60);

    fn listening() -> Arc<SaveGate> {
        let gate = Arc::new(SaveGate::default());
        gate.set_listening();
        gate
    }

    #[test]
    fn returns_as_soon_as_the_frontend_answers() {
        let gate = listening();
        let other = gate.clone();
        let start = Instant::now();
        assert!(gate.ask_and_wait(Duration::from_secs(10), move |id| {
            std::thread::spawn(move || other.answer(id));
            true
        }));
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn an_answer_that_comes_before_the_wait_counts() {
        let gate = listening();
        assert!(gate.ask_and_wait(SHORT, |id| {
            gate.answer(id);
            true
        }));
    }

    #[test]
    fn gives_up_at_the_limit() {
        let gate = listening();
        let start = Instant::now();
        assert!(!gate.ask_and_wait(SHORT, |_| true));
        assert!(start.elapsed() >= SHORT);
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn does_not_ask_or_wait_before_the_frontend_listens() {
        let gate = SaveGate::default();
        let start = Instant::now();
        assert!(!gate.ask_and_wait(Duration::from_secs(10), |_| panic!("asked")));
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_late_answer_to_a_cancelled_shutdown_does_not_count_for_the_next() {
        let gate = listening();
        let mut first = 0;
        assert!(!gate.ask_and_wait(SHORT, |id| {
            first = id;
            true
        }));
        assert!(!gate.ask_and_wait(SHORT, |_| {
            gate.answer(first);
            true
        }));
    }

    #[test]
    fn a_failed_question_is_not_waited_for() {
        let gate = listening();
        let start = Instant::now();
        assert!(!gate.ask_and_wait(Duration::from_secs(10), |_| false));
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
