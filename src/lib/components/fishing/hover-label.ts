/**
 * Where the zone-name label goes by the cursor inside the map shell (pure, so it can be tested).
 * Right of the cursor in the left half, left of it in the right half; below it, or above it when
 * there is no room below. Always kept at least `EDGE` px from every edge of the shell.
 */
const EDGE = 4;
const BELOW = 16;
const ABOVE = 12;
/** A label is one meta line plus its padding. */
export const LABEL_H = 26;

export interface HoverLabelPos {
	/** Distance from the shell's top, or null when `bottom` is used. */
	top: number | null;
	bottom: number | null;
	left: number | null;
	right: number | null;
}

/**
 * `lw` and `lh` are the label's measured size (0 width = unknown); a label that wraps is taller
 * than `LABEL_H`, so flipping and clamping use the real height and width.
 */
export function placeHoverLabel(
	x: number,
	y: number,
	w: number,
	h: number,
	lw = 0,
	lh = LABEL_H,
): HoverLabelPos {
	const labelH = Math.max(lh, 0) || LABEL_H;
	const onRight = w > 0 && x > w / 2;
	const flipUp = h > 0 && y + BELOW + labelH > h - EDGE;
	const maxLeft = w > 0 && lw > 0 ? w - lw - EDGE : Infinity;
	const maxRight = w > 0 && lw > 0 ? w - lw - EDGE : Infinity;
	const horiz = onRight
		? { left: null, right: Math.max(EDGE, Math.min(w - x + 8, maxRight)) }
		: { left: Math.max(EDGE, Math.min(x + 12, maxLeft)), right: null };
	if (flipUp) {
		// Above the cursor, never past the top edge.
		const bottom = Math.min(Math.max(EDGE, h - y + ABOVE), Math.max(EDGE, h - labelH - EDGE));
		return { top: null, bottom, ...horiz };
	}
	return { top: Math.max(EDGE, y + BELOW), bottom: null, ...horiz };
}
