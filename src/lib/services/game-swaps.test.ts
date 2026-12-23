import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Recipe } from "../models/recipe";
import { planRecipeConsumption } from "./ingredient-allocation";
import { calculateCanCraft, validAlternatives } from "./recipe-stock";
import { inventoryKey } from "./inventory-keys";

/**
 * The ingredient swaps the game's item pages list (owner, 2026-12-17), on real recipes: an
 * alternative carries its own amount (6 Mineral Water or 3 Purified Water), the craft count
 * and the stock a logged craft takes both follow it, and a swap never names its own dish.
 */
const recipesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes");
const load = (file: string) => (JSON.parse(fs.readFileSync(path.join(recipesDir, file), "utf8")) as { recipes: Recipe[] }).recipes;
const all = ["cooking.json", "alchemy.json", "draughts.json", "processing.json"].flatMap(load);
const named = (name: string) => all.find((r) => r.name === name)!;
const stock = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, v]) => [inventoryKey(k), v]));

describe("a swap with its own amount (Boiled Bird Eggs: 6 Mineral Water or 3 Purified Water)", () => {
	const eggs = named("Boiled Bird Eggs");
	const slot = eggs.ingredients.find((i) => i.itemId === "Mineral Water")!;

	it("lists Purified Water x3 on the Mineral Water x6 slot", () => {
		expect(slot.amount).toBe(6);
		expect(validAlternatives(slot)).toContainEqual({ itemId: "Purified Water", amount: 3 });
	});

	it("counts the stock of the swap by its own amount", () => {
		const others = Object.fromEntries(eggs.ingredients.filter((i) => i !== slot).map((i) => [i.itemId, i.amount * 10]));
		expect(calculateCanCraft(eggs, stock({ ...others, "Purified Water": 6 }))).toBe(2);
		// Each stack supplies a complete batch independently. Two partial stacks cannot combine.
		expect(calculateCanCraft(eggs, stock({ ...others, "Mineral Water": 6, "Purified Water": 3 }))).toBe(2);
		expect(calculateCanCraft(eggs, stock({ ...others, "Mineral Water": 4, "Purified Water": 1 }))).toBe(0);
		expect(calculateCanCraft(eggs, stock({ ...others, "Mineral Water": 7, "Purified Water": 2 }))).toBe(1);
	});

	it("logging a craft takes the listed item first, then the swap at its own ratio", () => {
		const plan = planRecipeConsumption(eggs, 1, stock({ "Mineral Water": 2, "Purified Water": 5 }));
		expect(plan.uses.get(inventoryKey("Mineral Water"))).toBe(2);
		// 4 Mineral Water short = 2 Purified Water (3 per 6).
		expect(plan.uses.get(inventoryKey("Purified Water"))).toBe(2);
		expect(plan.short.some((s) => s.itemId === "Mineral Water")).toBe(false);
	});
});

describe("several swaps on one slot keep the game's order (Stir-fried Bird: Deep Frying Oil)", () => {
	it("takes the first one held", () => {
		const bird = named("Stir-fried Bird");
		const slot = bird.ingredients.find((i) => i.itemId === "Deep Frying Oil")!;
		expect(validAlternatives(slot).map((a) => a.itemId)).toEqual(["Olive Oil", "Corn Oil", "Cottonseed Oil"]);
		const plan = planRecipeConsumption({ ...bird, ingredients: [slot] }, 1, stock({ "Corn Oil": 9, "Cottonseed Oil": 9 }));
		expect([...plan.uses]).toEqual([[inventoryKey("Corn Oil"), 2]]);
	});
});

describe("no swap names its own dish or its own slot", () => {
	it("holds for every recipe", () => {
		const bad: string[] = [];
		for (const r of all) {
			for (const ing of r.ingredients) {
				for (const alt of validAlternatives(ing)) {
					if (alt.itemId === r.name) bad.push(`${r.name}: swap ${alt.itemId} is the dish itself`);
					if (alt.itemId === ing.itemId) bad.push(`${r.name}: ${ing.itemId} swaps with itself`);
				}
			}
		}
		expect(bad).toEqual([]);
	});
});
