/**
 * Shared guards for windows that persist their own position.
 *
 * Three windows save bounds and restore them on the next open: the main window
 * (`+page.svelte`), the detached scratchpad and the note editor. All three can
 * strand themselves off-screen the same two ways, and `setPosition` accepts
 * off-screen coordinates without complaint, so nothing throws — the window is
 * simply invisible and the user has no way to get it back.
 *
 *  1. **The minimize sentinel.** Windows reports a minimized window at
 *     `-32000, -32000`, and minimizing fires `onMoved`/`onResized`. A debounced
 *     bounds capture therefore persists the sentinel as if it were a real
 *     position. Guard the *save* with `isMinimized()`.
 *  2. **A monitor that is no longer there.** Bounds saved on a second display
 *     stay valid in settings after it is unplugged. Guard the *restore* with
 *     `positionIsOnScreen()`.
 *
 * This module is deliberately only these helpers. The three window modules stay
 * separate — they differ in their destroy handlers, which is the difference that
 * matters, and a shared window factory would hide it.
 */

import { availableMonitors, type Monitor } from "@tauri-apps/api/window";

/**
 * Slack around a monitor's edges, in physical px.
 *
 * `EDGE_SLACK` tolerates a window whose saved top-left sits slightly above or
 * left of the monitor origin (a maximized or snapped window often does).
 * `MIN_VISIBLE` requires at least that much of the window's top-left corner to
 * fall inside the monitor, so a window parked one pixel inside the right edge
 * does not count as reachable.
 */
const EDGE_SLACK = 64;
const MIN_VISIBLE = 40;

/**
 * How much of the window has to land on a monitor for it to count as reachable,
 * when the caller knows the window's physical size. A title bar the user can
 * grab is the real requirement, so this is deliberately small.
 */
const MIN_OVERLAP_W = 120;
const MIN_OVERLAP_H = 80;

/**
 * Is this saved position (PHYSICAL px) somewhere the user can actually reach?
 *
 * Pass `w`/`h` — also physical, as `innerSize()` reports them — and the check
 * becomes an overlap test: a real slice of the window must fall inside a single
 * monitor. Without them it degrades to a top-left corner test, which misses a
 * window hanging off the right or bottom edge of an otherwise-valid display.
 *
 * Returns `false` when the monitor list cannot be read, so callers fall back to
 * their default placement rather than trusting an unverifiable position.
 */
export async function positionIsOnScreen(
	x: number,
	y: number,
	w?: number,
	h?: number,
): Promise<boolean> {
	try {
		const monitors = await availableMonitors();
		if (typeof w === "number" && typeof h === "number" && w > 0 && h > 0) {
			return monitors.some((m) => {
				const overlapW =
					Math.min(x + w, m.position.x + m.size.width) - Math.max(x, m.position.x);
				const overlapH =
					Math.min(y + h, m.position.y + m.size.height) - Math.max(y, m.position.y);
				return (
					overlapW >= Math.min(MIN_OVERLAP_W, w) && overlapH >= Math.min(MIN_OVERLAP_H, h)
				);
			});
		}
		return monitors.some(
			(m) =>
				x >= m.position.x - EDGE_SLACK &&
				y >= m.position.y - EDGE_SLACK &&
				x < m.position.x + m.size.width - MIN_VISIBLE &&
				y < m.position.y + m.size.height - MIN_VISIBLE,
		);
	} catch {
		return false;
	}
}

/** A rectangle in physical px. */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * Move (and, if it is larger than the area, shrink) `r` so it lies entirely
 * inside `area`. Pure; the work area excludes the taskbar, so a window clamped to
 * it cannot hide behind the taskbar or hang off a screen edge.
 */
export function clampRectToArea(r: Rect, area: Rect): Rect {
	const w = Math.min(r.w, area.w);
	const h = Math.min(r.h, area.h);
	const x = Math.min(Math.max(r.x, area.x), area.x + area.w - w);
	const y = Math.min(Math.max(r.y, area.y), area.y + area.h - h);
	return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** The monitor's usable area (taskbar excluded) as a Rect; full bounds if the OS gave none. */
export function monitorWorkArea(m: Monitor): Rect {
	const a = m.workArea ?? { position: m.position, size: m.size };
	return { x: a.position.x, y: a.position.y, w: a.size.width, h: a.size.height };
}

/** Pick the area that overlaps `r` most (ties and no overlap: the first). Pure. */
export function pickWorkArea(r: Rect, areas: Rect[]): Rect | null {
	let best: Rect | null = null;
	let bestOverlap = -1;
	for (const a of areas) {
		const ow = Math.min(r.x + r.w, a.x + a.w) - Math.max(r.x, a.x);
		const oh = Math.min(r.y + r.h, a.y + a.h) - Math.max(r.y, a.y);
		const overlap = Math.max(0, ow) * Math.max(0, oh);
		if (overlap > bestOverlap) {
			best = a;
			bestOverlap = overlap;
		}
	}
	return best;
}

/**
 * Clamp a window rect (PHYSICAL px) into the work area of the monitor it mostly
 * sits on. Returns the rect unchanged when the monitor list cannot be read.
 */
export async function clampToWorkArea(r: Rect): Promise<Rect> {
	try {
		const area = pickWorkArea(r, (await availableMonitors()).map(monitorWorkArea));
		return area ? clampRectToArea(r, area) : r;
	} catch {
		return r;
	}
}
