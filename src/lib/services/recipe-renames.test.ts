import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_WHOLE_QTY } from "$lib/utils/quantity";
import { RENAMED_ITEMS, RENAMED_RECIPES, remapFavorites, remapInventory, remapPlans, remapQueue, nameMatches, renamedRecipeName } from "./recipe-renames";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const recipes = ["alchemy", "cooking", "furniture"].flatMap(
	(f) => JSON.parse(fs.readFileSync(path.join(dir, `recipes/${f}.json`), "utf8")).recipes as Array<{ id: string; name: string }>,
);

describe("recipe renames", () => {
	it("every kept recipe exists and no removed one is left", () => {
		for (const [oldId, kept] of Object.entries(RENAMED_RECIPES)) {
			expect(recipes.find((r) => r.id === oldId), oldId).toBeUndefined();
			expect(recipes.find((r) => r.id === kept.id)?.name, kept.id).toBe(kept.name);
		}
	});

	it("moves favorites and drops the duplicate", () => {
		expect(remapFavorites(["khalk_s_elixir", "perfume_of_khalk", "other"])).toEqual(["perfume_of_khalk", "other"]);
	});

	it("moves a plan's goal and completed steps", () => {
		const [p] = remapPlans([
			{ goalRecipeId: "elixir_of_deep_sea", goalRecipeName: "Elixir of Deep Sea", completedSteps: ["elixir_of_deep_sea", "x"] },
		]);
		expect(p).toEqual({ goalRecipeId: "perfume_of_deep_sea", goalRecipeName: "Perfume of Deep Sea", completedSteps: ["perfume_of_deep_sea", "x"] });
	});

	it("moves queue batches and adds two that now share a recipe", () => {
		const out = remapQueue([
			{ recipeId: "spirit_perfume_elixir", recipeName: "Spirit Perfume Elixir", quantity: 2 },
			{ recipeId: "perfume_of_spirits", recipeName: "Perfume of Spirits", quantity: 3 },
		]);
		expect(out).toEqual([{ recipeId: "perfume_of_spirits", recipeName: "Perfume of Spirits", quantity: 5 }]);
	});

	it("keeps the first batch and its position when a renamed recipe would overflow the saved quantity", () => {
		const batches = [
			{ id: "first", recipeId: "spirit_perfume_elixir", recipeName: "Spirit Perfume Elixir", quantity: MAX_WHOLE_QTY - 1 },
			{ id: "second", recipeId: "beer", recipeName: "Beer", quantity: 7 },
			{ id: "third", recipeId: "perfume_of_spirits", recipeName: "Perfume of Spirits", quantity: 3 },
		];
		const original = structuredClone(batches);
		expect(remapQueue(batches)).toEqual([
			{ ...original[2], id: "first", quantity: MAX_WHOLE_QTY },
			original[1],
		]);
		expect(batches).toEqual(original);
	});

	it("leaves other names alone", () => {
		expect(renamedRecipeName("Oil of Regeneration")).toBe("Oil of Regeneration");
	});
});

describe("corrected ingredient spellings", () => {
	const noClamp = (n: number) => n;

	it("moves stock from every old spelling, and from the loot log's id form, to the item's name", () => {
		for (const [old, name] of RENAMED_ITEMS) {
			for (const key of [old.toLowerCase(), old.toLowerCase().replace(/ /g, "_")]) {
				const { inventory, moved } = remapInventory(new Map([[key, 7]]), noClamp);
				expect([...inventory], key).toEqual([[name.toLowerCase(), 7]]);
				expect(moved, key).toBe(1);
			}
		}
	});

	it("adds the amounts when both spellings hold stock, whichever comes first", () => {
		for (const rows of [
			[["hp potion small", 1000], ["hp potion (small)", 50], ["beer", 3]],
			[["hp potion (small)", 50], ["beer", 3], ["hp potion small", 1000]],
		] as Array<Array<[string, number]>>) {
			const { inventory } = remapInventory(new Map(rows), noClamp);
			expect(inventory.get("hp potion (small)")).toBe(1050);
			expect(inventory.has("hp potion small")).toBe(false);
			expect(inventory.get("beer")).toBe(3);
			expect(inventory.size).toBe(2);
		}
	});

	it("changes nothing the second time", () => {
		const first = remapInventory(new Map(RENAMED_ITEMS.map(([old], i) => [old.toLowerCase(), i + 1])), noClamp).inventory;
		const second = remapInventory(first, noClamp);
		expect(second.moved).toBe(0);
		expect(second.inventory).toBe(first);
	});

	it("moves Coral Couch to the Coral Sofa and still finds it by the old name", () => {
		expect(remapFavorites(["coral_couch", "coral_sofa"])).toEqual(["coral_sofa"]);
		expect(renamedRecipeName("Coral Couch")).toBe("Coral Sofa");
		expect(remapInventory(new Map([["coral couch", 2]]), noClamp).inventory.get("coral sofa")).toBe(2);
		expect(nameMatches("Coral Sofa", "couch")).toBe(true);
	});
});
