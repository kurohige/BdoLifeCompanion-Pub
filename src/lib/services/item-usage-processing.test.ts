import { describe, it, expect } from "vitest";
import { buildItemIndex, directUsedInCount, obtainFor, showDropsFor, usageFor } from "./item-usage";
import type { Recipe } from "../models/recipe";

const cooked: Recipe = {
	id: "iron_stew",
	name: "Iron Stew",
	category: "cooking",
	ingredients: [{ itemId: "Melted Iron Shard", amount: 2 }],
};
const shardA: Recipe = {
	id: "heating_melted_iron_shard",
	name: "Melted Iron Shard",
	category: "processing",
	method: "heating",
	ingredients: [{ itemId: "Iron Ore", amount: 5 }],
	outputAmount: 1,
	outputAmountMax: 4,
	byproducts: [{ itemId: "Iron Ingot", amount: 1 }],
};
const shardB: Recipe = {
	id: "heating_melted_iron_shard__ain_longbow",
	name: "Melted Iron Shard",
	category: "processing",
	method: "heating",
	ingredients: [{ itemId: "Ain Longbow", amount: 1 }],
	outputAmount: 5,
	primary: true,
};
const flourCooking: Recipe = { id: "flour_cooking", name: "Flour", category: "cooking", ingredients: [{ itemId: "Wheat", amount: 1 }] };
const flourProcessing: Recipe = {
	id: "grinding_flour",
	name: "Flour",
	category: "processing",
	method: "grinding",
	ingredients: [{ itemId: "Wheat", amount: 3 }],
};

const index = buildItemIndex({
	catalogs: [
		{ category: "cooking", recipes: [cooked, flourCooking] },
		{ category: "processing", recipes: [shardA, shardB, flourProcessing] },
	],
	groups: {},
	ids: {},
});

describe("item usage with processing recipes", () => {
	it("lists every processing recipe that makes the item, the flagged primary first", () => {
		const u = usageFor(index, "Melted Iron Shard");
		expect(u.processedBy.map((p) => p.recipeId)).toEqual(["heating_melted_iron_shard__ain_longbow", "heating_melted_iron_shard"]);
		expect(u.processedBy[1]).toMatchObject({
			method: "heating",
			outputAmount: 1,
			outputAmountMax: 4,
			primary: false,
			inputs: [{ name: "Iron Ore", amount: 5 }],
		});
		expect(u.madeBy).toBeUndefined();
	});

	it("lists recipes that melt gear after the others, the file's order inside each group", () => {
		const gear1: Recipe = { id: "g1", name: "Trace", category: "processing", method: "heating", ingredients: [{ itemId: "Ain Longsword", amount: 1 }], meltsGear: true };
		const plain: Recipe = { id: "p1", name: "Trace", category: "processing", method: "heating", ingredients: [{ itemId: "Ore", amount: 1 }] };
		const gear2: Recipe = { id: "g2", name: "Trace", category: "processing", method: "heating", ingredients: [{ itemId: "Ain Bow", amount: 1 }], meltsGear: true };
		const plain2: Recipe = { id: "p2", name: "Trace", category: "processing", method: "grinding", ingredients: [{ itemId: "Rock", amount: 1 }] };
		const idx = buildItemIndex({ catalogs: [{ category: "processing", recipes: [gear1, plain, gear2, plain2] }], groups: {}, ids: {} });
		const u = usageFor(idx, "Trace");
		expect(u.processedBy.map((p) => p.recipeId)).toEqual(["p1", "p2", "g1", "g2"]);
		expect(u.processedBy.map((p) => p.meltsGear)).toEqual([false, false, true, true]);
	});

	it("a pinned gear recipe is still listed first", () => {
		const gear: Recipe = { id: "g1", name: "Trace", category: "processing", method: "heating", ingredients: [{ itemId: "Ain Longsword", amount: 1 }], meltsGear: true, primary: true };
		const plain: Recipe = { id: "p1", name: "Trace", category: "processing", method: "heating", ingredients: [{ itemId: "Ore", amount: 1 }] };
		const idx = buildItemIndex({ catalogs: [{ category: "processing", recipes: [plain, gear] }], groups: {}, ids: {} });
		expect(usageFor(idx, "Trace").processedBy.map((p) => p.recipeId)).toEqual(["g1", "p1"]);
	});

	it("a processed-only item has no 'crafted in' recipe, so obtainFor stays empty and the panel shows the processing rows", () => {
		const u = usageFor(index, "Melted Iron Shard");
		expect(obtainFor(u)).toBeNull();
	});

	it("an existing recipe stays the item's madeBy; the processing recipe is listed beside it", () => {
		const u = usageFor(index, "Flour");
		expect(u.madeBy?.recipeId).toBe("flour_cooking");
		expect(u.processedBy.map((p) => p.recipeId)).toEqual(["grinding_flour"]);
		expect(obtainFor(u)).toMatchObject({ kind: "recipe", category: "cooking" });
	});

	it("'Used in' includes processing recipes, with their method", () => {
		const ore = usageFor(index, "Iron Ore");
		expect(ore.usedIn).toHaveLength(1);
		expect(ore.usedIn[0]).toMatchObject({ recipeId: "heating_melted_iron_shard", category: "processing", method: "heating", amount: 5 });
		const wheat = usageFor(index, "Wheat");
		expect(wheat.usedIn.map((e) => e.category).sort()).toEqual(["cooking", "processing"]);
	});

	it("the Crafting list's 'used in' count includes processing uses (the Processing tab opens them)", () => {
		expect(directUsedInCount(index, "Wheat")).toBe(2);
		expect(directUsedInCount(index, "Iron Ore")).toBe(1);
	});

	it("'Drops at' is hidden for a processed item unless it also drops", () => {
		expect(showDropsFor(usageFor(index, "Melted Iron Shard"))).toBe(false);
		const dropping = buildItemIndex({
			catalogs: [{ category: "processing", recipes: [shardA] }],
			groups: {},
			ids: {},
			hunting: { spots: [{ id: "s", name: "Spot", loot: ["l"] }], items: { l: { name: "Melted Iron Shard" } } },
		});
		expect(showDropsFor(usageFor(dropping, "Melted Iron Shard"))).toBe(true);
		expect(showDropsFor(usageFor(index, "Iron Ore"))).toBe(true);
	});
});
