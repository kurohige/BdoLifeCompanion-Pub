/**
 * Pure size math for the widget and minimum window sizes.
 *
 * The design sizes below are CSS px. Windows "Text size" scaling (the owner runs
 * 127 %) is folded into the webview's devicePixelRatio while Tauri's
 * scaleFactor() stays 1, so a window of N logical px lays out at N / textScale
 * CSS px. Multiplying the design size by the text scale gives the window size
 * whose content area is the design size again. At 100 % every function returns
 * the design size unchanged.
 */

export interface Size {
	width: number;
	height: number;
}

export const MINI_CSS: Size = { width: 400, height: 56 };
/** Mini grown downward by 26px while the 5-minute spawn line shows. */
export const MINI_ALERT_CSS: Size = { width: 400, height: 82 };
export const MEDIUM_CSS: Size = { width: 460, height: 150 };
export const WIDGET_MIN_CSS: Size = { width: 140, height: 40 };
export const FULL_MIN_CSS: Size = { width: 480, height: 500 };
export const FULL_DEFAULT_CSS: Size = { width: 560, height: 680 };

/** Clamp a raw factor to something sane; anything unusable means 100 %. */
export function normalizeTextScale(factor: number | null | undefined): number {
	if (typeof factor !== "number" || !Number.isFinite(factor)) return 1;
	return factor >= 1 && factor <= 2.25 ? factor : 1;
}

/** Window size (logical px) whose layout area is `css` CSS px. */
export function windowSizeFor(css: Size, textScale: number): Size {
	const s = normalizeTextScale(textScale);
	return { width: Math.round(css.width * s), height: Math.round(css.height * s) };
}

/**
 * Is this physical size a full-mode size? A resize event can still report "full"
 * while the window is already shrinking to a widget; every widget is below the
 * full minimum in CSS px.
 */
export function isFullSize(
	width: number,
	height: number,
	scaleFactor: number,
	textScale: number,
): boolean {
	const scale = (scaleFactor > 0 ? scaleFactor : 1) * normalizeTextScale(textScale);
	return width / scale >= FULL_MIN_CSS.width - 1 && height / scale >= FULL_MIN_CSS.height - 1;
}
