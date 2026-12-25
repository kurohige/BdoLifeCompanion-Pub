/**
 * The toast shown when a save fails. The text is a few sentences, so it stays
 * long enough to read (the toast default is 3 s). One place for the duration so
 * no call site repeats the number.
 */
import { writable, get } from "svelte/store";
import { dismissToast, showToast, toastStore } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";
import { waitForFile } from "./disk-wait";

export { SAVE_WAIT_MS } from "./disk-wait";

export const SAVE_FAILURE_TOAST_MS = 10_000;

const MAIN_LABEL = "main";
export const SAVE_FAILURE_EVENT = "save-failure";

interface SaveFailurePayload {
	message: string;
	key?: string;
}

/** A child window's "the save of this file hangs" (true), or "it works again". */
export const SAVE_SLOW_EVENT = "save-slow";
interface SaveSlowPayload {
	key: string;
	slow: boolean;
}

/** This window's label; null where there is no Tauri window (tests, a browser). */
function windowLabel(): string | null {
	try {
		return getCurrentWindow().label;
	} catch {
		return null;
	}
}

/**
 * Main window: show the save failures the scratchpad and the note editor send.
 * They go through `showSaveFailure` here, so a Clear All Data can still hold
 * them back by key.
 */
export async function listenForSaveFailures(): Promise<void> {
	await listen<SaveSlowPayload>(SAVE_SLOW_EVENT, (e) => {
		if (e.payload && typeof e.payload.key === "string") setSlow(e.payload.key, e.payload.slow === true);
	});
	await listen<SaveFailurePayload>(SAVE_FAILURE_EVENT, (e) => {
		if (e.payload && typeof e.payload.message === "string") showSaveFailure(e.payload.message, e.payload.key);
	});
}

/** Pending-save keys of the files whose save hangs: the user was told. */
const slow = new Set<string>();

function setSlow(key: string, isSlow: boolean): void {
	if (slow.has(key) === isSlow) return;
	if (isSlow) slow.add(key);
	else slow.delete(key);
	const window = windowLabel();
	if (window !== null && window !== MAIN_LABEL) {
		// Only the main window knows whether another window told the user already.
		void emit(SAVE_SLOW_EVENT, { key, slow: isSlow } satisfies SaveSlowPayload).catch(() => undefined);
	} else if (isSlow) {
		showSaveFailure(m.toast_save_slow({ label: pendingSaveLabel(key) }), key);
	}
}

/**
 * Run the write of a file and tell the user when the disk does not answer:
 * writes run off the UI thread, so nothing else would show it. Once per file,
 * whichever window or save waits for it, until a write comes back in time. The
 * write goes on, and the ones after it wait for it.
 */
export async function tellWhenSlow<T>(key: string, write: () => Promise<T>): Promise<T> {
	let late = false;
	try {
		return await waitForFile(key, write, () => {
			late = true;
			setSlow(key, true);
		});
	} finally {
		if (!late) setSlow(key, false);
	}
}

/** Messages waiting for the end of a clear; null when no clear runs. */
let held: { key: string; message: string }[] | null = null;

/**
 * Show an already-translated save-failure message as an error toast. `key` is
 * the pending-save key of what failed: with it, a message raised during "Clear
 * All Data" waits until the clear knows whether that data is still there.
 */
export function showSaveFailure(message: string, key?: string): void {
	// Only the main window draws toasts (the mini and medium widgets are the main
	// window in another size). The scratchpad and the note editor hand the
	// message to it, or a failed save there would say nothing at all.
	const window = windowLabel();
	if (window !== null && window !== MAIN_LABEL) {
		void emit(SAVE_FAILURE_EVENT, { message, key } satisfies SaveFailurePayload).catch(() => undefined);
		return;
	}
	if (held && key !== undefined) {
		held.push({ key, message });
		return;
	}
	// The quit warning says this already, and the widgets have room for one.
	if (key === "notes" && quitWarningShows()) return;
	showToast(message, "error", SAVE_FAILURE_TOAST_MS);
}

/**
 * Id of the toast "A note is not saved, press close again" (app-exit.ts), or
 * null. The mini widget has no room for a toast and draws a line instead.
 */
export const quitWarningStore = writable<string | null>(null);

function quitWarningShows(): boolean {
	const id = get(quitWarningStore);
	return id !== null && get(toastStore).some((t) => t.id === id);
}

/**
 * Main window: the app was asked to quit and a note is not saved. It takes the
 * place of the general message, and of an earlier warning: a new toast comes in
 * again with its full time, so a second warning is seen as one.
 */
export function showQuitWarning(): void {
	clearQuitWarning();
	const general = m.toast_save_failed({ label: pendingSaveLabel("notes") });
	for (const t of get(toastStore)) if (t.message === general) dismissToast(t.id);
	quitWarningStore.set(showToast(m.quit_note_unsaved(), "error", SAVE_FAILURE_TOAST_MS));
}

/** The note is saved, or gone: the message is not true any more. */
export function clearQuitWarning(): void {
	const id = get(quitWarningStore);
	quitWarningStore.set(null);
	if (id !== null) dismissToast(id);
}

/** "Clear All Data" starts: "it is kept until you close the app" may stop being true. */
export function holdSaveFailures(): void {
	held ??= [];
}

/**
 * The clear is over: show the messages about data that is still there, drop the
 * rest. `failed` are the keys the clear's own flush could not write; one that
 * raised no message itself (notes, settings, a repeated failure) gets one here.
 * `named` are the keys the clear's own message says are still being saved: "that
 * takes too long" on top of it would be the same thing twice.
 */
export function releaseSaveFailures(deleted: (key: string) => boolean, failed: string[], named: string[] = []): void {
	const waiting = (held ?? []).filter((w) => !named.includes(w.key));
	held = null;
	const quiet = failed.filter((key) => !waiting.some((w) => w.key === key));
	const all = [
		...waiting,
		...quiet.map((key) => ({ key, message: m.toast_save_failed({ label: pendingSaveLabel(key) }) })),
	];
	for (const message of new Set(all.filter((w) => !deleted(w.key)).map((w) => w.message))) showSaveFailure(message);
}

/**
 * The name a user knows a pending-save key by (the keys the stores register
 * with services/pending-saves). An unknown key shows as itself.
 */
export function pendingSaveLabel(key: string): string {
	switch (key) {
		case "inventory": return m.toast_label_inventory();
		case "planner": return m.toast_label_planner();
		case "craft-queue": return m.toast_label_craft_queue();
		case "weekly-tasks": return m.recovered_label_weekly_tasks();
		case "settings": return m.toast_label_settings();
		case "notes": return m.toast_label_notes();
		case "note-editor:drafts": return m.toast_label_notes();
		case "bartering:barter inventory": return m.recovered_label_barter_inventory();
		case "bartering:ship progress": return m.recovered_label_ship_progress();
		case "bartering:sailor roster": return m.recovered_label_sailor_roster();
		case "bartering-routes:map layout": return m.recovered_label_map_layout();
		case "bartering-routes:current route": return m.recovered_label_current_route();
		case "market-prices": return m.toast_label_prices();
		case "bartering:barter log": return m.recovered_label_barter_log();
		case "bartering-routes:route log": return m.recovered_label_route_log();
		case "crafting-log": return m.recovered_label_crafting_log();
		case "fishing-sessions": return m.recovered_label_fishing_sessions();
		case "gathering-sessions": return m.recovered_label_gathering_sessions();
		case "grinding-log": return m.recovered_label_grinding_log();
		case "hunting-log": return m.recovered_label_hunting_log();
		case "treasure-progress": return m.recovered_label_treasure_progress();
		case "loot:settings": return m.recovered_label_loot_settings();
		case "loot:current session": return m.recovered_label_loot_current_session();
		case "loot:log": return m.recovered_label_loot_log();
		default: return key;
	}
}

/**
 * The names of these files as one text, "Settings, Notes, and 12 more": at most
 * `max` names, then the number of the others (never "and 1 more": the name fits).
 */
export function fileNames(keys: string[], max: number, locale: string): string {
	const names = [...new Set(keys.map(pendingSaveLabel))];
	const shown = names.length > max + 1 ? [...names.slice(0, max), m.chrome_wait_more({ count: names.length - max })] : names;
	return new Intl.ListFormat(locale, { type: "conjunction" }).format(shown);
}
