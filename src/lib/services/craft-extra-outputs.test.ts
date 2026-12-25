import { describe, expect, it } from "vitest";
import type { Recipe } from "$lib/models/recipe";
import { craftEntrySource, selectCraftResult, selectedCraftRecipe } from "./craft-session-result";
import { finalizedExtraOutputs, searchExtraOutputs } from "./craft-extra-outputs";

const primary = { itemId: "beer_recipe", name: "Beer" };
const powder = { itemId: "shining powder", name: "Shining Powder" };

describe("craft extra output drafts", () => {
	it.each(["", "0", "-1", "1.5", "1e2", "9007199254740992"])("rejects quantity %j", (quantity) => {
		expect(finalizedExtraOutputs([{ ...powder, quantity }], primary)).toBeNull();
	});

	it("keeps unchanged legacy identity and excludes duplicate products", () => {
		const legacy = { itemId: "retired_powder", name: "Retired Powder", quantity: "6" };
		expect(finalizedExtraOutputs([legacy, { ...powder, quantity: "19" }], primary)).toEqual([
			{ itemId: legacy.itemId, name: legacy.name, count: 6 },
			{ ...powder, count: 19 },
		]);
		expect(finalizedExtraOutputs([{ itemId: "beer", name: "BEER", quantity: "19" }], primary)).toBeNull();
		expect(finalizedExtraOutputs([
			{ ...powder, quantity: "2" }, { itemId: "shining_powder", name: "Powder", quantity: "3" },
		], primary)).toBeNull();
	});

	it("bounds the item list and excludes groups, the recipe product and selected items", () => {
		const items = [
			{ key: "beer", name: "Beer", isGroup: false },
			{ key: "shining powder", name: "Shining Powder", isGroup: false },
			{ key: "powder group", name: "Powder Group", isGroup: true },
			...Array.from({ length: 60 }, (_, index) => ({ key: `powder ${index}`, name: `Powder ${index}`, isGroup: false })),
		];
		expect(searchExtraOutputs(items, "b", [primary])).toEqual([]);
		expect(searchExtraOutputs(items, "beer", [primary])).toEqual([]);
		const result = searchExtraOutputs(items, "powder", [primary, powder]);
		expect(result).toHaveLength(12);
		expect(result[0]).toEqual({ itemId: "powder 0", name: "Powder 0" });
	});
});

describe("craft sharing source identity", () => {
	it("distinguishes Processing's displayed recipe and alternate with the same name", () => {
		const cooking: Recipe = { id: "beer", name: "Beer", category: "drink", ingredients: [] };
		const processing = { ...cooking, id: "processing-beer" };
		const catalogs = new Map([
			["cooking", { recipes: [cooking] }],
			["processing", { recipes: [processing] }],
		]);
		expect(selectedCraftRecipe(cooking, "processing", catalogs)).toEqual({ category: "cooking", recipeId: "beer" });
		expect(selectedCraftRecipe(processing, "processing", catalogs)).toEqual({ category: "processing", recipeId: "processing-beer" });
		expect(selectedCraftRecipe(cooking, "processing", new Map())).toBeNull();
	});

	it("shares a legacy Draught entry using its row ID and only after confirmation", () => {
		const row = { id: "old-draught", category: "Draught", recipeId: "example", recipeName: "Draught",
			timestamp: "2026-03-04", yielded: 2, crafted: 1, mastery: 0, canCraft: 1 };
		const source = craftEntrySource(row)!;
		expect(source).toEqual({ kind: "craft", entryId: row.id, category: "draughts", recipeId: row.recipeId });
		expect(selectCraftResult([row], source, { entries: new Map([[row.id, {}]]), timers: new Set() })).toBeNull();
		expect(selectCraftResult([row], source)?.yielded).toBe(2);
		expect(selectCraftResult([row], source)?.elapsedMs).toBeUndefined();
	});
});
