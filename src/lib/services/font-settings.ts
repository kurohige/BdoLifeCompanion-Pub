/**
 * Font family + Bold, applied to the current window's <body>.
 *
 * Every window that shows app text (main, detached scratchpad, note editor)
 * calls this from a settingsStore subscription. Kept free of store imports
 * (they pull in the locale rune module) so it stays unit-testable. Bold is a body class so the
 * `--fw-*` weight tokens in app.css shift for the whole window.
 *
 * Font SIZE is deliberately not here: it and UI scale are both webview zoom,
 * composed in one place (the effect in routes/+page.svelte).
 */
import type { FontFamily } from "$lib/services/persistence";

// "system" is the Parchment default (bundled IBM Plex)
export const FONT_FAMILIES: Record<FontFamily, string> = {
	system: '"IBM Plex Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
	monospace: '"Consolas", "Courier New", monospace',
	serif: '"Georgia", "Times New Roman", serif',
};

export function applyFontSettings(fontFamily: FontFamily, fontBold: boolean): void {
	document.body.style.setProperty("--app-font-family", FONT_FAMILIES[fontFamily] ?? FONT_FAMILIES.system);
	document.body.classList.toggle("app-bold", fontBold);
}
