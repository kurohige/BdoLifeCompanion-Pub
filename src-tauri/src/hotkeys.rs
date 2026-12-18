//! Global hotkeys: Ctrl+Shift+L (click-through), Ctrl+Shift+End (loot
//! scanner panic-stop) and Ctrl+Alt+N (bring our own scratchpad forward).
//!
//! They used to be passed to the global-shortcut plugin's builder, which
//! registers them inside the plugin's `setup` with `?`. A key combination
//! another program already holds (or a second copy of this app) then failed
//! plugin initialisation, `run()` returned an error and the `.expect` aborted
//! the launch — with no console in a release build, so the app just never
//! opened. Now they are registered after startup, one by one; a failure is
//! logged, remembered here and shown to the user, and the app carries on.
//!
//! Without the panic-stop the loot scanner refuses to start (see
//! `ensure_panic_stop`): the hotkey is one of the safety bounds of the OCR
//! carve-out in CLAUDE.md, and running without it is not this module's call.

use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

pub fn toggle_click_through() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyL)
}

/// Picked End (rather than F8 or similar) because BDO uses every F-key.
pub fn loot_panic_stop() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::End)
}

/// Ctrl+Alt+N, not Ctrl+N: a global Ctrl+N would take "new" away from every
/// other program on the machine (owner, 2026-12-13). In-app Ctrl+N still
/// works through the webview's own keydown handler.
pub fn new_note() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN)
}

/// The event `summon_scratchpad` emits; the payload is the label of the
/// window that should focus its composer ("scratchpad" or "main").
pub const SCRATCHPAD_SUMMON_EVENT: &str = "scratchpad-summon";

#[derive(Serialize, Clone, Copy, Default, Debug, PartialEq)]
pub struct HotkeyStatus {
    /// Registration has been attempted (false only in the first moments of a launch).
    pub checked: bool,
    pub click_through: bool,
    pub panic_stop: bool,
    pub new_note: bool,
}

#[derive(Default)]
pub struct HotkeyState(Mutex<HotkeyStatus>);

impl HotkeyState {
    pub fn get(&self) -> HotkeyStatus {
        *self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn set(&self, status: HotkeyStatus) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = status;
    }
}

fn try_register<R: Runtime>(app: &AppHandle<R>, shortcut: Shortcut, name: &str) -> bool {
    let gs = app.global_shortcut();
    if gs.is_registered(shortcut) {
        return true;
    }
    match gs.register(shortcut) {
        Ok(()) => true,
        Err(e) => {
            crate::diagnostic::log(
                "HOTKEY",
                &format!("could not register {} ({}); continuing without it", name, e),
            );
            false
        }
    }
}

/// Register the hotkeys, record the result and announce it (`hotkey-status`).
/// Called from a background thread right after startup, so it never blocks
/// or fails the launch.
pub fn register_all<R: Runtime>(app: &AppHandle<R>) {
    let status = HotkeyStatus {
        checked: true,
        click_through: try_register(app, toggle_click_through(), "Ctrl+Shift+L"),
        panic_stop: try_register(app, loot_panic_stop(), "Ctrl+Shift+End"),
        new_note: try_register(app, new_note(), "Ctrl+Alt+N"),
    };
    app.state::<HotkeyState>().set(status);
    let _ = app.emit("hotkey-status", status);
}

/// Ctrl+Alt+N: bring this app's own scratchpad forward and ask it to focus
/// its composer. The detached pad window when it exists, otherwise the main
/// window (where the docked pad lives; its webview opens the pad if needed).
///
/// Only this app's own windows are touched (unminimize, show, focus), and the
/// only output is an event to this app's own webviews. No input is sent to
/// any other window, and no other process or window is looked up.
pub fn summon_scratchpad<R: Runtime>(app: &AppHandle<R>) {
    let (label, win) = match app.get_webview_window("scratchpad") {
        Some(w) => ("scratchpad", w),
        None => match app.get_webview_window("main") {
            Some(w) => ("main", w),
            None => return,
        },
    };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit(SCRATCHPAD_SUMMON_EVENT, label);
}

/// Called before the loot scanner starts. Retries the panic-stop once (the
/// program holding it may have let go since launch); errors if it is still
/// unavailable. The error string starts with a fixed code the frontend matches.
pub fn ensure_panic_stop<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<HotkeyState>();
    let mut status = state.get();
    if status.panic_stop {
        return Ok(());
    }
    status.panic_stop = try_register(app, loot_panic_stop(), "Ctrl+Shift+End");
    status.checked = true;
    state.set(status);
    let _ = app.emit("hotkey-status", status);
    if status.panic_stop {
        Ok(())
    } else {
        Err("PANIC_STOP_UNAVAILABLE: Ctrl+Shift+End is held by another program, so the loot scanner will not start.".to_string())
    }
}

#[tauri::command]
pub fn hotkey_status(state: tauri::State<'_, HotkeyState>) -> HotkeyStatus {
    state.get()
}
