import { describe, expect, it } from "vitest";
import { decideShortcut, isTypingTarget, type ShortcutEvent } from "./app-shortcuts";

const ev = (o: Partial<ShortcutEvent>): ShortcutEvent => ({
	key: "",
	ctrlKey: false,
	altKey: false,
	metaKey: false,
	shiftKey: false,
	defaultPrevented: false,
	...o,
});
const full = { typing: false, fullMode: true, widgetMode: false };

describe("decideShortcut", () => {
	it("maps Ctrl+1..9 to tab indexes 0..8", () => {
		for (let n = 1; n <= 9; n++) {
			expect(decideShortcut(ev({ key: String(n), ctrlKey: true }), full)).toEqual({ kind: "tab", index: n - 1 });
		}
	});
	it("ignores Ctrl+0 and a bare digit", () => {
		expect(decideShortcut(ev({ key: "0", ctrlKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "3" }), full)).toBeNull();
	});
	it("rejects AltGr (Ctrl+Alt) and Meta and Ctrl+Shift digits", () => {
		expect(decideShortcut(ev({ key: "1", ctrlKey: true, altKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "1", ctrlKey: true, metaKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "1", ctrlKey: true, shiftKey: true }), full)).toBeNull();
	});
	it("focuses search on '/', including Shift+7 on a Spanish layout", () => {
		expect(decideShortcut(ev({ key: "/" }), full)).toEqual({ kind: "search" });
		expect(decideShortcut(ev({ key: "/", shiftKey: true }), full)).toEqual({ kind: "search" });
	});
	it("rejects '/' with Ctrl, Alt or Meta", () => {
		expect(decideShortcut(ev({ key: "/", ctrlKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "/", altKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "/", metaKey: true }), full)).toBeNull();
	});
	it("does nothing while typing, when defaultPrevented, composing, or in widget modes", () => {
		expect(decideShortcut(ev({ key: "/" }), { typing: true, fullMode: true })).toBeNull();
		expect(decideShortcut(ev({ key: "/", defaultPrevented: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "/", isComposing: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "2", ctrlKey: true }), { typing: false, fullMode: false })).toBeNull();
	});
});

describe("isTypingTarget", () => {
	it("recognises fields and contenteditable only", () => {
		expect(isTypingTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
		expect(isTypingTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
		expect(isTypingTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
		expect(isTypingTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
		expect(isTypingTarget({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);
		expect(isTypingTarget(null)).toBe(false);
	});
});

describe("decideShortcut: Ctrl+N in the widgets", () => {
	const widget = { typing: false, fullMode: false, widgetMode: true };
	const ctrlN = ev({ key: "n", ctrlKey: true });

	it("opens the pad from the mini and medium widgets", () => {
		expect(decideShortcut(ctrlN, widget)).toEqual({ kind: "pad" });
		expect(decideShortcut(ev({ key: "N", ctrlKey: true }), widget)).toEqual({ kind: "pad" });
	});
	it("works while typing, as it does in full mode", () => {
		expect(decideShortcut(ctrlN, { ...widget, typing: true })).toEqual({ kind: "pad" });
	});
	it("leaves Ctrl+N to the docked pad in full mode, and to nobody while loading", () => {
		expect(decideShortcut(ctrlN, full)).toBeNull();
		expect(decideShortcut(ctrlN, { typing: false, fullMode: false, widgetMode: false })).toBeNull();
	});
	it("ignores a bare n, Ctrl+Shift+N, Ctrl+Alt+N (the global key) and Meta", () => {
		expect(decideShortcut(ev({ key: "n" }), widget)).toBeNull();
		expect(decideShortcut(ev({ key: "n", ctrlKey: true, shiftKey: true }), widget)).toBeNull();
		expect(decideShortcut(ev({ key: "n", ctrlKey: true, altKey: true }), widget)).toBeNull();
		expect(decideShortcut(ev({ key: "n", ctrlKey: true, metaKey: true }), widget)).toBeNull();
	});
	it("ignores a held key, so one press opens one window", () => {
		expect(decideShortcut(ev({ key: "n", ctrlKey: true, repeat: true }), widget)).toBeNull();
	});
});

describe("Ctrl+K", () => {
	const k = ev({ key: "k", ctrlKey: true });
	it("opens the search across the app in full mode, also while typing", () => {
		expect(decideShortcut(k, full)).toEqual({ kind: "find" });
		expect(decideShortcut(k, { typing: true, fullMode: true })).toEqual({ kind: "find" });
	});
	it("does nothing in the widgets, with Shift or Alt, bare, or when held", () => {
		expect(decideShortcut(k, { typing: false, fullMode: false, widgetMode: true })).toBeNull();
		expect(decideShortcut(ev({ key: "k" }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "K", ctrlKey: true, shiftKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "k", ctrlKey: true, altKey: true }), full)).toBeNull();
		expect(decideShortcut(ev({ key: "k", ctrlKey: true, repeat: true }), full)).toBeNull();
	});
});
