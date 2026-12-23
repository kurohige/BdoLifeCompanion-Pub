import { describe, expect, it } from "vitest";
import type { Note } from "$lib/models/notes";
import { scratchpadKey } from "./scratchpad-keys";
import {
	countScratchpadCategories,
	firstScratchpadResult,
	matchesScratchpadNote,
	scratchpadSegments,
	visibleScratchpadCategory,
} from "./scratchpad-search";

const note: Note = {
	id: "first",
	type: "text",
	title: "Workshop",
	body: "Read the Manual",
	items: [{ t: "More Tools", d: false }],
	tag: "Ideas",
	category_key: "opaque-key",
	pinned: false,
	created: 1,
	updated: 1,
	when: 10000,
};

describe("Scratchpad results", () => {
	it("matches text fields and category names without matching category keys or timestamps", () => {
		for (const query of ["workshop", "manual", "tools", "ideas"]) {
			expect(matchesScratchpadNote(note, query, new Set())).toBe(true);
		}
		expect(matchesScratchpadNote(note, "renamed category", new Set([note.category_key]))).toBe(true);
		expect(matchesScratchpadNote(note, "opaque", new Set())).toBe(false);
		expect(matchesScratchpadNote(note, "10000", new Set())).toBe(false);
	});

	it("counts both active and completed matches and drops a disappeared chip", () => {
		const done = { ...note, id: "done", items: [{ t: "More Tools", d: true }] };
		const counts = countScratchpadCategories([note], [done]);
		expect([...counts]).toEqual([["opaque-key", 2]]);
		expect(visibleScratchpadCategory("opaque-key", [{ key: "opaque-key" }])).toBe("opaque-key");
		expect(visibleScratchpadCategory("opaque-key", [{ key: "other" }])).toBeNull();
	});

	it("opens the first displayed section before falling back to done matches", () => {
		const pinned = { ...note, id: "pinned", pinned: true };
		const done = { ...note, id: "done" };
		expect(firstScratchpadResult([{ notes: [pinned] }, { notes: [note] }], [done])).toBe(pinned);
		expect(firstScratchpadResult([], [done])).toBe(done);
		expect(firstScratchpadResult([], [])).toBeUndefined();
	});
});

describe("Scratchpad highlights", () => {
	it("preserves original text when lowercasing expands a character before the match", () => {
		expect(scratchpadSegments("İ Xx", "x")).toEqual([
			{ t: "İ ", hit: false },
			{ t: "X", hit: true },
			{ t: "x", hit: true },
		]);
		expect(scratchpadSegments("İ", "i")).toEqual([{ t: "İ", hit: true }]);
	});

	it("keeps complete surrogate pairs at both ends of a body excerpt", () => {
		const before = "a".repeat(23);
		const after = "b".repeat(23);
		const body = `prefix🙂${before}MATCH${after}🙂suffix`;
		const segments = scratchpadSegments(body, "match", true);
		expect(segments.map(({ t }) => t).join("")).toBe(`…🙂${before}MATCH${after}🙂…`);
		expect(segments.filter(({ hit }) => hit)).toEqual([{ t: "MATCH", hit: true }]);
	});

	it("leaves an unmatched body or a closed search unaltered", () => {
		expect(scratchpadSegments(note.body, "x", true)).toEqual([{ t: note.body, hit: false }]);
		expect(scratchpadSegments(note.body, "", true)).toEqual([{ t: note.body, hit: false }]);
	});
});

describe("Scratchpad shortcuts", () => {
	function key(key: string, extra?: Partial<KeyboardEvent>) {
		return {
			key, keyCode: 0, defaultPrevented: false, isComposing: false,
			ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra,
		};
	}

	it("accepts plain field actions and the exact local shortcuts", () => {
		expect(scratchpadKey(key("Enter"), "field")).toBe("enter");
		expect(scratchpadKey(key("Escape"), "field")).toBe("escape");
		expect(scratchpadKey(key("N", { ctrlKey: true }), "window")).toBe("compose");
		expect(scratchpadKey(key("f", { ctrlKey: true }), "window")).toBe("search");
	});

	it("leaves composition, consumed events and modified keys alone", () => {
		expect(scratchpadKey(key("Enter", { isComposing: true }), "field")).toBeUndefined();
		expect(scratchpadKey(key("Enter", { keyCode: 229 }), "field")).toBeUndefined();
		expect(scratchpadKey(key("Escape", { isComposing: true }), "field")).toBeUndefined();
		expect(scratchpadKey(key("Enter", { shiftKey: true }), "field")).toBeUndefined();
		expect(scratchpadKey(key("Enter", { ctrlKey: true }), "field")).toBeUndefined();
		expect(scratchpadKey(key("n", { ctrlKey: true, altKey: true }), "window")).toBeUndefined();
		expect(scratchpadKey(key("f", { ctrlKey: true, metaKey: true }), "window")).toBeUndefined();
		expect(scratchpadKey(key("f", { ctrlKey: true, defaultPrevented: true }), "window")).toBeUndefined();
	});
});
