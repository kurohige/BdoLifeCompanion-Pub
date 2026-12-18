/**
 * Global hotkey availability (see src-tauri/src/hotkeys.rs).
 *
 * Rust registers Ctrl+Shift+L (click-through), Ctrl+Shift+End (loot
 * panic-stop) and Ctrl+Alt+N (scratchpad) after startup. If another program
 * already holds one, the app still opens — and this tells the user once, in
 * the main window, which hotkey they do not have. Without the panic-stop the
 * loot scanner refuses to start (`isPanicStopUnavailableError`).
 */

import { invoke } from "@tauri-apps/api/core";
import { writable } from "svelte/store";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";

interface HotkeyStatus {
	checked: boolean;
	click_through: boolean;
	panic_stop: boolean;
	new_note: boolean;
}

/**
 * Whether Ctrl+Alt+N is ours this session. The titlebar pill and the pad's
 * composer name the global key only while it is true, so a hint never
 * promises a shortcut another program took. False until registration reports.
 */
export const newNoteHotkeyStore = writable(false);

const TOAST_MS = 10000;
let announced = { click_through: false, panic_stop: false, new_note: false };

function record(status: HotkeyStatus): void {
	if (!status.checked) return;
	newNoteHotkeyStore.set(status.new_note === true);
}

function announce(status: HotkeyStatus): void {
	record(status);
	if (!status.checked) return;
	if (!status.click_through && !announced.click_through) {
		announced.click_through = true;
		showToast(m.hotkey_click_through_unavailable(), "error", TOAST_MS);
	}
	if (!status.panic_stop && !announced.panic_stop) {
		announced.panic_stop = true;
		showToast(m.hotkey_panic_stop_unavailable(), "error", TOAST_MS);
	}
	if (status.new_note === false && !announced.new_note) {
		announced.new_note = true;
		showToast(m.hotkey_new_note_unavailable(), "error", TOAST_MS);
	}
}

/**
 * Main window, once at startup: subscribe to `hotkey-status`, then ask for the
 * current state (registration may finish before or after this runs).
 */
export async function watchHotkeyStatus(): Promise<void> {
	try {
		const { listen } = await import("@tauri-apps/api/event");
		await listen<HotkeyStatus>("hotkey-status", (e) => announce(e.payload));
		announce(await invoke<HotkeyStatus>("hotkey_status"));
	} catch (e) {
		console.warn("Could not read hotkey status:", e);
	}
}

/**
 * Other windows (the detached pad): keep `newNoteHotkeyStore` current without
 * any toast — the main window already told the user once.
 */
export async function trackHotkeyStatus(): Promise<void> {
	try {
		const { listen } = await import("@tauri-apps/api/event");
		await listen<HotkeyStatus>("hotkey-status", (e) => record(e.payload));
		record(await invoke<HotkeyStatus>("hotkey_status"));
	} catch (e) {
		console.warn("Could not read hotkey status:", e);
	}
}

/** The error `loot_start_scan` returns when the panic-stop is not registered. */
export function isPanicStopUnavailableError(err: unknown): boolean {
	return String(err).includes("PANIC_STOP_UNAVAILABLE");
}
