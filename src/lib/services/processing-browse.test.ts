import { describe, expect, it } from "vitest";
import type { ProcessingMethod, Recipe } from "$lib/models/recipe";
import {
	DEFAULT_PROCESSING_FILTER,
	buildProcessingItems,
	gearOnlyMatchCount,
	gearWayCount,
	hiddenByGear,
	isProcessingFilterActive,
	orderWays,
	pickDefaultWay,
	processingList,
	shownWays,
	yieldRange,
	type ProcessingQuery,
} from "./processing-browse";

let n = 0;
function way(name: string, method: ProcessingMethod, inputs: Array<[string, number]>, extra: Partial<Recipe> = {}): Recipe {
	n++;
	return {
		id: `${method}_${name.toLowerCase().replace(/ /g, "_")}_${n}`,
		name,
		category: "processing",
		method,
		ingredients: inputs.map(([itemId, amount]) => ({ itemId, amount })),
		...extra,
	};
}

const none = () => null;
const base = (over: Partial<ProcessingQuery> = {}): ProcessingQuery => ({
	query: "",
	favoritesOnly: false,
	favorites: new Set(),
	craftableOnly: false,
	filter: { ...DEFAULT_PROCESSING_FILTER },
	canMake: () => 0,
	usedIn: () => 0,
	...over,
});

const shard = way("Melted Iron Shard", "heating", [["Iron Ore", 5]]);
const shardGear = way("Melted Iron Shard", "heating", [["Kalis Amulet", 1]], { meltsGear: true });
const ingot = way("Iron Ingot", "heating", [["Melted Iron Shard", 10]]);
const steel = way("Steel", "heating", [["Melted Iron Shard", 5], ["Coal", 5]]);
const water1 = way("Purified Water", "filtering", [["Bottle of River Water", 1]]);
const water2 = way("Purified Water", "filtering", [["Bottle of Turbid Water", 1]]);
const trace = way("Trace of Nature", "heating", [["Ain Longbow", 1]], { meltsGear: true });
const trace2 = way("Trace of Nature", "heating", [["Kalis Longbow", 1]], { meltsGear: true });
const powder = way("Black Stone Powder", "grinding", [["Black Stone", 1]], { outputAmount: 60, outputAmountMax: 100 });
const sharpDetection = way("Elixir of Sharp Detection", "simple-alchemy", [["Elixir of Detection", 3], ["Blue Reagent", 1]]);

const all = [shard, shardGear, ingot, steel, water1, water2, trace, trace2, powder, sharpDetection];
const alchemyRecipe: Recipe = { id: "elixir_of_sharp_detection", name: "Elixir of Sharp Detection", category: "alchemy", ingredients: [{ itemId: "Oil of Storms", amount: 1 }] };
const items = buildProcessingItems(all, (name) => (name === "Elixir of Sharp Detection" ? { recipe: alchemyRecipe, category: "alchemy" } : none()));
const names = (rows: { item: { name: string } }[]) => rows.map((r) => r.item.name);

describe("Crystals filter", () => {
	const crystal = way("Pure Iron Crystal", "heating", [["Pure Iron Ore", 5]]);
	const crystalShard = way("Sharp Black Crystal Shard", "grinding", [["Black Crystal", 1]]);
	const mixed = buildProcessingItems([...all, crystal, crystalShard], () => null);
	it("keeps only crystal names, and a crystal shard stays out", () => {
		const r = processingList(mixed, base({ filter: { ...DEFAULT_PROCESSING_FILTER, crystalsOnly: true } }));
		expect(names(r.rows)).toEqual(["Pure Iron Crystal"]);
	});
	it("counts the methods under the filter and counts as an active filter", () => {
		const f = { ...DEFAULT_PROCESSING_FILTER, crystalsOnly: true };
		const r = processingList(mixed, base({ filter: f }));
		expect(r.methodCounts.get("heating")).toBe(1);
		expect(r.methodCounts.get("grinding")).toBeUndefined();
		expect(isProcessingFilterActive(f)).toBe(true);
	});
});

describe("processing filter defaults", () => {
	it("opens on Most used, all methods, gear hidden, other ways closed", () => {
		expect(DEFAULT_PROCESSING_FILTER).toEqual({ method: "all", sort: "used", showGear: false, crystalsOnly: false, otherWaysOpen: false });
	});
	it("is active for a method or the gear switch, never for sort or the open list", () => {
		expect(isProcessingFilterActive(DEFAULT_PROCESSING_FILTER)).toBe(false);
		expect(isProcessingFilterActive({ ...DEFAULT_PROCESSING_FILTER, sort: "az", otherWaysOpen: true })).toBe(false);
		expect(isProcessingFilterActive({ ...DEFAULT_PROCESSING_FILTER, method: "heating" })).toBe(true);
		expect(isProcessingFilterActive({ ...DEFAULT_PROCESSING_FILTER, showGear: true })).toBe(true);
	});
});

describe("items and default way", () => {
	it("groups ways into one item per name", () => {
		expect(items).toHaveLength(7);
		expect(items.find((i) => i.name === "Purified Water")?.ways).toHaveLength(2);
	});
	it("defaults to primary, else the first way that melts no gear, else the first", () => {
		const pinned = way("X", "heating", [["a", 1]], { primary: true, meltsGear: true });
		expect(pickDefaultWay([shardGear, shard])).toBe(shard);
		expect(pickDefaultWay([shardGear, pinned, shard])).toBe(pinned);
		expect(pickDefaultWay([trace, trace2])).toBe(trace);
	});
	it("an existing recipe is the item's recipe and the processing ways stay", () => {
		const it = items.find((i) => i.name === "Elixir of Sharp Detection")!;
		expect(it.defaultRecipe).toBe(alchemyRecipe);
		expect(it.defaultWay).toBe(sharpDetection);
	});
	it("counts and hides the gear ways", () => {
		const s = items.find((i) => i.name === "Melted Iron Shard")!;
		expect(gearWayCount(s)).toBe(1);
		expect(shownWays(s, false)).toEqual([shard]);
		expect(shownWays(s, true)).toHaveLength(2);
	});
});

describe("list filtering", () => {
	it("hides gear-only items while the switch is off, shows them with it on", () => {
		expect(names(processingList(items, base()).rows)).not.toContain("Trace of Nature");
		const on = processingList(items, base({ filter: { ...DEFAULT_PROCESSING_FILTER, showGear: true } }));
		expect(names(on.rows)).toContain("Trace of Nature");
		expect(on.rows.find((r) => r.item.name === "Trace of Nature")?.melts).toBe(true);
	});
	it("matches the item name", () => {
		expect(names(processingList(items, base({ query: "steel" })).rows)).toEqual(["Steel"]);
	});
	it("matches the inputs of processing ways: a search finds the item through its input", () => {
		const r = processingList(items, base({ query: "turbid" })).rows;
		expect(names(r)).toEqual(["Purified Water"]);
		expect(r[0].via).toBe(true);
		expect(r[0].recipe).toBe(water2);
		expect(names(processingList(items, base({ query: "iron" })).rows).sort()).toEqual(["Iron Ingot", "Melted Iron Shard", "Steel"]);
	});
	it("does not match the inputs of an existing cooking or alchemy recipe", () => {
		expect(processingList(items, base({ query: "oil of storms" })).rows).toHaveLength(0);
	});
	it("shows the exact input way ahead of a default partial match within the eligible ways", () => {
		const partial = way("Candy", "heating", [["Refined Sugar", 1]], { primary: true });
		const exact = way("Candy", "grinding", [["Sugar", 1]]);
		const gear = way("Candy", "heating", [["Sugar", 1]], { meltsGear: true });
		const output = way("Sugar", "heating", [["Refined Sugar", 1]]);
		const candy = buildProcessingItems([partial, exact, gear, output], none);
		const opts = base({ query: " Sugar " });
		expect(processingList(candy, opts).rows.map((row) => row.recipe)).toEqual([output, exact]);
		const heating = { ...opts.filter, method: "heating" as const };
		expect(processingList(candy, { ...opts, filter: heating }).rows[1].recipe).toBe(partial);
		expect(processingList(candy, { ...opts, filter: { ...heating, showGear: true } }).rows[1].recipe).toBe(gear);
	});
	it("counts and shows a craftable selected-method way even if the all-methods default is uncraftable", () => {
		const primary = way("Candy", "heating", [["Sugar", 1]], { primary: true });
		const alternate = way("Candy", "grinding", [["Sugar", 2]]);
		const candy = buildProcessingItems([primary, alternate], none);
		const opts = base({ craftableOnly: true, canMake: (recipe) => recipe === alternate ? 3 : 0 });
		expect(processingList(candy, opts).rows).toHaveLength(0);
		const selected = processingList(candy, { ...opts, filter: { ...opts.filter, method: "grinding" } });
		expect(selected.allMethods).toBe(0);
		expect(selected.methodCounts.get("heating")).toBeUndefined();
		expect(selected.methodCounts.get("grinding")).toBe(1);
		expect(selected.rows[0]).toMatchObject({ recipe: alternate, canProcess: 3 });
	});
	it("an item matched by name shows its default way, not a via way", () => {
		const r = processingList(items, base({ query: "purified" })).rows[0];
		expect(r.via).toBe(false);
		expect(r.recipe).toBe(water1);
		expect(r.otherWays).toBe(1);
	});
	it("an item with an existing recipe shows it; a way found by input shows the way", () => {
		const byName = processingList(items, base({ query: "sharp detection" })).rows[0];
		expect(byName.recipe).toBe(alchemyRecipe);
		expect(byName.isWay).toBe(false);
		expect(byName.otherWays).toBe(1);
		const byInput = processingList(items, base({ query: "blue reagent" })).rows[0];
		expect(byInput.recipe).toBe(sharpDetection);
		expect(byInput.via).toBe(true);
	});
	it("the Method filter keeps items with a shown way of that method and counts them", () => {
		const r = processingList(items, base({ filter: { ...DEFAULT_PROCESSING_FILTER, method: "heating" } }));
		expect(names(r.rows).sort()).toEqual(["Iron Ingot", "Melted Iron Shard", "Steel"]);
		expect(r.allMethods).toBe(6);
		expect(r.methodCounts.get("heating")).toBe(3);
		expect(r.methodCounts.get("filtering")).toBe(1);
		expect(r.methodCounts.get("grinding")).toBe(1);
		expect(r.wayTotal).toBe(3);
	});
	it("Favorites only keys on the item's default recipe id", () => {
		const r = processingList(items, base({ favoritesOnly: true, favorites: new Set([steel.id, alchemyRecipe.id]) }));
		expect(names(r.rows).sort()).toEqual(["Elixir of Sharp Detection", "Steel"]);
	});
	it("Can process now counts the recipe the row shows", () => {
		const canMake = (r: Recipe) => (r.id === steel.id ? 4 : 0);
		const r = processingList(items, base({ craftableOnly: true, canMake }));
		expect(names(r.rows)).toEqual(["Steel"]);
		expect(r.rows[0].canProcess).toBe(4);
	});
});

describe("list sorting", () => {
	const used = (name: string) => ({ "Black Stone Powder": 424, Steel: 6, "Iron Ingot": 33 })[name] ?? 0;
	it("Most used puts the most used first, ties by name", () => {
		const r = processingList(items, base({ usedIn: used })).rows;
		expect(names(r).slice(0, 3)).toEqual(["Black Stone Powder", "Iron Ingot", "Steel"]);
		expect(names(r).slice(3)).toEqual([...names(r).slice(3)].sort((a, b) => a.localeCompare(b)));
	});
	it("A-Z sorts by name", () => {
		const r = processingList(items, base({ usedIn: used, filter: { ...DEFAULT_PROCESSING_FILTER, sort: "az" } })).rows;
		expect(names(r)).toEqual([...names(r)].sort((a, b) => a.localeCompare(b)));
	});
});

describe("sort by profit", () => {
	const profit = (name: string) => ({ Steel: 900, "Iron Ingot": 100 })[name] ?? null;
	const sort = (extra: Partial<ProcessingQuery> = {}) =>
		processingList(items, base({ filter: { ...DEFAULT_PROCESSING_FILTER, sort: "profit" }, ...extra })).rows;
	it("puts the higher price first and the unpriced items last", () => {
		const r = sort({ profitOf: profit });
		expect(names(r).slice(0, 2)).toEqual(["Steel", "Iron Ingot"]);
		const rest = names(r).slice(2);
		expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
		expect(r[0].profit).toBe(900);
		expect(r[r.length - 1].profit).toBeNull();
	});
	it("keeps A to Z when there is no profitOf", () => {
		const r = sort();
		expect(names(r)).toEqual([...names(r)].sort((a, b) => a.localeCompare(b)));
	});
	it("leaves the default sort on Most used", () => {
		expect(DEFAULT_PROCESSING_FILTER.sort).toBe("used");
	});
});

describe("empty and edge states", () => {
	it("counts items that match only through ways that melt gear", () => {
		expect(processingList(items, base({ query: "ain longbow" })).rows).toHaveLength(0);
		expect(gearOnlyMatchCount(items, base({ query: "ain longbow" }))).toBe(1);
		expect(gearOnlyMatchCount(items, base({ query: "ain longbow", filter: { ...DEFAULT_PROCESSING_FILTER, showGear: true } }))).toBe(0);
	});
	it("names items whose name matches but that the switch hides", () => {
		expect(hiddenByGear(items, "trace of nature", false).map((i) => i.name)).toEqual(["Trace of Nature"]);
		expect(hiddenByGear(items, "trace of nature", true)).toEqual([]);
		expect(hiddenByGear(items, "", false)).toEqual([]);
		expect(hiddenByGear(items, "steel", false)).toEqual([]);
	});
	it("a method with no match leaves the list empty while all methods would match", () => {
		const r = processingList(items, base({ query: "water", filter: { ...DEFAULT_PROCESSING_FILTER, method: "heating" } }));
		expect(r.rows).toHaveLength(0);
		expect(r.allMethods).toBe(1);
	});
});

describe("ways", () => {
	it("orders ways you can make now first, then the file's order", () => {
		const a = way("P", "heating", [["a", 1]]);
		const b = way("P", "heating", [["b", 1]]);
		const c = way("P", "heating", [["c", 1]]);
		expect(orderWays([a, b, c], (r) => (r === c ? 2 : 0))).toEqual([c, a, b]);
	});
	it("writes a yield range with an en dash", () => {
		expect(yieldRange(powder)).toBe("60–100");
		expect(yieldRange(shard)).toBe("1");
	});
});
