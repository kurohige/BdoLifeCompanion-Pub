/**
 * Data files this window has been waiting for too long.
 *
 * Every load and save of a data file runs off the UI thread, in its file's turn
 * (src-tauri/src/data_file.rs), so a disk that does not answer shows nowhere by
 * itself. The app waits for all its files before it opens (it never opens with a
 * part missing), so the loading screen names the ones in `lateFilesStore`
 * (StartupWait.svelte). Nothing here gives up on a file or asks for it twice.
 */
import { writable } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";

/**
 * A save that has not returned after this long counts as not coming back: the
 * user is told, and the backup and "Clear All Data" stop waiting for it. Too
 * short only costs a retry: what is not on disk by then is named as unsaved.
 * A load that takes this long is named on the loading screen.
 */
export const SAVE_WAIT_MS = 10_000;

/** Pending-save keys of the files being waited for longer than that; one entry per load or save. */
export const lateFilesStore = writable<string[]>([]);

/** Run a load or a save of `key`'s file. `onLate` runs once if it takes longer than SAVE_WAIT_MS. */
export async function waitForFile<T>(key: string, work: () => Promise<T>, onLate?: () => void): Promise<T> {
	let late = false;
	const timer = setTimeout(() => {
		late = true;
		lateFilesStore.update((keys) => [...keys, key]);
		onLate?.();
	}, SAVE_WAIT_MS);
	try {
		return await work();
	} finally {
		clearTimeout(timer);
		if (late) lateFilesStore.update((keys) => keys.filter((_, i) => i !== keys.indexOf(key)));
	}
}

/** Load a data file. `key` is its pending-save key (named by `pendingSaveLabel`). */
export function loadFile<T>(key: string, command: string, onLate?: () => void): Promise<T> {
	return waitForFile(key, () => invoke<T>(command), onLate);
}
