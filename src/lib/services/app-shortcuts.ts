/**
 * In-app keyboard shortcuts (design pass 2, item 5): Ctrl+1..9 picks a rail tab,
 * "/" focuses the current screen's search field, Ctrl+K opens the search across the app, and Ctrl+N opens the scratchpad
 * from the mini and medium widgets (in full mode the docked pad, which only
 * exists there, answers Ctrl+N itself). A window keydown listener only, never a
 * global (OS-level) shortcut. The decision is pure so it can be tested.
 */

export type ShortcutAction =
	| { kind: "tab"; index: number } // 0-based position in the rail's visible order
	| { kind: "search" }
	| { kind: "find" } // the search across the app
	| { kind: "pad" };

export interface ShortcutEvent {
	key: string;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
	defaultPrevented: boolean;
	isComposing?: boolean;
	repeat?: boolean;
}

export const RAIL_SHORTCUT_COUNT = 9;

/** True when the user is typing into something that owns the keyboard. */
export function isTypingTarget(el: EventTarget | null): boolean {
	const node = el as { tagName?: string; isContentEditable?: boolean } | null;
	if (!node || typeof node.tagName !== "string") return false;
	const tag = node.tagName.toUpperCase();
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable === true;
}

/**
 * Decide what a keydown means. `typing` = focus is in a field; `fullMode` = the
 * main window is in full mode (the mini and medium widgets have no rail or search);
 * `widgetMode` = it shows one of those widgets. Both are false while loading.
 *
 * - Ctrl+K works while typing too, so it also closes the search it opened.
 * - Ctrl+N works while typing, as in full mode. A held key counts once: a second
 *   open before the window exists would fail on its label.
 * - Alt must be off for all: AltGr reports Ctrl+Alt on Spanish keyboards.
 * - "/" matches on `key`, not `code`, and allows Shift: it is Shift+7 on a Spanish layout.
 */
export function decideShortcut(
	e: ShortcutEvent,
	ctx: { typing: boolean; fullMode: boolean; widgetMode?: boolean },
): ShortcutAction | null {
	if (e.defaultPrevented || e.isComposing || e.altKey || e.metaKey) return null;
	if (ctx.widgetMode && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "n") {
		return e.repeat ? null : { kind: "pad" };
	}
	if (ctx.fullMode && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "k") {
		return e.repeat ? null : { kind: "find" };
	}
	if (!ctx.fullMode || ctx.typing) return null;
	if (e.key === "/") {
		return e.ctrlKey ? null : { kind: "search" };
	}
	if (e.ctrlKey && !e.shiftKey && e.key.length === 1 && e.key >= "1" && e.key <= String(RAIL_SHORTCUT_COUNT)) {
		return { kind: "tab", index: Number(e.key) - 1 };
	}
	return null;
}
