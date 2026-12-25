/**
 * Three-way merge of notes, for windows that each hold a copy of notes.json.
 *
 *   base    the notes this window last read or wrote
 *   mine    what this window shows now
 *   theirs  what the file holds now (another window saved since `base`)
 *
 * "Changed" means different from `base`. A change made on one side only is
 * kept; a change to the same thing on both sides goes to `mine`, the window
 * that saves second. Deletions win over edits (owner, 2026-12-15).
 *
 * An absent field and `undefined` are the same value (JSON drops undefined);
 * `null` is a different one: `when: null` is a reminder with no time set, an
 * absent `when` is no reminder.
 *
 * Pure. Design and rule table:
 * docs/superpowers/specs/2026-12-15-notes-merge-design.md
 */

import type { Note, NoteCategory, TodoItem } from "$lib/models/notes";
import { isLaterOccurrence, repeatOf } from "$lib/utils/note-repeat";

export interface NotesSnapshot {
	categories: NoteCategory[];
	notes: Note[];
}

type Fields = Record<string, unknown>;

/** Deep equality over JSON values; an absent key equals an undefined one. */
function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((x, i) => same(x, b[i]));
	}
	const x = a as Fields;
	const y = b as Fields;
	for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
		if (!same(x[k], y[k])) return false;
	}
	return true;
}

/** Same entries, whatever their order (the order of notes carries no meaning). */
function sameList<T>(a: T[], b: T[], keyOf: (x: T) => string): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	const byKey = new Map(b.map((x) => [keyOf(x), x]));
	return a.every((x, i) => same(x, b[i]) || same(x, byKey.get(keyOf(x))));
}

const noteKey = (n: Note) => n.id;
const categoryKey = (c: NoteCategory) => c.key;

/** True when there is nothing to save between the two. */
export function sameNotes(a: NotesSnapshot, b: NotesSnapshot): boolean {
	return sameList(a.notes, b.notes, noteKey) && sameList(a.categories, b.categories, categoryKey);
}

// ─────────── checklist ───────────

/**
 * Does `rows` still line up with `base` by position? Equal length is not
 * enough: [A,B] to [B,A] is a move, and reading it as two text edits would put
 * the other window's tick on the wrong row.
 */
function sameRows(base: TodoItem[], rows: TodoItem[]): boolean {
	if (base.length !== rows.length) return false;
	const a = base.map((i) => i.t);
	const b = rows.map((i) => i.t);
	if (same(a, b)) return true;
	return !same([...a].sort(), [...b].sort());
}

export function mergeItems(
	base: TodoItem[] | undefined,
	mine: TodoItem[] | undefined,
	theirs: TodoItem[] | undefined,
): TodoItem[] | undefined {
	if (same(mine, base)) return theirs;
	if (same(theirs, base) || same(mine, theirs)) return mine;
	// Both added a checklist: the second save wins.
	if (!base) return mine;
	// One side took the section away: that wins over an edit inside it.
	if (!mine || !theirs) return undefined;

	const mineLinesUp = sameRows(base, mine);
	const theirsLinesUp = sameRows(base, theirs);
	if (mineLinesUp && theirsLinesUp) {
		return base.map((b, i) => ({
			t: mine[i].t !== b.t ? mine[i].t : theirs[i].t,
			d: mine[i].d !== b.d ? mine[i].d : theirs[i].d,
		}));
	}
	if (!mineLinesUp && !theirsLinesUp) return mine;

	// One side added, removed or moved rows: keep its rows, then find each row
	// the other side changed by the text it had in `base`.
	const rows = (mineLinesUp ? theirs : mine).map((i) => ({ ...i }));
	const edits = mineLinesUp ? mine : theirs;
	const original = rows.map((r) => r.t);
	const used = new Set<number>();
	base.forEach((b, i) => {
		const at = original.findIndex((t, j) => !used.has(j) && t === b.t);
		if (at === -1) return;
		used.add(at);
		if (edits[i].d !== b.d) rows[at].d = edits[i].d;
		if (edits[i].t !== b.t) rows[at].t = edits[i].t;
	});
	return rows;
}

// ─────────── one entry ───────────

/** Field by field: mine where I changed it, otherwise theirs. */
function mergeFields(base: Fields, mine: Fields, theirs: Fields): Fields {
	const out: Fields = { ...theirs };
	for (const k of new Set([...Object.keys(base), ...Object.keys(mine)])) {
		if (same(mine[k], base[k])) continue;
		if (mine[k] === undefined) delete out[k];
		else out[k] = mine[k];
	}
	return out;
}

function setOrDrop(target: Fields, key: string, value: unknown): void {
	if (value === undefined) delete target[key];
	else target[key] = value;
}

/** Did the app itself move this repeating reminder on (utils/note-repeat.ts), rather than the user? */
function movedOn(base: Note, side: Note): boolean {
	const repeat = repeatOf(base);
	return (
		repeat !== null &&
		side.repeat === base.repeat &&
		base.when != null &&
		side.when != null &&
		isLaterOccurrence(base.when, side.when, repeat)
	);
}

function mergeNote(base: Note, mine: Note, theirs: Note): Note {
	if (same(mine, theirs)) return mine;
	const out = mergeFields(base as unknown as Fields, mine as unknown as Fields, theirs as unknown as Fields);
	out.updated = Math.max(mine.updated, theirs.updated);
	setOrDrop(out, "items", mergeItems(base.items, mine.items, theirs.items));

	// `when`, `fired` and `repeat` move together, or a new time could keep the
	// old "it rang" and never ring. A new time beats "it rang", and a time the
	// user picked beats a repeating reminder that only moved on.
	const iRetimed = !same(mine.when, base.when) || !same(mine.repeat, base.repeat);
	const theyRetimed = !same(theirs.when, base.when) || !same(theirs.repeat, base.repeat);
	let reminder: Pick<Note, "when" | "fired" | "repeat">;
	if (iRetimed && theyRetimed) {
		if (mine.when === undefined || theirs.when === undefined) reminder = {};
		else reminder = movedOn(base, mine) && !movedOn(base, theirs) ? theirs : mine;
	} else if (iRetimed) {
		reminder = mine;
	} else if (theyRetimed) {
		reminder = theirs;
	} else {
		reminder = { when: theirs.when, repeat: theirs.repeat, fired: mine.fired !== base.fired ? mine.fired : theirs.fired };
	}
	setOrDrop(out, "when", reminder.when);
	setOrDrop(out, "fired", reminder.fired);
	setOrDrop(out, "repeat", reminder.repeat);

	// Keep the object the window already shows when nothing changed in it.
	return same(out, mine) ? mine : (out as unknown as Note);
}

// ─────────── whole lists ───────────

function mergeList<T>(
	base: T[],
	mine: T[],
	theirs: T[],
	keyOf: (x: T) => string,
	mergeOne: (b: T, m: T, t: T) => T,
): { added: T[]; kept: T[] } {
	const inBase = new Map(base.map((x) => [keyOf(x), x]));
	const inMine = new Map(mine.map((x) => [keyOf(x), x]));
	const inTheirs = new Set(theirs.map(keyOf));

	// New here. In `base` but not in `theirs` is not new: they deleted it.
	const added = mine.filter((x) => !inBase.has(keyOf(x)) && !inTheirs.has(keyOf(x)));
	const kept: T[] = [];
	for (const t of theirs) {
		const b = inBase.get(keyOf(t));
		const m = inMine.get(keyOf(t));
		if (m) kept.push(mergeOne(b ?? t, m, t));
		else if (!b) kept.push(t); // new there; otherwise I deleted it
	}
	return { added, kept };
}

/**
 * Move notes whose category is gone to the first category. Only categories in
 * `known` count as gone: a note that already pointed nowhere is left alone.
 */
export function rehomeNotes(notes: Note[], categories: NoteCategory[], known: Iterable<string>): Note[] {
	if (categories.length === 0) return notes;
	const present = new Set(categories.map(categoryKey));
	const gone = new Set([...known].filter((k) => !present.has(k)));
	if (gone.size === 0) return notes;
	return notes.map((n) => (gone.has(n.category_key) ? { ...n, category_key: categories[0].key } : n));
}

/**
 * The text in the "Write a note..." box. The second save wins, like any field,
 * except when one side saw an empty box and wrote in it: the file could not be
 * read at the start, so the old text was not on screen. Then both stay.
 */
export function mergeDraft(base: string, mine: string, theirs: string): string {
	if (mine === base) return theirs;
	if (theirs === base || mine === theirs) return mine;
	return base === "" && mine !== "" && theirs !== "" ? `${theirs}\n${mine}` : mine;
}

export function mergeNotes(base: NotesSnapshot, mine: NotesSnapshot, theirs: NotesSnapshot): NotesSnapshot {
	const cats = mergeList(base.categories, mine.categories, theirs.categories, categoryKey, (b, m, t) => {
		if (same(m, t)) return m;
		return mergeFields(b as unknown as Fields, m as unknown as Fields, t as unknown as Fields) as unknown as NoteCategory;
	});
	// Where each window adds them: categories at the end, notes at the front.
	const categories = [...cats.kept, ...cats.added];
	const merged = mergeList(base.notes, mine.notes, theirs.notes, noteKey, mergeNote);
	const known = [base, mine, theirs].flatMap((s) => s.categories.map(categoryKey));
	return { categories, notes: rehomeNotes([...merged.added, ...merged.kept], categories, known) };
}
