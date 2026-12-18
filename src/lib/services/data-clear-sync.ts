/**
 * Cross-window "Clear All Data" (main window -> scratchpad, note editor).
 *
 * Only the main window runs Settings. The other windows hold nothing but notes
 * (and settings, which survive a clear), so they only matter when the user
 * ticked "Also delete my notes". Before the delete, the main window asks them
 * to WRITE what they hold (services/app-exit, flushChildWindowsForBackup): a
 * clear that fails then loses no note. Once notes.json is really gone it sends
 * this event, and they drop what they began to hold meanwhile. When the notes
 * stay, no event is sent and the windows go on as they were: nothing here puts
 * them on hold.
 *
 * Loot picker: no data stores, nothing to drop.
 */

import { discardPendingSaves } from "./pending-saves";

export const DATA_CLEAR_EVENT = "data-cleared";

/** Sent only after the notes were deleted. */
export interface DataClearPayload {
	source: string;
}

/**
 * Does a pending write survive the clear? Settings and loot always do; a
 * waiting note edit does unless the notes were deleted; and so does the write
 * of any file that could not be deleted (`keptKeys`). Used by every window,
 * main included.
 */
export function survivesClear(key: string, notesDeleted: boolean, keptKeys: ReadonlySet<string> = new Set()): boolean {
	// Clear All Data keeps the loot files (loot_settings, loot_current,
	// loot_log are not in CLEAR_ALL_DATA_FILES and the clear does not reset the
	// loot stores), so a pending loot write is still valid.
	return key === "settings" || key.startsWith("loot:") || (key === "notes" && !notesDeleted) || keptKeys.has(key);
}

/** Apply the event to this window's pending writes. Returns whether it dropped any. */
export function applyDataClear(payload: DataClearPayload | undefined, myLabel: string): boolean {
	if (!payload || payload.source === myLabel) return false;
	discardPendingSaves((key) => !survivesClear(key, true));
	return true;
}

/** Main window: tell the other windows that the notes were deleted. */
export async function announceDataClear(): Promise<void> {
	try {
		const { emit } = await import("@tauri-apps/api/event");
		const { getCurrentWindow } = await import("@tauri-apps/api/window");
		await emit(DATA_CLEAR_EVENT, { source: getCurrentWindow().label } satisfies DataClearPayload);
	} catch (e) {
		console.error("Failed to announce data clear:", e);
	}
}

/** Scratchpad and note editor windows: drop pending writes when main clears. */
export async function listenForDataClear(): Promise<void> {
	const { listen } = await import("@tauri-apps/api/event");
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	const myLabel = getCurrentWindow().label;
	await listen<DataClearPayload>(DATA_CLEAR_EVENT, (e) => {
		applyDataClear(e.payload, myLabel);
	});
}
