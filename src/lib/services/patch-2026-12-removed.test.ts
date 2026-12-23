import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecipeIndex } from "./recipe-index";
import { countAvailableFavorites } from "./available-favorites";
import { remapFavorites, remapInventory, remapPlans, remapQueue, renamedRecipeId, renamedRecipeName } from "./recipe-renames";
import type { Recipe } from "$lib/models/recipe";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { recipes: Recipe[]; items?: { id: string; name: string }[] };
const files = ["alchemy", "cooking", "draughts", "furniture", "processing"] as const;
const catalogs = new Map(files.map((f) => [f, load(`${f}.json`)]));

const REMOVED_CRYSTALS = [
	["won_glorious_crystal_of_courage_ignore_knockback_resistance", "Won Glorious Crystal of Courage - Ignore Knockback Resistance", 15695],
	["bon_glorious_crystal_of_courage_ignore_knockback_resistance", "Bon Glorious Crystal of Courage - Ignore Knockback Resistance", 15696],
	["jin_glorious_crystal_of_courage_ignore_knockback_resistance", "Jin Glorious Crystal of Courage - Ignore Knockback Resistance", 15697],
	["olucas_crystal_ignore_knockback_resistance", "Olucas' Crystal - Ignore Knockback Resistance", 15708],
] as const;

/** Ids and names of recipes retired from the active catalog. */
const REMOVED_ALCHEMY: Array<[string, string]> = [
	["flawless_spirit_stone", "Flawless Spirit Stone"],
	["rough_opulent_crystal", "Rough Opulent Crystal"],
	["spirit_stone_destruction", "Spirit Stone - Destruction"],
	["spirit_stone_guardian", "Spirit Stone - Guardian"],
	["tenacious_origin_of_life", "Tenacious Origin of Life"],
	["vell_s_fine_powder", "Vell's Fine Powder"],
	["shining_spirit_stone", "Shining Spirit Stone"],
	...REMOVED_CRYSTALS.map(([id, name]): [string, string] => [id, name]),
];
const REMOVED_PROCESSING = ["necklace", "earring", "ring", "belt"].map((p) => `heating_apeiron_${p}`);
const REMOVED_IDS = [...REMOVED_ALCHEMY.map(([id]) => id), ...REMOVED_PROCESSING];
// Retired outputs and ingredients with no remaining recipes.
const GONE_ITEM_NAMES = [...REMOVED_ALCHEMY.map(([, n]) => n), "Reagent of Harmonious Spirits", "Mystical Spirit Powder", "Essence of Courage"].map((n) => n.toLowerCase());

describe("recipes removed by the patches", () => {
	it("are absent from every recipe file", () => {
		for (const [cat, file] of catalogs) {
			for (const id of REMOVED_IDS) expect(file.recipes.find((r) => r.id === id), `${cat}:${id}`).toBeUndefined();
		}
		for (const [, name] of REMOVED_ALCHEMY) {
			expect(catalogs.get("alchemy")!.recipes.find((r) => r.name === name), name).toBeUndefined();
		}
	});

	it("retires the four crystal source ids and keeps the separate Gallantry item mapping", () => {
		const alchemy = catalogs.get("alchemy")!;
		const sourceIds = alchemy.recipes.map((recipe: Recipe & { bdolytics_id?: number }) => recipe.bdolytics_id);
		const mapping = JSON.parse(fs.readFileSync(path.join(dir, "../items/item-ids.json"), "utf8"));
		for (const [, name, sourceId] of REMOVED_CRYSTALS) {
			expect(sourceIds).not.toContain(sourceId);
			expect(mapping.ids[name.toLowerCase()]).toBeUndefined();
		}
		expect(mapping.ids["essence of courage"]).toBeUndefined();
		expect(mapping.ids["essence of gallantry"]).toBe(45107);
	});

	it("are used as an ingredient or alternative by no recipe, and have no item entry left", () => {
		const used: string[] = [];
		for (const [cat, file] of catalogs) {
			for (const r of file.recipes) {
				for (const i of r.ingredients) {
					for (const n of [i.itemId, ...(i.alternatives ?? []).map((a) => a.itemId)]) {
						if (GONE_ITEM_NAMES.includes(n.toLowerCase())) used.push(`${cat}:${r.id} uses ${n}`);
					}
				}
			}
		}
		expect(used).toEqual([]);
		for (const it of catalogs.get("alchemy")!.items ?? []) expect(GONE_ITEM_NAMES.includes(it.name.toLowerCase()), it.name).toBe(false);
	});

	it("keeps the recipes the owner chose to keep", () => {
		const proc = catalogs.get("processing")!.recipes.map((r) => r.id);
		expect(proc).toContain("grinding_alchemy_stone_shard__sharp_spirit_stone_of_destruction");
		expect(proc.some((id) => id.startsWith("grinding_alchemy_stone_shard__sharp_spirit_stone_of_protection"))).toBe(true);
		expect(proc.filter((id) => id.startsWith("heating_causality_shardstone_")).length).toBeGreaterThanOrEqual(4);
	});
});

describe("saved references to a removed recipe", () => {
	const index = buildRecipeIndex([...catalogs].map(([cat, f]) => [cat, f]));

	it("preserves crystal references and keeps Courage and Gallantry stock distinct", () => {
		const favorites = REMOVED_CRYSTALS.map(([id]) => id);
		const plans = REMOVED_CRYSTALS.map(([id, name]) => ({ goalRecipeId: id, goalRecipeName: name, completedSteps: [id] }));
		const queue = REMOVED_CRYSTALS.map(([id, name]) => ({ recipeId: id, recipeName: name, quantity: 3 }));
		const stock = new Map(REMOVED_CRYSTALS.map(([, name]) => [name.toLowerCase(), 4]));
		stock.set("essence of courage", 3);
		stock.set("essence of gallantry", 5);
		expect(remapFavorites(favorites)).toEqual(favorites);
		expect(remapPlans(plans)).toEqual(plans);
		expect(remapQueue(queue)).toEqual(queue);
		for (const [id, name] of REMOVED_CRYSTALS) {
			expect(renamedRecipeId(id)).toBe(id);
			expect(renamedRecipeName(name)).toBe(name);
		}
		const remapped = remapInventory(stock, (name) => name);
		expect(remapped.moved).toBe(0);
		expect(remapped.inventory).toBe(stock);
	});

	it("find no recipe: the Planner shows its 'could not resolve' line, the queue shows the saved name", () => {
		for (const id of REMOVED_IDS) expect(index.get(id.toLowerCase()), id).toBeUndefined();
		for (const [, name] of REMOVED_ALCHEMY) expect(index.get(name.toLowerCase()), name).toBeUndefined();
	});

	it("favorites keep the id (not shown, not deleted from the file)", () => {
		const saved = ["spirit_stone_destruction", "heating_apeiron_ring", "perfume_of_khalk"];
		expect(remapFavorites(saved)).toEqual(saved);
		const availableIds = new Set([...catalogs.values()].flatMap((catalog) => catalog.recipes.map((recipe) => recipe.id)));
		expect(countAvailableFavorites(saved, availableIds)).toBe(1);
	});

	it("counts unique favorites in the loaded catalogs, including Processing and Furniture", () => {
		const processingId = catalogs.get("processing")!.recipes[0].id;
		const furnitureId = catalogs.get("furniture")!.recipes[0].id;
		const saved = Object.freeze([processingId, furnitureId, processingId, "missing_recipe"]);
		expect(countAvailableFavorites(saved, new Set())).toBe(0);
		expect(countAvailableFavorites(saved, new Set([processingId]))).toBe(1);
		expect(countAvailableFavorites(saved, new Set([processingId, furnitureId]))).toBe(2);
	});

	it("plans keep goal, name and completed steps untouched", () => {
		const plan = { goalRecipeId: "spirit_stone_guardian", goalRecipeName: "Spirit Stone - Guardian", completedSteps: ["flawless_spirit_stone", "x"] };
		expect(remapPlans([plan])).toEqual([plan]);
	});

	it("queue batches keep their id, saved name and quantity", () => {
		const batches = [{ recipeId: "heating_apeiron_belt", recipeName: "Apeiron Belt", quantity: 4 }, { recipeId: "vell_s_fine_powder", recipeName: "Vell's Fine Powder", quantity: 2 }];
		expect(remapQueue(batches)).toEqual(batches);
	});

	it("inventory stock under a removed item's name is never moved or deleted", () => {
		const inv = new Map([["flawless spirit stone", 12], ["mystical spirit powder", 300], ["spirit stone - destruction", 3]]);
		const r = remapInventory(inv, (n) => n);
		expect(r.moved).toBe(0);
		expect(r.inventory).toBe(inv);
	});
});
