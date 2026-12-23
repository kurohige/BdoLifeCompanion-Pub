import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IngredientRef, Recipe } from "../models/recipe";
import {
	alternativesLine,
	anyIngredientHeld,
	calculateCanCraft,
	isSlotCovered,
	isSlotShort,
	stockedSlotCount,
} from "./recipe-stock";
import { mergeDuplicateIngredients, mergeDuplicateSlots, repeatedIngredientIds } from "./recipe-ingredients";

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));

const recipe = (ingredients: IngredientRef[]): Recipe => ({
	id: "r",
	name: "R",
	category: "cooking",
	ingredients,
});
const inv = (entries: Record<string, number>) => new Map(Object.entries(entries));

const BEER = recipe([
	{
		itemId: "Starch",
		amount: 5,
		alternatives: [
			{ itemId: "Potato", amount: 5 },
			{ itemId: "Corn", amount: 5 },
			{ itemId: "Wheat", amount: 5 },
		],
	},
	{ itemId: "Mineral Water", amount: 6 },
	{ itemId: "Leavening Agent", amount: 2 },
]);

describe("a slot an alternative covers", () => {
	const stock = inv({ potato: 40, "mineral water": 30, "leavening agent": 8 });

	it("counts as stocked and is not short, and the craft count agrees", () => {
		expect(calculateCanCraft(BEER, stock)).toBe(4);
		expect(stockedSlotCount(BEER, stock)).toBe(3);
		expect(isSlotCovered(BEER.ingredients[0], stock)).toBe(true);
		expect(isSlotShort(BEER.ingredients[0], BEER, stock)).toBe(false);
	});

	it("counts whole batches by ingredient without pooling partial stacks", () => {
		const r = recipe([BEER.ingredients[0]]);
		expect(calculateCanCraft(r, inv({ wheat: 2, corn: 3 }))).toBe(0);
		expect(calculateCanCraft(r, inv({ wheat: 7, corn: 8, starch: 4 }))).toBe(2);
		expect(calculateCanCraft(r, inv({ wheat: 7, corn: 8, starch: 5 }))).toBe(3);
	});

	it("counts each physical stock once even if alternatives repeat under another case", () => {
		const r = recipe([{ itemId: "A", amount: 4, alternatives: [
			{ itemId: "a", amount: 4 }, { itemId: "B", amount: 2 }, { itemId: "b", amount: 2 },
		] }]);
		expect(calculateCanCraft(r, inv({ a: 6, b: 3 }))).toBe(2);
	});

	it("stays short when nothing covers it", () => {
		const partial = inv({ wheat: 3, "mineral water": 30, "leavening agent": 8 });
		expect(calculateCanCraft(BEER, partial)).toBe(0);
		expect(stockedSlotCount(BEER, partial)).toBe(2);
		expect(isSlotShort(BEER.ingredients[0], BEER, partial)).toBe(true);
	});

	it("uses the alternative's own amount, not the slot's", () => {
		const r = recipe([{ itemId: "Fisher's Elixir", amount: 36, alternatives: [{ itemId: "Skilled Fisher's Elixir", amount: 12 }] }]);
		expect(isSlotCovered(r.ingredients[0], inv({ "skilled fisher's elixir": 12 }))).toBe(true);
		expect(isSlotCovered(r.ingredients[0], inv({ "skilled fisher's elixir": 11 }))).toBe(false);
		expect(calculateCanCraft(r, inv({ "skilled fisher's elixir": 25 }))).toBe(2);
	});

	it("holding only an alternative still makes the recipe's other rows count as short", () => {
		const onlyAlt = inv({ potato: 40 });
		expect(anyIngredientHeld(BEER, onlyAlt)).toBe(true);
		expect(isSlotShort(BEER.ingredients[1], BEER, onlyAlt)).toBe(true);
		expect(anyIngredientHeld(BEER, inv({}))).toBe(false);
		expect(isSlotShort(BEER.ingredients[1], BEER, inv({}))).toBe(false);
	});

	it("skips string alternatives and zero amounts, as calculateCanCraft always did", () => {
		const r = recipe([
			{
				itemId: "X",
				amount: 2,
				alternatives: ["Y" as never, { itemId: "Z", amount: 0 }],
			},
		]);
		expect(calculateCanCraft(r, inv({ y: 99, z: 99 }))).toBe(0);
		expect(alternativesLine(r.ingredients[0], inv({}), false)).toBeNull();
	});
});

describe("stocked count and craft count agree on the real recipes", () => {
	const files = ["cooking", "alchemy", "draughts"].map((c) => readJson(`recipes/${c}.json`) as { recipes: Recipe[] });
	// As the app sees them: the repository merges repeated materials at load.
	const recipes = mergeDuplicateSlots(files.flatMap((f) => f.recipes));

	// Deterministic pseudo-random stock, so a failure reproduces.
	function rng(seed: number) {
		let s = seed;
		return () => {
			s = (s * 1664525 + 1013904223) % 4294967296;
			return s / 4294967296;
		};
	}

	it("every ingredient amount is positive (the equivalence below needs it)", () => {
		const bad = recipes.filter((r) => r.ingredients.some((i) => !(i.amount > 0))).map((r) => r.name);
		expect(bad).toEqual([]);
	});

	it("canCraft >= 1 exactly when every slot counts as stocked", () => {
		const disagreements: string[] = [];
		for (let seed = 1; seed <= 6; seed++) {
			const next = rng(seed);
			for (const r of recipes) {
				const stock = new Map<string, number>();
				for (const ing of r.ingredients) {
					// Mix of nothing, a little, and plenty, on listed items and on alternatives.
					for (const name of [ing.itemId, ...(ing.alternatives ?? []).map((a) => (typeof a === "object" ? a.itemId : a))]) {
						const roll = next();
						if (roll > 0.55) stock.set(name.toLowerCase(), Math.floor(next() * 12 * (roll > 0.85 ? 10 : 1)));
					}
				}
				const crafts = calculateCanCraft(r, stock);
				const stocked = stockedSlotCount(r, stock);
				const allStocked = stocked === r.ingredients.length;
				if ((crafts >= 1) !== allStocked) disagreements.push(`${r.name} seed ${seed}: crafts ${crafts}, stocked ${stocked}/${r.ingredients.length}`);
				// And a short row can never sit in a recipe that can be crafted.
				if (crafts >= 1 && r.ingredients.some((i) => isSlotShort(i, r, stock))) disagreements.push(`${r.name} seed ${seed}: short row in a craftable recipe`);
			}
		}
		expect(disagreements).toEqual([]);
	});
});

describe("alternativesLine", () => {
	it("leads with Any of for a group and Or for a real item", () => {
		expect(alternativesLine(BEER.ingredients[0], inv({}), true)?.lead).toBe("any");
		expect(alternativesLine(BEER.ingredients[0], inv({}), false)?.lead).toBe("or");
	});

	it("has no line for a slot without alternatives", () => {
		expect(alternativesLine(BEER.ingredients[1], inv({}), false)).toBeNull();
	});

	it("orders covering first (most crafts first), then held (most first), then the rest in data order", () => {
		const r = recipe([
			{
				itemId: "Fruit",
				amount: 4,
				alternatives: ["A", "B", "C", "D", "E", "F"].map((n) => ({ itemId: n, amount: 4 })),
			},
		]);
		const line = alternativesLine(r.ingredients[0], inv({ b: 5, c: 3, d: 2, e: 9, f: 0 }), true)!;
		expect(line.tokens.map((t) => t.itemId)).toEqual(["E", "B", "C", "D", "A", "F"]);
		expect(line.tokens.map((t) => t.covers)).toEqual([true, true, false, false, false, false]);
	});

	it("shows the amount only when it differs from the slot's", () => {
		const r = recipe([
			{
				itemId: "Fisher's Elixir",
				amount: 36,
				alternatives: [
					{ itemId: "Skilled Fisher's Elixir", amount: 12 },
					{ itemId: "Same Amount Elixir", amount: 36 },
				],
			},
		]);
		const line = alternativesLine(r.ingredients[0], inv({}), false)!;
		expect(line.tokens.map((t) => [t.itemId, t.showNeed])).toEqual([
			["Skilled Fisher's Elixir", true],
			["Same Amount Elixir", false],
		]);
	});
});

describe("a material listed in two slots", () => {
	const TWICE = recipe([
		{ itemId: "Flax Fabric", amount: 200 },
		{ itemId: "Trace of Nature", amount: 50 },
		{ itemId: "Flax Fabric", amount: 30 },
	]);

	it("merges into one slot with the summed amount, keeping first position", () => {
		expect(repeatedIngredientIds(TWICE)).toEqual(["Flax Fabric"]);
		const merged = mergeDuplicateIngredients(TWICE.ingredients);
		expect(merged).toEqual([
			{ itemId: "Flax Fabric", amount: 230 },
			{ itemId: "Trace of Nature", amount: 50 },
		]);
	});

	it("leaves recipes without repeats untouched (same object)", () => {
		expect(mergeDuplicateSlots([BEER])[0]).toBe(BEER);
	});

	it("the demand is the sum: 200 held covers neither slot pair, 230 covers one craft", () => {
		const [r] = mergeDuplicateSlots([TWICE]);
		expect(calculateCanCraft(r, inv({ "flax fabric": 200, "trace of nature": 50 }))).toBe(0);
		expect(calculateCanCraft(r, inv({ "flax fabric": 230, "trace of nature": 50 }))).toBe(1);
		expect(calculateCanCraft(r, inv({ "flax fabric": 460, "trace of nature": 100 }))).toBe(2);
		expect(stockedSlotCount(r, inv({ "flax fabric": 200, "trace of nature": 50 }))).toBe(1);
	});

	it("does not mutate its input", () => {
		mergeDuplicateIngredients(TWICE.ingredients);
		expect(TWICE.ingredients).toHaveLength(3);
	});
});
