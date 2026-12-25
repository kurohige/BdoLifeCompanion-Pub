/**
 * Search across the app (docs/COMPARE_AND_SEARCH_DESIGN.md): recipes, items, fish, spots, islands
 * and notes in one list. Pure: the caller passes the loaded data, and opens what was picked.
 */
import type { Recipe, RecipeCategory } from "$lib/models";
import type { FishingFish } from "$lib/models/fishing";
import type { Note } from "$lib/models/notes";
import { matchesScratchpadNote } from "$lib/utils/scratchpad-search";
import { foldName } from "./barter-island-search";
import { nameMatches } from "./recipe-renames";

export type SearchTarget =
	| { kind: "recipe"; recipe: Recipe; category: RecipeCategory }
	| { kind: "item"; name: string; group: boolean }
	| { kind: "fish"; fish: FishingFish }
	| { kind: "spot"; activity: "grinding" | "hunting"; id: string; name: string; image?: string }
	| { kind: "island"; id: string; name: string; region: string }
	| { kind: "note"; note: Note };

export type SearchKind = SearchTarget["kind"];

/** Sections with an equally good best match show in this order. */
const KINDS: readonly SearchKind[] = ["recipe", "item", "fish", "spot", "island", "note"];

export interface SearchEntry {
	target: SearchTarget;
	name: string;
	/** Folded names to compare: a fish has its Spanish one too. */
	keys: string[];
}

export interface SearchSection {
	kind: SearchKind;
	hits: SearchTarget[];
	/** Every match, also the ones not in `hits`. */
	total: number;
}

export const SEARCH_MIN_CHARS = 2;
export const SECTION_ROWS = 5;
export const SECTION_ROWS_ALL = 40;

export interface SearchSources {
	catalogs: Iterable<{ category: string; recipes: Recipe[] }>;
	items: Iterable<{ name: string; isGroup: boolean }>;
	fish: readonly FishingFish[];
	grinding: readonly { id: string; name: string; image?: string }[];
	hunting: readonly { id: string; name: string; image?: string }[];
	islands: readonly { id: string; name: string; region: string }[];
}

/** An item can have many Processing recipes: the one the Planner uses stands for all of them. */
function onePerProduct(recipes: readonly Recipe[]): Recipe[] {
	const rank = (r: Recipe) => (r.primary ? 0 : r.meltsGear ? 2 : 1);
	const best = new Map<string, Recipe>();
	for (const r of recipes) {
		const key = r.name.toLowerCase();
		const known = best.get(key);
		if (!known || rank(r) < rank(known)) best.set(key, r);
	}
	return [...best.values()];
}

/** Everything but the notes, with folded names. Built when the data changes, not per key press. */
export function searchEntries(from: SearchSources): SearchEntry[] {
	const out: SearchEntry[] = [];
	const add = (target: SearchTarget, name: string, ...more: string[]) =>
		out.push({ target, name, keys: [name, ...more].map(foldName) });
	for (const { category, recipes } of from.catalogs) {
		for (const recipe of category === "processing" ? onePerProduct(recipes) : recipes) {
			add({ kind: "recipe", recipe, category: category as RecipeCategory }, recipe.name);
		}
	}
	for (const { name, isGroup } of from.items) add({ kind: "item", name, group: isGroup }, name);
	for (const fish of from.fish) add({ kind: "fish", fish }, fish.en, ...(fish.es ? [fish.es] : []));
	for (const activity of ["grinding", "hunting"] as const) {
		for (const { id, name, image } of from[activity]) add({ kind: "spot", activity, id, name, image }, name);
	}
	for (const { id, name, region } of from.islands) add({ kind: "island", id, name, region }, name);
	return out;
}

/** 0 exact, 1 starts with it, 2 a word starts with it, 3 contains it; null = no match. Both folded. */
export function nameRank(name: string, q: string): number | null {
	if (name === q) return 0;
	let at = name.indexOf(q);
	if (at < 0) return null;
	if (at === 0) return 1;
	for (; at >= 0; at = name.indexOf(q, at + 1)) if (!/[\p{L}\p{N}]/u.test(name[at - 1])) return 2;
	return 3;
}

function entryRank(entry: SearchEntry, q: string, raw: string): number | null {
	let best: number | null = null;
	for (const key of entry.keys) {
		const rank = nameRank(key, q);
		if (rank !== null && (best === null || rank < best)) best = rank;
	}
	// A former name of a recipe or item still finds it, after the names on screen.
	if (best === null && (entry.target.kind === "recipe" || entry.target.kind === "item") && nameMatches(entry.name, raw)) return 3;
	return best;
}

/** What a note is called in the list: its title, else its first text. */
export function noteName(note: Note): string {
	const first = note.title.trim() || note.body?.trim() || note.items?.find((i) => i.t.trim())?.t.trim() || "";
	return first.split("\n", 1)[0];
}

/**
 * The sections for a text, best section first. `expanded` is the section whose "show all" row was
 * picked: it lists up to SECTION_ROWS_ALL.
 */
export function searchApp(
	entries: readonly SearchEntry[],
	notes: readonly Note[],
	query: string,
	expanded: SearchKind | null = null,
): SearchSection[] {
	const q = foldName(query);
	if (q.length < SEARCH_MIN_CHARS) return [];
	const raw = query.trim().toLowerCase();
	const found = new Map<SearchKind, { target: SearchTarget; name: string; rank: number }[]>();
	const add = (target: SearchTarget, name: string, rank: number) => {
		const list = found.get(target.kind);
		if (list) list.push({ target, name, rank });
		else found.set(target.kind, [{ target, name, rank }]);
	};
	for (const entry of entries) {
		const rank = entryRank(entry, q, raw);
		if (rank !== null) add(entry.target, entry.name, rank);
	}
	for (const note of notes) {
		const name = noteName(note);
		const rank = nameRank(foldName(name), q);
		if (rank !== null) add({ kind: "note", note }, name, rank);
		else if (matchesScratchpadNote(note, raw, new Set())) add({ kind: "note", note }, name, 3);
	}
	return KINDS.flatMap((kind) => {
		const list = found.get(kind);
		if (!list) return [];
		list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
		const shown = list.slice(0, kind === expanded ? SECTION_ROWS_ALL : SECTION_ROWS);
		return [{ kind, hits: shown.map((h) => h.target), total: list.length, rank: list[0].rank }];
	})
		.sort((a, b) => a.rank - b.rank)
		.map(({ rank: _rank, ...section }) => section);
}
