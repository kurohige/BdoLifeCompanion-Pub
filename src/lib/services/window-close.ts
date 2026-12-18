/**
 * Closing the detached scratchpad or the note editor.
 *
 * Every way of closing one of these windows (its ✕, Alt+F4, the taskbar, the
 * editor closing itself when its note is gone) arrives as one close request,
 * and all of them end in `requestClose()`:
 *
 *   - the notes are written: the window goes;
 *   - the write fails, or does not return within CLOSE_SAVE_LIMIT_MS: the window
 *     STAYS, with the text, and `closeBlockStore` makes it show
 *     NotesUnsavedBar.svelte: save and close, or close without saving (owner,
 *     2026-12-16).
 *
 * Closing again only tries to save again; the one thing that throws the change
 * away is `closeWithoutSaving()`. That one waits for nothing, so the window can
 * always be closed, also when no save ever returns.
 *
 * Quitting the app does not come through here: the main window asks whether the
 * notes are saved, warns once when they are not, and destroys these windows
 * (app-exit.ts). It is never this window that holds the app.
 */

import { writable } from "svelte/store";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { discardPendingSaves } from "./pending-saves";
import { isNoteKey, owesNotes, saveNotes, whenNotesSaved, within } from "./unsaved-notes";
import { flushSettings } from "$lib/stores/settings";
import { dropUnsavedNoteEdits } from "$lib/stores/notes";

/** A notes save takes a few ms; after this long the user is told instead of left waiting. */
export const CLOSE_SAVE_LIMIT_MS = 3000;
/** Settings (a window position) are worth a short wait, never a window that stays. */
const SETTINGS_LIMIT_MS = 1500;

export interface CloseBlock {
	/** `failed`: the write gave an error. `slow`: it has not returned yet. */
	reason: "failed" | "slow";
	/** How many times closing was tried since the window is held. */
	tries: number;
}

/** Set while the window is held open because its notes are not saved. */
export const closeBlockStore = writable<CloseBlock | null>(null);
/** A close is waiting for the save. */
export const closeBusyStore = writable(false);

let closing: Promise<void> | null = null;

/**
 * The message goes as soon as nothing is waiting any more. The window stays: the
 * user may be writing in it again.
 */
let watching = false;
function watchForSave(): void {
	if (watching) return;
	watching = true;
	whenNotesSaved(() => {
		watching = false;
		closeBlockStore.set(null);
	});
}

/** A save that had not returned failed after all: "not answering" becomes "failed". */
function lateFailure(): void {
	closeBlockStore.update((b) => (b?.reason === "slow" ? { ...b, reason: "failed" } : b));
}

async function holdOpen(reason: CloseBlock["reason"]): Promise<void> {
	closeBlockStore.update((b) => ({ reason, tries: (b?.tries ?? 0) + 1 }));
	watchForSave();
	// Closed from the taskbar while minimized: the message must be seen.
	try {
		const win = getCurrentWindow();
		if (await win.isMinimized()) await win.unminimize();
	} catch (e) {
		console.warn("Could not bring the window back:", e);
	}
}

async function destroyWindow(): Promise<void> {
	try {
		// destroy, not close: close would come back here as a new request.
		await getCurrentWindow().destroy();
	} catch (e) {
		console.error("Could not close the window; closing it again retries:", e);
	}
}

async function saveThenClose(): Promise<void> {
	closeBusyStore.set(true);
	try {
		let result = await saveNotes(CLOSE_SAVE_LIMIT_MS, lateFailure);
		if (result === "saved") {
			await within(flushSettings(), SETTINGS_LIMIT_MS);
			// Typed while the settings were written.
			if (owesNotes()) result = await saveNotes(CLOSE_SAVE_LIMIT_MS, lateFailure);
		}
		if (result === "saved") await destroyWindow();
		else await holdOpen(result);
	} finally {
		closeBusyStore.set(false);
	}
}

/** Save, then close; stays open when the save fails. Also the message's "Save and close". */
export function requestClose(): Promise<void> {
	// One at a time: deleting the open note asks twice, a second ✕ press too.
	closing ??= saveThenClose().finally(() => (closing = null));
	return closing;
}

/** Throw the unsaved change away and close now. Waits for no save. */
export async function closeWithoutSaving(): Promise<void> {
	discardPendingSaves(isNoteKey);
	dropUnsavedNoteEdits();
	await destroyWindow();
}

/** Scratchpad and note editor routes: take over every close request of this window. */
export async function guardWindowClose(): Promise<void> {
	await getCurrentWindow().onCloseRequested(async (event) => {
		event.preventDefault();
		await requestClose();
	});
}
