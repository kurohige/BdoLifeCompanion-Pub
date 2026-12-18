import { describe, it, expect } from "vitest";
import { allocateIngredientUse, planRecipeConsumption } from "./ingredient-allocation";
import type { Recipe } from "$lib/models/recipe";

const stock = (o: Record<string, number>) => new Map(Object.entries(o));
const P = { itemId: "Starch", amount: 2 };
const ALTS = [
	{ itemId: "Potato", amount: 2 },
	{ itemId: "Corn", amount: 2 },
];

describe("allocateIngredientUse", () => {
	it("takes only the listed item when it covers the need", () => {
		const r = allocateIngredientUse(6, P, ALTS, stock({ starch: 10, potato: 9 }));
		expect([...r.uses]).toEqual([["starch", 6]]);
		expect(r.shortfall).toBe(0);
	});

	it("takes the rest from alternative 1, then 2, in recipe order", () => {
		const r = allocateIngredientUse(10, P, ALTS, stock({ starch: 4, potato: 3, corn: 9 }));
		expect(r.uses.get("starch")).toBe(4);
		expect(r.uses.get("potato")).toBe(3);
		expect(r.uses.get("corn")).toBe(3);
		expect(r.shortfall).toBe(0);
	});

	it("skips an alternative that is not held", () => {
		const r = allocateIngredientUse(5, P, ALTS, stock({ starch: 1, corn: 9 }));
		expect([...r.uses]).toEqual([["starch", 1], ["corn", 4]]);
	});

	it("takes what is there and floors at 0 when the stock is short", () => {
		const r = allocateIngredientUse(10, P, ALTS, stock({ starch: 1, potato: 2 }));
		expect([...r.uses]).toEqual([["starch", 1], ["potato", 2]]);
		expect(r.shortfall).toBe(7);
	});

	it("takes nothing when nothing is held", () => {
		const r = allocateIngredientUse(4, P, ALTS, stock({}));
		expect(r.uses.size).toBe(0);
		expect(r.shortfall).toBe(4);
	});

	it("ignores an alternative with the same id as the listed item", () => {
		const r = allocateIngredientUse(5, P, [{ itemId: "STARCH", amount: 2 }], stock({ starch: 3 }));
		expect([...r.uses]).toEqual([["starch", 3]]);
		expect(r.shortfall).toBe(2);
	});

	it("converts by the alternative's own amount and rounds up to whole items", () => {
		// 36 listed units, an alternative that needs 12 per craft: 3 listed = 1 alternative.
		const fe = { itemId: "Fisher's Elixir", amount: 36 };
		const r = allocateIngredientUse(36, fe, [{ itemId: "Skilled Fisher's Elixir", amount: 12 }], stock({ "fisher's elixir": 6, "skilled fisher's elixir": 20 }));
		expect(r.uses.get("fisher's elixir")).toBe(6);
		expect(r.uses.get("skilled fisher's elixir")).toBe(10); // 30 left / 3
		expect(r.shortfall).toBe(0);
		// 7 left over a 3:1 ratio needs ceil(7/3) = 3, never a fraction.
		const r2 = allocateIngredientUse(7, fe, [{ itemId: "Skilled Fisher's Elixir", amount: 12 }], stock({ "skilled fisher's elixir": 20 }));
		expect(r2.uses.get("skilled fisher's elixir")).toBe(3);
	});

	it("a non-whole need rounds the alternative up and never goes negative", () => {
		const r = allocateIngredientUse(2.5, P, ALTS, stock({ starch: 1, potato: 5 }));
		expect(r.uses.get("starch")).toBe(1);
		expect(r.uses.get("potato")).toBe(2); // ceil(1.5)
		expect(r.shortfall).toBe(0);
	});

	it("a zero or negative need takes nothing", () => {
		expect(allocateIngredientUse(0, P, ALTS, stock({ starch: 5 })).uses.size).toBe(0);
		expect(allocateIngredientUse(-3, P, ALTS, stock({ starch: 5 })).uses.size).toBe(0);
	});
});

describe("planRecipeConsumption", () => {
	const recipe = {
		id: "r",
		name: "Dish",
		category: "cooking",
		ingredients: [
			{ itemId: "Starch", amount: 2, alternatives: [{ itemId: "Potato", amount: 2 }] },
			{ itemId: "Potato", amount: 1 },
			{ itemId: "Salt", amount: 1 },
		],
	} as Recipe;

	it("counts an item two slots name once, against the working stock", () => {
		// 2 crafts: slot 1 wants 4 starch (has 1) -> 3 potato; slot 2 wants 2 potato, only 1 left.
		const r = planRecipeConsumption(recipe, 2, stock({ starch: 1, potato: 4, salt: 5 }));
		expect(r.uses.get("starch")).toBe(1);
		expect(r.uses.get("potato")).toBe(4);
		expect(r.uses.get("salt")).toBe(2);
		expect(r.short).toEqual([{ itemId: "Potato", held: 4, need: 2 }]);
	});

	it("reports no shortage when stock covers every slot", () => {
		const r = planRecipeConsumption(recipe, 1, stock({ starch: 2, potato: 1, salt: 1 }));
		expect(r.short).toEqual([]);
	});
});
