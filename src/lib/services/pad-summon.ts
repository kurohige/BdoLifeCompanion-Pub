/**
 * "Bring the scratchpad forward and put the cursor in its composer."
 *
 * Rust sends it on the global Ctrl+Alt+N (`hotkeys::summon_scratchpad`) after
 * it has shown and focused the right window of OUR app: the detached pad when
 * it exists, otherwise the main window. The payload names that window, and
 * only the webview with that label acts on it. In-app Ctrl+N in the main
 * window sends the same event to the detached pad, so both keys end in the
 * same place.
 *
 * Nothing here talks to any other program: it is an event between this app's
 * own webviews.
 */

import type { UnlistenFn } from "@tauri-apps/api/event";

export type PadWindowLabel = "main" | "scratchpad";

/** Must match `hotkeys::SCRATCHPAD_SUMMON_EVENT` in Rust. */
export const PAD_SUMMON_EVENT = "scratchpad-summon";

/** Run `fn` whenever a summon names this window. */
export async function onPadSummon(label: PadWindowLabel, fn: () => void): Promise<UnlistenFn> {
	const { listen } = await import("@tauri-apps/api/event");
	return listen<string>(PAD_SUMMON_EVENT, (e) => {
		if (e.payload === label) fn();
	});
}

/** Ask a window to focus its composer (the window itself must already be focused). */
export async function summonPad(label: PadWindowLabel): Promise<void> {
	const { emit } = await import("@tauri-apps/api/event");
	await emit(PAD_SUMMON_EVENT, label);
}
