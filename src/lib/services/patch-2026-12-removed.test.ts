import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecipeIndex } from "./recipe-index";
import { remapFavorites, remapInventory, remapPlans, remapQueue } from "./recipe-renames";
import type { Recipe } from "$lib/models/recipe";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { recipes: Recipe[]; items?: { id: string; name: string }[] };
const files = ["alchemy", "cooking", "draughts", "furniture", "processing"] as const;
const catalogs = new Map(files.map((f) => [f, load(`${f}.json`)]));

/** Ids and names of what the game removed (alchemy 2026-09-03, processing Apeiron 2026-09-17). */
const REMOVED_ALCHEMY: Array<[string, string]> = [
	["flawless_spirit_stone", "Flawless Spirit Stone"],
	["rough_opulent_crystal", "Rough Opulent Crystal"],
	["spirit_stone_destruction", "Spirit Stone - Destruction"],
	["spirit_stone_guardian", "Spirit Stone - Guardian"],
	["tenacious_origin_of_life", "Tenacious Origin of Life"],
	["vell_s_fine_powder", "Vell's Fine Powder"],
	["shining_spirit_stone", "Shining Spirit Stone"],
];
const REMOVED_PROCESSING = ["necklace", "earring", "ring", "belt"].map((p) => `heating_apeiron_${p}`);
const REMOVED_IDS = [...REMOVED_ALCHEMY.map(([id]) => id), ...REMOVED_PROCESSING];
// Items only those recipes used, plus the seven outputs.
const GONE_ITEM_NAMES = [...REMOVED_ALCHEMY.map(([, n]) => n), "Reagent of Harmonious Spirits", "Mystical Spirit Powder"].map((n) => n.toLowerCase());

describe("recipes removed by the patches", () => {
	it("are absent from every recipe file", () => {
		for (const [cat, file] of catalogs) {
			for (const id of REMOVED_IDS) expect(file.recipes.find((r) => r.id === id), `${cat}:${id}`).toBeUndefined();
		}
		for (const [, name] of REMOVED_ALCHEMY) {
			expect(catalogs.get("alchemy")!.recipes.find((r) => r.name === name), name).toBeUndefined();
		}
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

	it("find no recipe: the Planner shows its 'could not resolve' line, the queue shows the saved name", () => {
		for (const id of REMOVED_IDS) expect(index.get(id.toLowerCase()), id).toBeUndefined();
		for (const [, name] of REMOVED_ALCHEMY) expect(index.get(name.toLowerCase()), name).toBeUndefined();
	});

	it("favorites keep the id (not shown, not deleted from the file)", () => {
		const saved = ["spirit_stone_destruction", "heating_apeiron_ring", "perfume_of_khalk"];
		expect(remapFavorites(saved)).toEqual(saved);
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
