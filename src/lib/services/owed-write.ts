/**
 * A save that is not debounced (the log and progress stores write on each
 * user action) and must not fail silently.
 *
 * It goes through the pending-saves registry: two writes of one file never run
 * beside each other, and the backup, "Clear All Data" and the exit wait for one
 * that is running. On failure: one error toast per run of failures (the next
 * toast only after a write succeeded or "Clear All Data" dropped the owed one),
 * and the write stays owed there so the backup and the exit retry it. `write`
 * reads the CURRENT store data each time it runs, never a copy.
 */
import { lastWriteFailed, registerPendingSave, writeNow } from "./pending-saves";
import { pendingSaveLabel, showSaveFailure } from "./save-failure";
import { m } from "$lib/paraglide/messages";

/** The returned save resolves to whether the data is on disk; it never throws. */
export function createOwedWrite(
	key: string,
	write: () => Promise<void>,
	message: () => string = () => m.toast_save_failed({ label: pendingSaveLabel(key) }),
) {
	const run = async () => {
		try {
			await write();
		} catch (error) {
			console.error(`Failed to save ${key}:`, error);
			if (!lastWriteFailed(key)) showSaveFailure(message(), key);
			throw error;
		}
	};
	return Object.assign(() => writeNow(key, run), {
		queue: () => registerPendingSave(key, run),
	});
}
