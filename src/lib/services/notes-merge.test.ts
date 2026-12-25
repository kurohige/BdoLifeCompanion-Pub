import { describe, it, expect } from "vitest";
import { mergeItems, mergeNotes, rehomeNotes, sameNotes, type NotesSnapshot } from "./notes-merge";
import type { Note, NoteCategory, TodoItem } from "$lib/models/notes";

const cat = (key: string, x: Partial<NoteCategory> = {}): NoteCategory => ({
	key, name: key, color: "amber", order: 0, created: 1, ...x,
});
const note = (id: string, x: Record<string, unknown> = {}): Note =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "", ...x }) as Note;
const snap = (notes: Note[], categories: NoteCategory[] = [cat("c"), cat("k")]): NotesSnapshot => ({ categories, notes });
const item = (t: string, d = false): TodoItem => ({ t, d });

/** What reaches the file: undefined keys are dropped. */
const saved = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Merge one note held by all three sides. */
function one(base: object, mine: object, theirs: object): Note {
	const b = { ...base } as Record<string, unknown>;
	return mergeNotes(
		snap([note("a", b)]),
		snap([note("a", { ...b, ...mine })]),
		snap([note("a", { ...b, ...theirs })]),
	).notes[0];
}

describe("notes", () => {
	it("keeps both changes to different fields, and the later `updated`", () => {
		const n = one({}, { body: "typed", updated: 5 }, { pinned: true, updated: 9 });
		expect(n).toMatchObject({ body: "typed", pinned: true, updated: 9 });
		expect(one({}, { body: "typed", updated: 12 }, { pinned: true, updated: 9 }).updated).toBe(12);
	});

	it("gives the same field to the window that saves second", () => {
		expect(one({ title: "x" }, { title: "mine" }, { title: "theirs" }).title).toBe("mine");
	});

	it("takes their value for a field I did not change, even when my `updated` is later", () => {
		expect(one({ title: "x" }, { body: "b", updated: 99 }, { title: "theirs", updated: 2 }).title).toBe("theirs");
	});

	it("lets a delete win over an edit, whichever side deleted", () => {
		const base = snap([note("a"), note("b")]);
		const edited = snap([note("a", { body: "late" }), note("b")]);
		const deleted = snap([note("b")]);
		expect(mergeNotes(base, edited, deleted).notes.map((n) => n.id)).toEqual(["b"]);
		expect(mergeNotes(base, deleted, edited).notes.map((n) => n.id)).toEqual(["b"]);
	});

	it("keeps new notes from both sides, mine at the front", () => {
		const base = snap([note("a")]);
		const r = mergeNotes(base, snap([note("m"), note("a")]), snap([note("t"), note("a")]));
		expect(r.notes.map((n) => n.id)).toEqual(["m", "t", "a"]);
	});

	it("does not copy a note both sides already have but `base` lacks (a save whose answer was lost)", () => {
		const r = mergeNotes(snap([]), snap([note("m", { body: "more" })]), snap([note("m")]));
		expect(r.notes).toHaveLength(1);
		expect(r.notes[0].body).toBe("more");
	});

	it("keeps the file's order and treats order alone as nothing to save", () => {
		const r = mergeNotes(snap([note("a"), note("b")]), snap([note("a"), note("b")]), snap([note("b"), note("a")]));
		expect(r.notes.map((n) => n.id)).toEqual(["b", "a"]);
		expect(sameNotes(snap([note("a"), note("b")]), r)).toBe(true);
	});

	it("returns the object already on screen when nothing in it changed", () => {
		const mine = note("a", { body: "typed" });
		const r = mergeNotes(snap([note("a")]), snap([mine, note("b")]), snap([note("a"), note("t")]));
		expect(r.notes.find((n) => n.id === "a")).toBe(mine);
	});

	it("keeps a field this version does not know", () => {
		expect(one({}, { body: "x" }, { extra: 7 })).toMatchObject({ body: "x", extra: 7 });
	});

	it("leaves notes sharing an id alone", () => {
		const twins = snap([note("a", { body: "1" }), note("a", { body: "2" })]);
		const copy = structuredClone(twins);
		expect(sameNotes(twins, copy)).toBe(true);
		expect(mergeNotes(twins, copy, structuredClone(twins)).notes.map((n) => n.body)).toEqual(["1", "2"]);
	});
});

describe("checklist", () => {
	const base = [item("a"), item("b"), item("c")];

	it("merges row by row, text and tick apart", () => {
		expect(mergeItems(base, [item("a2"), item("b"), item("c")], [item("a", true), item("b", true), item("c")])).toEqual([
			item("a2", true), item("b", true), item("c"),
		]);
	});

	it("puts a tick on the right row when the other window added a row", () => {
		const added = [item("new"), item("a"), item("b"), item("c")];
		const ticked = [item("a"), item("b", true), item("c")];
		const want = [item("new"), item("a"), item("b", true), item("c")];
		expect(mergeItems(base, added, ticked)).toEqual(want);
		expect(mergeItems(base, ticked, added)).toEqual(want);
	});

	it("puts a tick on the right row when the other window moved rows: [A,B] to [B,A]", () => {
		const b = [item("A"), item("B")];
		const moved = [item("B"), item("A")];
		const ticked = [item("A", true), item("B")];
		expect(mergeItems(b, moved, ticked)).toEqual([item("B"), item("A", true)]);
		expect(mergeItems(b, ticked, moved)).toEqual([item("B"), item("A", true)]);
	});

	it("carries a text edit to a moved row", () => {
		const moved = [item("c"), item("a"), item("b")];
		expect(mergeItems(base, [item("a"), item("b!"), item("c")], moved)).toEqual([item("c"), item("a"), item("b!")]);
	});

	it("drops a tick on a row the other window removed", () => {
		expect(mergeItems(base, [item("a"), item("c")], [item("a"), item("b", true), item("c")])).toEqual([item("a"), item("c")]);
	});

	it("matches rows with the same text in order, each once", () => {
		const b = [item("x"), item("x")];
		expect(mergeItems(b, [item("new"), item("x"), item("x")], [item("x"), item("x", true)])).toEqual([
			item("new"), item("x"), item("x", true),
		]);
	});

	it("gives the whole list to the second save when both changed the rows", () => {
		expect(mergeItems(base, [item("a")], [...base, item("d")])).toEqual([item("a")]);
	});

	it("lets removing the section win over a tick inside it, both ways", () => {
		const ticked = [item("a", true), item("b"), item("c")];
		expect(mergeItems(base, undefined, ticked)).toBeUndefined();
		expect(mergeItems(base, ticked, undefined)).toBeUndefined();
		expect("items" in saved(one({ items: base }, { items: undefined }, { items: ticked }))).toBe(false);
	});

	it("keeps a section added on one side", () => {
		expect(one({}, { items: [item("a")] }, { pinned: true }).items).toEqual([item("a")]);
		expect(one({}, { body: "x" }, { items: [item("a")] }).items).toEqual([item("a")]);
	});
});

describe("reminder", () => {
	it("keeps 'it rang' when the other window edited something else", () => {
		expect(one({ when: 100, fired: false }, { body: "x" }, { fired: true })).toMatchObject({ body: "x", when: 100, fired: true });
		expect(one({ when: 100, fired: false }, { fired: true }, { body: "x" })).toMatchObject({ body: "x", when: 100, fired: true });
	});

	it("lets a new time beat 'it rang', so it rings again, both ways", () => {
		// The editor's fired stays false: only `when` differs from base there.
		const retimed = { when: 200, fired: false };
		expect(one({ when: 100, fired: false }, retimed, { fired: true })).toMatchObject(retimed);
		expect(one({ when: 100, fired: false }, { fired: true }, retimed)).toMatchObject(retimed);
	});

	it("gives two new times to the second save", () => {
		expect(one({ when: 1, fired: true }, { when: 2, fired: false }, { when: 3, fired: false }).when).toBe(2);
	});

	it("keeps a time the user picked over a repeating reminder that moved on, both ways", () => {
		const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
		const base = { when: at(13, 9), fired: true, repeat: "daily" };
		const moved = { when: at(14, 9), fired: false };
		const picked = { when: at(13, 20), fired: false };
		expect(one(base, moved, picked)).toMatchObject({ ...picked, repeat: "daily" });
		expect(one(base, picked, moved)).toMatchObject({ ...picked, repeat: "daily" });
		// The same for a new repeat with the time left alone.
		expect(one(base, moved, { repeat: "weekly" })).toMatchObject({ when: at(13, 9), repeat: "weekly" });
		expect(one(base, moved, { body: "x" })).toMatchObject({ ...moved, body: "x", repeat: "daily" });
	});

	it("takes the repeat away with the reminder", () => {
		const gone = { when: undefined, fired: undefined, repeat: undefined };
		const base = { when: 1, fired: false, repeat: "daily" };
		expect("repeat" in saved(one(base, gone, { fired: true }))).toBe(false);
		expect("repeat" in saved(one(base, { repeat: "weekly" }, gone))).toBe(false);
	});

	it("lets removing the reminder win over a new time, both ways", () => {
		const gone = { when: undefined, fired: undefined };
		for (const n of [
			one({ when: 1, fired: false }, gone, { when: 5, fired: false }),
			one({ when: 1, fired: false }, { when: 5, fired: false }, gone),
		]) {
			expect("when" in saved(n)).toBe(false);
			expect("fired" in saved(n)).toBe(false);
		}
	});

	it("keeps absent, null and set `when` apart", () => {
		const section = one({}, { body: "x" }, { when: null, fired: false });
		expect(section.when).toBeNull();
		expect("when" in one({}, { body: "x" }, { pinned: true })).toBe(false);
		expect(one({ when: 5, fired: false }, { when: null }, { pinned: true }).when).toBeNull();
		expect(sameNotes(snap([note("a", { when: null })]), snap([note("a")]))).toBe(false);
		expect(sameNotes(snap([note("a", { when: undefined })]), snap([note("a")]))).toBe(true);
	});
});

describe("categories", () => {
	it("merges a rename and a recolour", () => {
		const r = mergeNotes(
			snap([], [cat("c")]),
			snap([], [cat("c", { name: "New" })]),
			snap([], [cat("c", { color: "rose" })]),
		);
		expect(r.categories[0]).toMatchObject({ name: "New", color: "rose" });
	});

	it("keeps categories added on both sides, mine last", () => {
		const r = mergeNotes(snap([], [cat("c")]), snap([], [cat("c"), cat("m")]), snap([], [cat("c"), cat("t")]));
		expect(r.categories.map((c) => c.key)).toEqual(["c", "t", "m"]);
	});

	it("deletes the category with the notes that window deleted, and rehomes one just put there", () => {
		const base = snap([note("in", { category_key: "k" }), note("moved"), note("other")]);
		const deleted = snap([note("moved"), note("other")], [cat("c")]);
		const put = snap([
			note("new", { category_key: "k" }),
			note("in", { category_key: "k" }),
			note("moved", { category_key: "k" }),
			note("other"),
		]);
		for (const r of [mergeNotes(base, deleted, put), mergeNotes(base, put, deleted)]) {
			expect(r.categories.map((c) => c.key)).toEqual(["c"]);
			expect(r.notes.map((n) => `${n.id}:${n.category_key}`).sort()).toEqual(["moved:c", "new:c", "other:c"]);
		}
	});

	it("leaves a note alone that already pointed at no category", () => {
		const stray = snap([note("s", { category_key: "nowhere" })]);
		expect(mergeNotes(stray, stray, structuredClone(stray)).notes[0].category_key).toBe("nowhere");
		expect(rehomeNotes(stray.notes, [], ["nowhere"])).toBe(stray.notes);
	});

	it("never gives twelve starter categories: seeds count as base", () => {
		const mySeeds = [cat("m1"), cat("m2")];
		const r = mergeNotes(
			snap([], mySeeds),
			snap([note("n", { category_key: "m2" })], mySeeds),
			snap([], [cat("t1"), cat("t2")]),
		);
		expect(r.categories.map((c) => c.key)).toEqual(["t1", "t2"]);
		expect(r.notes[0].category_key).toBe("t1");
	});
});
