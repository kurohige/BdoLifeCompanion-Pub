/**
 * Window mode service — the ONE place that resizes the Tauri window between
 * mini / medium / full and keeps viewModeStore in sync. Replaces the three
 * divergent copies that lived in TitleBar, MiniMode and MediumMode (which
 * also disagreed on units: saved full-mode sizes are PHYSICAL pixels, but the
 * widget-side expanders fed them to LogicalSize — a real DPI bug on scaled
 * displays).
 */

import { currentMonitor, getCurrentWindow, LogicalSize, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { get } from "svelte/store";
import { settingsStore } from "$lib/stores/settings";
import { setViewMode, viewModeStore, type ViewMode } from "$lib/stores/view-mode";
import { shutdownApp } from "./app-exit";
import { clampRectToArea, monitorWorkArea, positionIsOnScreen } from "./window-bounds";
import {
	FULL_DEFAULT_CSS,
	FULL_MIN_CSS,
	MEDIUM_CSS,
	MINI_ALERT_CSS,
	MINI_CSS,
	WIDGET_MIN_CSS,
	isFullSize,
	normalizeTextScale,
	windowSizeFor,
	type Size,
} from "./widget-size";

/**
 * Windows Text size as a factor (1 = 100 %). Read fresh each time: the owner can
 * change it while the app runs, and a switch is rare. Read-only registry read in
 * Rust; any failure means 1, i.e. the old behaviour.
 */
export async function getTextScale(): Promise<number> {
	try {
		return normalizeTextScale(await invoke<number>("get_text_scale_factor"));
	} catch {
		return 1;
	}
}

function logical(css: Size, textScale: number): LogicalSize {
	const s = windowSizeFor(css, textScale);
	return new LogicalSize(s.width, s.height);
}

/** The window size (logical px) that gives a widget its design size in CSS px. */
export async function widgetWindowSize(kind: "mini" | "mini-alert" | "medium"): Promise<LogicalSize> {
	const css = kind === "mini" ? MINI_CSS : kind === "mini-alert" ? MINI_ALERT_CSS : MEDIUM_CSS;
	return logical(css, await getTextScale());
}

/** Apply the minimum size for a mode, in CSS px made window px. */
export async function applyMinSize(
	win: ReturnType<typeof getCurrentWindow>,
	mode: ViewMode,
	textScale?: number,
): Promise<void> {
	const s = textScale ?? (await getTextScale());
	await win.setMinSize(logical(mode === "full" ? FULL_MIN_CSS : WIDGET_MIN_CSS, s));
}

/** Apply a widget's size (and minimum) for startup restore. */
export async function applyWidgetMode(
	win: ReturnType<typeof getCurrentWindow>,
	mode: "mini" | "medium",
): Promise<void> {
	const s = await getTextScale();
	await applyMinSize(win, mode, s);
	await win.setSize(logical(mode === "mini" ? MINI_CSS : MEDIUM_CSS, s));
}

/**
 * A first start: the design size, kept inside the usable screen. In logical px, because
 * Windows may still move the window to a monitor with another scaling, and as physical px
 * the size opened too small on or beside a scaled main monitor.
 */
async function openAtDesignSize(win: ReturnType<typeof getCurrentWindow>, textScale: number): Promise<void> {
	const size = logical(FULL_DEFAULT_CSS, textScale);
	const monitor = await currentMonitor().catch(() => null);
	if (!monitor) return win.setSize(size);
	const scale = monitor.scaleFactor || 1;
	const { x, y } = await win.outerPosition();
	const fit = clampRectToArea({ x, y, w: size.width * scale, h: size.height * scale }, monitorWorkArea(monitor));
	await win.setSize(new LogicalSize(fit.w / scale, fit.h / scale));
	if (fit.x !== x || fit.y !== y) await win.setPosition(new PhysicalPosition(fit.x, fit.y));
}

/**
 * Startup: put the main window back as it was saved, in the same physical px
 * (innerSize/outerPosition). Never throws, so a saved state that cannot be
 * restored does not stop the app from starting.
 */
export async function restoreWindow(
	win: ReturnType<typeof getCurrentWindow>,
	saved: { width: number; height: number; x?: number | null; y?: number | null; view_mode: string },
): Promise<void> {
	const { x, y } = saved;
	const fullSize = new PhysicalSize(saved.width || 560, Math.max(saved.height || 680, 680));
	try {
		if (saved.view_mode === "mini" || saved.view_mode === "medium") {
			await applyWidgetMode(win, saved.view_mode);
			setViewMode(saved.view_mode);
		} else {
			const textScale = await getTextScale();
			await applyMinSize(win, "full", textScale);
			// No position means the default settings, whose size was never read from a window.
			if (x == null || y == null) await openAtDesignSize(win, textScale);
			else await win.setSize(fullSize);
			setViewMode("full");
		}
		if (x == null || y == null) return;
		// Only a point on a connected monitor: setPosition() accepts off-screen
		// coords without throwing (a disconnected monitor, or the -32000 minimized
		// sentinel older builds saved).
		if (!(await positionIsOnScreen(x, y))) {
			console.warn("Saved window position is off-screen; keeping default:", x, y);
			return;
		}
		await win.setPosition(new PhysicalPosition(x, y));
		// On a monitor with another scaling Windows resized the window on the way
		// there, and the saved size would shrink (or grow) at every start. The size
		// before the move is needed too: it decides which monitor the window is on.
		// A widget has a logical size, which that resize keeps right.
		if (get(viewModeStore) === "full") await win.setSize(fullSize);
	} catch (err) {
		console.warn("Failed to restore the window:", err);
	}
}

/**
 * Is this physical size a full-mode size? Used before recording
 * `full_window_size`: a resize event can still report "full" for a moment
 * while the window is already shrinking to a widget, and the widgets
 * are all below the full minimum (in CSS px).
 */
export async function isFullModeSize(
	width: number,
	height: number,
	scaleFactor: number,
): Promise<boolean> {
	return isFullSize(width, height, scaleFactor, await getTextScale());
}

export async function switchMode(mode: ViewMode): Promise<void> {
	const win = getCurrentWindow();
	try {
		if (mode === "mini") {
			await applyWidgetMode(win, "mini");
		} else if (mode === "medium") {
			await applyWidgetMode(win, "medium");
		} else {
			const { full_window_size: fullSize, window_state: saved } = get(settingsStore);
			const textScale = await getTextScale();
			await applyMinSize(win, "full", textScale);
			// Saved sizes come from innerSize() and are physical pixels. The
			// full-mode record comes first: window_state holds the widget size
			// by now (it is rewritten while a widget shows); it is only the
			// fallback for settings written before full_window_size existed.
			const size =
				fullSize?.width && fullSize.height
					? fullSize
					: saved?.view_mode === "full" && saved.width && saved.height
						? saved
						: null;
			if (size) {
				await win.setSize(new PhysicalSize(size.width, Math.max(size.height, 680)));
			} else {
				await win.setSize(logical(FULL_DEFAULT_CSS, textScale));
			}
		}
		setViewMode(mode);
	} catch (err) {
		console.warn("Failed to switch window mode:", err);
	}
}

/**
 * The chevron's primary action — the documented cycle (view-mode.ts):
 * full -> mini -> medium -> full. Full wraps DOWN to mini rather than stepping
 * back to medium: with a back-step there, mini was reachable only through the
 * long-press, so the smallest widget was effectively unreachable.
 */
const FORWARD: Record<ViewMode, ViewMode> = { full: "mini", mini: "medium", medium: "full" };

/** The reverse of FORWARD, for the chevron's long-press / right-click. */
const BACKWARD: Record<ViewMode, ViewMode> = { full: "medium", medium: "mini", mini: "full" };

export async function stepMode(): Promise<void> {
	await switchMode(FORWARD[get(viewModeStore)]);
}

/**
 * The chevron's secondary action (long-press / right-click): walk the same
 * cycle the other way, so every mode is one gesture from its neighbours.
 */
export async function stepModeBack(): Promise<void> {
	await switchMode(BACKWARD[get(viewModeStore)]);
}

export async function minimizeWindow(): Promise<void> {
	await getCurrentWindow().minimize();
}

/**
 * The ✕ button. Goes through the same exit as the OS close (app-exit.ts):
 * flush everything once, then end the process.
 */
export async function closeApp(): Promise<void> {
	await shutdownApp();
}
