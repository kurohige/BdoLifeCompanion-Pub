/**
 * Windows shuts down, restarts or signs the user out.
 *
 * That never reaches app-exit.ts: Windows sends no close request, it ends the
 * process. Rust (src-tauri/src/session_end.rs) hears the question Windows asks
 * first, sends it here, and keeps Windows waiting until `session_end_saved` or
 * its own limit (SAVE_LIMIT, under 2 seconds).
 *
 * This is the backup's flush (it only writes), not the exit's: another program
 * can still cancel the shutdown, and then the app goes on as it was. So nothing
 * is closed, released or asked here, and the quit warning never shows.
 */

import { flushChildWindowsForBackup } from "./app-exit";
import { flushPendingSaves } from "./pending-saves";
import { within } from "./unsaved-notes";

export const SESSION_ENDING_EVENT = "session-ending";
/** Under Rust's SAVE_LIMIT, so the answer normally comes from here. */
export const SESSION_SAVE_LIMIT_MS = 1500;
/** A window that cannot say where it is must not keep the data waiting. */
const CAPTURE_LIMIT_MS = 400;

/**
 * Write what every window holds. `capture` puts the window positions in the
 * settings store first. The other windows save at the same time rather than
 * before: one that does not answer must not use up the time of this one.
 */
async function saveEverything(capture: () => Promise<unknown>): Promise<void> {
	const mine = async () => {
		await within(
			capture().catch((e) => console.error("Could not read the window positions:", e)),
			CAPTURE_LIMIT_MS,
		);
		return flushPendingSaves({ limitMs: SESSION_SAVE_LIMIT_MS - CAPTURE_LIMIT_MS });
	};
	const [children, unsaved] = await Promise.all([
		flushChildWindowsForBackup(SESSION_SAVE_LIMIT_MS).catch((e) => {
			console.error("Could not ask the other windows to save:", e);
			return { failed: [], silent: [] };
		}),
		mine(),
	]);
	const missing = [...unsaved, ...children.failed, ...children.silent];
	if (missing.length > 0) console.error("Not saved before Windows ends the session:", missing.join(", "));
}

/** Main window, once it has loaded. Returns the function that stops listening. */
export async function listenForSessionEnd(capture: () => Promise<unknown>): Promise<() => void> {
	const { listen } = await import("@tauri-apps/api/event");
	const { invoke } = await import("@tauri-apps/api/core");
	const unlisten = await listen<number>(SESSION_ENDING_EVENT, async (e) => {
		try {
			await within(saveEverything(capture), SESSION_SAVE_LIMIT_MS);
		} catch (err) {
			console.error("Saving before Windows ends the session failed:", err);
		} finally {
			await invoke("session_end_saved", { id: e.payload }).catch(() => undefined);
		}
	});
	// Rust does not ask, and so does not make Windows wait, before this.
	await invoke("session_end_listening").catch((e) => console.error("Windows session end is not watched:", e));
	return unlisten;
}
