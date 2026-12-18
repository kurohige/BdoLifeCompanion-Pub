/**
 * Detached Scratchpad window lifecycle.
 *
 * Opens the `/scratchpad` route as a small always-on-top Tauri window so the
 * pad can be dragged anywhere on the screen (outside the main window). The
 * MAIN window owns this module: it creates/closes the window, persists its
 * bounds (physical px — see the window-mode DPI lesson), and clears the
 * detached flag when the window is destroyed. Notes stay in sync through the
 * `notes-changed` event (see stores/notes.ts).
 */

import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentMonitor } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { get } from "svelte/store";

import { flushNotes } from "$lib/stores/notes";
import { settingsStore, setScratchpadDetached, setScratchpadOpen, setScratchpadWin } from "$lib/stores/settings";
import { clampToWorkArea, monitorWorkArea, clampRectToArea, positionIsOnScreen } from "./window-bounds";
import { summonPad } from "./pad-summon";
import { adoptOpenNoteEditor } from "./note-window";

const LABEL = "scratchpad";
const DEFAULT_W = 320;
const DEFAULT_H = 480;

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
		// as the saved position and the pad opens off-screen next time.
		if (await win.isMinimized()) return;
		const pos = await win.outerPosition();
		const size = await win.innerSize();
		setScratchpadWin({ x: pos.x, y: pos.y, w: size.width, h: size.height });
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
 * Open (or focus) the detached scratchpad window.
 *
 * `focus` defaults to true (right for the ⧉ click); the boot respawn passes
 * false — a window stealing focus during startup is how the first thing the
 * user types gets lost.
 */
export async function openScratchpadWindow(opts?: { focus?: boolean }): Promise<void> {
	const takeFocus = opts?.focus ?? true;
	const existing = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (existing) {
		if (takeFocus) await existing.setFocus().catch(() => undefined);
		return;
	}

	// Text typed in the docked pad a moment ago: write it now, so the window
	// reads it at its start. Not waited for: a disk that does not answer must
	// not stop the pad from opening, and a late save reaches it anyway.
	void flushNotes();

	// Prod (adapter-static) serves the prerendered scratchpad.html; dev serves
	// the plain route — same split as the loot picker.
	const url = import.meta.env.DEV ? "/scratchpad" : "/scratchpad.html";
	const win = new WebviewWindow(LABEL, {
		url,
		title: "BDO Life Companion — Scratchpad",
		width: DEFAULT_W,
		height: DEFAULT_H,
		minWidth: 280,
		minHeight: 240,
		decorations: false,
		transparent: true,
		alwaysOnTop: true,
		resizable: true,
		skipTaskbar: false,
		focus: takeFocus,
		visible: true,
	});

	win.once("tauri://created", async () => {
		// Restore saved bounds in PHYSICAL px (outerPosition/innerSize are
		// physical; feeding them back as logical shrinks/moves on scaled DPIs).
		const saved = get(settingsStore).scratchpad_win;
		// A saved position is only usable if a monitor still covers it. Bounds
		// left on a since-unplugged display — or a stale minimize sentinel from
		// before that guard existed — would otherwise open the pad where the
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
				console.warn("Saved scratchpad position is off-screen; using the default:", saved.x, saved.y);
				// Keep the saved SIZE — only the position was unusable.
				await win.setSize(new PhysicalSize(Math.round(saved.w), Math.round(saved.h))).catch(() => undefined);
			}
			// Bottom-right of the current monitor, inset 24px, in PHYSICAL px
			// exactly like the restore path above (the window's logical 320×480
			// scales with the monitor's DPI).
			const mon = await currentMonitor().catch(() => null);
			if (mon) {
				const scale = mon.scaleFactor || 1;
				const w = saved ? Math.round(saved.w) : Math.round(DEFAULT_W * scale);
				const h = saved ? Math.round(saved.h) : Math.round(DEFAULT_H * scale);
				// The WORK area, not the full monitor: the taskbar sits inside the
				// monitor bounds, so a 24px inset from them can land behind it.
				const area = monitorWorkArea(mon);
				const r = clampRectToArea(
					{ x: area.x + area.w - w - 24, y: area.y + area.h - h - 24, w, h },
					area,
				);
				await win.setPosition(new PhysicalPosition(r.x, r.y)).catch(() => undefined);
				await win.setSize(new PhysicalSize(r.w, r.h)).catch(() => undefined);
			}
		}
		unlisteners.push(await win.onMoved(() => schedulePersistBounds(win)));
		unlisteners.push(await win.onResized(() => schedulePersistBounds(win)));
	});

	win.once("tauri://error", (e) => {
		console.error("Scratchpad window failed to create:", e);
		cleanupListeners();
		setScratchpadDetached(false);
	});

	// OS close (✕ inside the pad, Alt+F4, …) re-attaches: the panel comes back
	// in the main window so the notes are never unreachable.
	unlisteners.push(
		await win.once("tauri://destroyed", () => {
			cleanupListeners();
			setScratchpadDetached(false);
			setScratchpadOpen(true);
			// An editor the pad opened had its listeners in the pad's webview,
			// which is going with it: this window takes the editor over.
			void adoptOpenNoteEditor();
		}),
	);

	setScratchpadDetached(true);
}

/** Close the detached window (re-attach handled by the destroyed listener). */
export async function closeScratchpadWindow(): Promise<void> {
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await win.close().catch(() => undefined);
}

/**
 * Write a bounds change still inside its 400ms debounce now. The window and its
 * listeners stay as they are (Windows may be shutting down, or may not).
 */
export async function saveScratchpadBoundsNow(): Promise<void> {
	if (boundsTimeout === null) return;
	clearTimeout(boundsTimeout);
	boundsTimeout = null;
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await persistBounds(win);
}

/**
 * First step of app exit, in the webview that opened the pad: write a bounds
 * change still inside its 400ms debounce, then drop the listeners so the
 * coming destroy does not re-attach the pad (scratchpad_detached must survive).
 */
export async function releaseScratchpadWindowForExit(): Promise<void> {
	const bounds = saveScratchpadBoundsNow();
	cleanupListeners();
	await bounds;
}

/**
 * App-exit teardown: close the detached window WITHOUT the re-attach side
 * effects (the destroyed listener would clear scratchpad_detached, which must
 * survive so the pad respawns detached on the next launch). Call
 * `releaseScratchpadWindowForExit` first.
 */
export async function teardownScratchpadWindowForExit(): Promise<void> {
	cleanupListeners();
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await win.destroy().catch(() => undefined);
}

/**
 * Ctrl+N from the mini and medium widgets, where no docked pad exists: the
 * detached window comes forward with the cursor in its composer, or opens (it
 * takes the cursor itself).
 */
export async function summonScratchpadWindow(): Promise<void> {
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) await focusScratchpadWindow({ composer: true });
	else await openScratchpadWindow();
}

/**
 * Focus the detached window if it exists. `composer: true` (Ctrl+N) also puts
 * the cursor in its composer; the titlebar pill's click leaves the pad as it
 * was (an open search stays open).
 */
export async function focusScratchpadWindow(opts?: { composer?: boolean }): Promise<void> {
	const win = await WebviewWindow.getByLabel(LABEL).catch(() => null);
	if (win) {
		await win.unminimize().catch(() => undefined);
		await win.setFocus().catch(() => undefined);
		if (opts?.composer) await summonPad("scratchpad").catch(() => undefined);
	} else {
		// Flag says detached but the window is gone (crash?) — recover.
		setScratchpadDetached(false);
		setScratchpadOpen(true);
	}
}
