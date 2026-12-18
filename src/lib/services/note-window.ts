/**
 * Note editor window lifecycle.
 *
 * Opens the `/note` route as a small always-on-top Tauri window holding ONE
 * note at a time — which note lives in `note_editing_id` (settings). The list
 * window writes that id; the editor watches it and swaps its contents in place,
 * so opening a second note is not a window reload. Each webview has its own
 * settings store: the id reaches the editor through `settings-changed`
 * (stores/settings.ts), never by sharing the store.
 *
 * Copied from `scratchpad-window.ts` and deliberately NOT merged with it. The
 * two differ in the one place that matters: the scratchpad's destroy handler
 * re-attaches the pad into the main window, and this one must not re-attach
 * anything. A shared factory would hide exactly that difference.
 */

import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentMonitor } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { get } from "svelte/store";

import { flushNotes } from "$lib/stores/notes";
import { settingsStore, setNoteWin, setNoteEditingId, flushSettings } from "$lib/stores/settings";
import { clampToWorkArea, monitorWorkArea, clampRectToArea, positionIsOnScreen } from "./window-bounds";

const LABEL = "note-editor";
const DEFAULT_W = 380;
const DEFAULT_H = 540;

let unlisteners: UnlistenFn[] = [];
let boundsTimeout: ReturnType<typeof setTimeout> | null = null;

function cleanupListeners(): void {
	for (const u of unlisteners) u();
	unlisteners = [];
	if (boundsTimeout) {
		clearTimeout(boundsTimeout);
		boundsTimeout = null;
	}
}

async function persistBounds(win: WebviewWindow): Promise<void> {
	try {
		// A minimized window reports the Windows iconic sentinel (-32000,-32000)
		// and minimizing fires onMoved, so without this the debounce writes that
		// as the saved position and the editor opens off-screen next time.
		if (await win.isMinimized()) return;
		const pos = await win.outerPosition();
		const size = await win.innerSize();
		setNoteWin({ x: pos.x, y: pos.y, w: size.width, h: size.height });
	} catch {
		// Window may already be gone — nothing to persist.
	}
}

function schedulePersistBounds(win: WebviewWindow): void {
	if (boundsTimeout) clearTimeout(boundsTimeout);
	boundsTimeout = setTimeout(() => {
		boundsTimeout = null;
		void persistBounds(win);
	}, 400);
}

/**
 * Open the editor on `noteId`, or swap an already-open editor onto it.
 *
 * `focus: true` unconditionally — unlike the scratchpad's boot respawn, the
 * editor is only ever opened by a deliberate click.
 */
export async function openNoteEditor(noteId: string): Promise<void> {
	// A note created a moment ago sits in the notes store's 300ms debounce: write
	// it first, so the editor's notes reload usually lands before it hears the
	// new id. Not enough alone (the reload is async): the editor also waits for
	// a held id it does not have yet (note-editor-follow.ts).
	await flushNotes();
	// The id goes first either way: the editor watches it, so an existing
	// window swaps contents the moment settings change, and a cold window
	// finds the right note as soon as it reads settings.
	setNoteEditingId(noteId);
	// The editor runs its own settings store and hears about the id through
	// `settings-changed`, which only fires once the change is written: write
	// it now rather than after the 500ms debounce, so the swap is immediate.
	void flushSettings();

	const existing = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (existing) {
		await existing.setFocus().catch(() => undefined);
		return;
	}

	// Prod (adapter-static) serves the prerendered note.html; dev serves the
	// plain route — same split as the scratchpad and the loot picker. The
	// query param is a cold-start fallback only, for a window that boots
	// before settings are read.
	const base = import.meta.env.DEV ? "/note" : "/note.html";
	const win = new WebviewWindow(LABEL, {
		url: `${base}?id=${encodeURIComponent(noteId)}`,
		title: "BDO Life Companion — Note",
		width: DEFAULT_W,
		height: DEFAULT_H,
		minWidth: 320,
		minHeight: 380,
		decorations: false,
		transparent: true,
		alwaysOnTop: true,
		resizable: true,
		skipTaskbar: false,
		focus: true,
		visible: true,
	});

	win.once("tauri://created", async () => {
		// Restore saved bounds in PHYSICAL px (outerPosition/innerSize are
		// physical; feeding them back as logical shrinks/moves on scaled DPIs).
		const saved = get(settingsStore).note_win;
		// A saved position is only usable if a monitor still covers it. Bounds
		// left on a since-unplugged display — or a stale minimize sentinel from
		// before that guard existed — would otherwise open the editor where the
		// user cannot see it, and setPosition reports no error for it.
		const savedUsable = saved
			? await positionIsOnScreen(saved.x, saved.y, saved.w, saved.h)
			: false;
		if (saved && savedUsable) {
			// Usable means a slice is reachable; pull the whole window inside the
			// work area so no edge sits behind the taskbar or off-screen.
			const r = await clampToWorkArea({ x: saved.x, y: saved.y, w: saved.w, h: saved.h });
			await win.setPosition(new PhysicalPosition(r.x, r.y)).catch(() => undefined);
			await win.setSize(new PhysicalSize(r.w, r.h)).catch(() => undefined);
		} else {
			if (saved) {
				console.warn("Saved note editor position is off-screen; using the default:", saved.x, saved.y);
				// Keep the saved SIZE — only the position was unusable.
				await win.setSize(new PhysicalSize(Math.round(saved.w), Math.round(saved.h))).catch(() => undefined);
			}
			// Offset left of where the pad parks so the two windows don't land
			// on top of each other. Physical px, as above.
			const mon = await currentMonitor().catch(() => null);
			if (mon) {
				const scale = mon.scaleFactor || 1;
				const w = saved ? Math.round(saved.w) : Math.round(DEFAULT_W * scale);
				const h = saved ? Math.round(saved.h) : Math.round(DEFAULT_H * scale);
				// The WORK area, not the full monitor: the taskbar sits inside the
				// monitor bounds, so a 24px inset from them can land behind it.
				const area = monitorWorkArea(mon);
				const r = clampRectToArea(
					{ x: area.x + area.w - w - Math.round(340 * scale) - 24, y: area.y + area.h - h - 24, w, h },
					area,
				);
				await win.setPosition(new PhysicalPosition(r.x, r.y)).catch(() => undefined);
				await win.setSize(new PhysicalSize(r.w, r.h)).catch(() => undefined);
			}
		}
		await attachBoundsListeners(win);
	});

	win.once("tauri://error", (e) => {
		console.error("Note editor window failed to create:", e);
		cleanupListeners();
		setNoteEditingId(null);
	});

	// Closing the editor closes the editor. Unlike the scratchpad's handler
	// this re-attaches NOTHING — it just drops the held note so the list
	// clears its EDITING marker and releases the frozen sort.
	await attachDestroyListener(win);
}

async function attachBoundsListeners(win: WebviewWindow): Promise<void> {
	unlisteners.push(await win.onMoved(() => schedulePersistBounds(win)));
	unlisteners.push(await win.onResized(() => schedulePersistBounds(win)));
}

async function attachDestroyListener(win: WebviewWindow): Promise<void> {
	unlisteners.push(
		await win.once("tauri://destroyed", () => {
			cleanupListeners();
			setNoteEditingId(null);
		}),
	);
}

/**
 * Take over an editor that another webview opened. The listeners live in the
 * webview that ran `openNoteEditor`; when that is the detached pad and the pad
 * closes first, they die with it and the editor stops saving its bounds and
 * never clears `note_editing_id`. The main window (which outlives the pad)
 * calls this from the pad's destroyed handler. A no-op when this webview
 * already owns listeners or no editor is open.
 */
export async function adoptOpenNoteEditor(): Promise<void> {
	if (unlisteners.length > 0) return;
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (!win) return;
	// Whatever the pad's debounce never got to write.
	await persistBounds(win);
	await attachBoundsListeners(win);
	await attachDestroyListener(win);
}

/** Close the editor window (the destroyed listener clears the held note). */
export async function closeNoteEditor(): Promise<void> {
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await win.close().catch(() => undefined);
}

/**
 * Write a bounds change still inside its 400ms debounce now. The window and its
 * listeners stay as they are (Windows may be shutting down, or may not).
 */
export async function saveNoteEditorBoundsNow(): Promise<void> {
	if (boundsTimeout === null) return;
	clearTimeout(boundsTimeout);
	boundsTimeout = null;
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await persistBounds(win);
}

/**
 * First step of app exit, in WHICHEVER webview opened the editor (the main
 * window or the detached pad — the listeners live where `openNoteEditor` ran).
 * Writes a bounds change still inside its 400ms debounce, then drops the
 * listeners so the coming destroy does not clear `note_editing_id`.
 */
export async function releaseNoteEditorForExit(): Promise<void> {
	const bounds = saveNoteEditorBoundsNow();
	cleanupListeners();
	await bounds;
}

/**
 * App-exit teardown: destroy the window WITHOUT the destroy-handler side
 * effects, so `note_editing_id` survives and the editor reopens on the same
 * note next launch. Call `releaseNoteEditorForExit` first.
 */
export async function teardownNoteEditorForExit(): Promise<void> {
	cleanupListeners();
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await win.destroy().catch(() => undefined);
}

/** Is the editor window currently up? */
export async function noteEditorIsOpen(): Promise<boolean> {
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	return win != null;
}
