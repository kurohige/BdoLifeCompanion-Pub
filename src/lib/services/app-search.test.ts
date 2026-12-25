import { describe, expect, it } from "vitest";
import type { Recipe } from "$lib/models";
import type { Note } from "$lib/models/notes";
import { nameRank, noteName, searchApp, searchEntries, SECTION_ROWS, type SearchSources, type SearchTarget } from "./app-search";
import { RENAMED_ITEMS } from "./recipe-renames";

const recipe = (id: string, name: string, over: Partial<Recipe> = {}) => ({ id, name, ingredients: [], ...over }) as unknown as Recipe;
const note = (id: string, title: string, over: Partial<Note> = {}) =>
	({ type: "text", id, title, body: "", category_key: "c", pinned: false, tag: null, created: 1, updated: 1, ...over }) as Note;

const sources = (over: Partial<SearchSources> = {}): SearchSources => ({
	catalogs: [], items: [], fish: [], grinding: [], hunting: [], islands: [], ...over,
});
const nameOf = (t: SearchTarget) =>
	t.kind === "recipe" ? t.recipe.name : t.kind === "fish" ? t.fish.en : t.kind === "note" ? t.note.title : t.name;
const run = (from: Partial<SearchSources>, q: string, notes: Note[] = []) =>
	searchApp(searchEntries(sources(from)), notes, q).map((s) => [s.kind, ...s.hits.map(nameOf)]);
const items = (...names: string[]) => names.map((name) => ({ name, isGroup: false }));

describe("nameRank", () => {
	it("prefers exact, then the start, then the start of a word, then anywhere", () => {
		expect(["beer", "beer mug", "cold beer", "rootbeer", "wine"].map((n) => nameRank(n, "beer"))).toEqual([0, 1, 2, 3, null]);
	});
	it("finds the start of a later word when an earlier hit is inside one", () => {
		expect(nameRank("rootbeer beer", "beer")).toBe(2);
	});
});

describe("searchApp", () => {
	it("needs two letters", () => {
		expect(run({ items: items("Beer") }, "b")).toEqual([]);
		expect(run({ items: items("Beer") }, "  ")).toEqual([]);
		expect(run({ items: items("Beer") }, "be")).toHaveLength(1);
	});
	it("sorts a section by how well the name matches, then by name", () => {
		expect(run({ items: items("Rootbeer", "Cold Beer", "Beer Mug", "Beer", "Beer Cask") }, "beer")).toEqual([
			["item", "Beer", "Beer Cask", "Beer Mug", "Cold Beer", "Rootbeer"],
		]);
	});
	it("puts the section with the best match first, and keeps the fixed order on a tie", () => {
		const from = {
			catalogs: [{ category: "cooking", recipes: [recipe("1", "Grilled Tuna")] }],
			items: items("Tuna"),
			islands: [{ id: "i", name: "Tuna", region: "r" }],
		};
		expect(run(from, "tuna").map((s) => s[0])).toEqual(["item", "island", "recipe"]);
	});
	it("ignores case, accents and apostrophes", () => {
		expect(run({ islands: [{ id: "i", name: "Lyngbakr’s Éden", region: "r" }] }, "lyngbakrs eden")).toHaveLength(1);
	});
	it("finds a fish by its Spanish name", () => {
		const fish = [{ id: 1, en: "Tuna", es: "Atún", grade: "rare", methods: [], icon: "" }] as unknown as SearchSources["fish"];
		expect(run({ fish }, "atun")).toEqual([["fish", "Tuna"]]);
	});
	it("finds an item by its former name", () => {
		const [old, name] = RENAMED_ITEMS[0];
		expect(run({ items: items(name) }, old)).toEqual([["item", name]]);
	});
	it("shows one row for an item with several Processing recipes: the Planner's", () => {
		const recipes = [recipe("a", "Melted Iron Shard", { meltsGear: true }), recipe("b", "Melted Iron Shard"), recipe("c", "Melted Iron Shard", { primary: true })];
		const [section] = searchApp(searchEntries(sources({ catalogs: [{ category: "processing", recipes }] })), [], "melted");
		expect(section.hits).toMatchObject([{ recipe: { id: "c" } }]);
	});
	it("keeps recipes of one name in other categories apart", () => {
		const recipes = [recipe("a", "Beer"), recipe("b", "Beer")];
		expect(run({ catalogs: [{ category: "cooking", recipes }] }, "beer")).toEqual([["recipe", "Beer", "Beer"]]);
	});
	it("cuts a section, tells the total, and shows more when asked", () => {
		const entries = searchEntries(sources({ items: items(...Array.from({ length: 60 }, (_, i) => `Stone ${i}`)) }));
		expect(searchApp(entries, [], "stone")[0]).toMatchObject({ total: 60, hits: { length: SECTION_ROWS } });
		expect(searchApp(entries, [], "stone", "item")[0].hits).toHaveLength(40);
		expect(searchApp(entries, [], "stone", "note")[0].hits).toHaveLength(SECTION_ROWS);
	});
	it("finds notes by title, text and checklist, the title first", () => {
		const notes = [note("1", "Shopping", { body: "buy beer" }), note("2", "Beer plan"), note("3", "List", { items: [{ t: "Beer", d: false }] }), note("4", "Other")];
		expect(run({}, "beer", notes)).toEqual([["note", "Beer plan", "List", "Shopping"]]);
	});
});

describe("noteName", () => {
	it("falls back to the first line of the text, then to the checklist", () => {
		expect(noteName(note("1", " ", { body: "first\nsecond" }))).toBe("first");
		expect(noteName(note("1", "", { items: [{ t: "", d: false }, { t: "step", d: false }] }))).toBe("step");
		expect(noteName(note("1", ""))).toBe("");
	});
});
