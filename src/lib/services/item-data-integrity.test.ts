import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectItemNames, type ItemDataFiles } from "./item-id-resolution";
import { repeatedIngredientIds } from "./recipe-ingredients";

/**
 * Guards the item data cleaned up in Phase A (docs/ITEM_DATA_TODO.md): recipe
 * alternatives are all { itemId, amount }, and item-ids.json only names items the
 * app really uses. Re-run scripts/build_item_ids.mjs after changing recipe data.
 */

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));

// Every file in recipes/ whose JSON has a `recipes` list is a recipe file, found by shape so a
// new one (processing.json) is checked without editing this test. Others (furniture-kinds.json) are skipped.
type RecipeFile = {
	recipes: Array<{ name: string; ingredients?: Array<{ itemId: string; alternatives?: unknown }> }>;
	items?: Array<{ name: string }>;
};
const recipeFiles: Record<string, RecipeFile> = {};
for (const f of fs.readdirSync(path.join(dataDir, "recipes")).filter((n) => n.endsWith(".json")).sort()) {
	const json = readJson(`recipes/${f}`);
	if (json && Array.isArray(json.recipes)) recipeFiles[f.replace(/\.json$/, "")] = json;
}
const data: ItemDataFiles = {
	recipes: recipeFiles as unknown as ItemDataFiles["recipes"],
	grinding: readJson("grinding/grindspots.json"),
	hunting: readJson("hunting/huntingspots.json"),
	gathering: readJson("gathering/gathering-items.json"),
};
const itemIds = readJson("items/item-ids.json") as {
	ids: Record<string, number>;
	groups: Record<string, { label: string; members: string[]; memberIds?: Record<string, number> }>;
	unresolved: string[];
	kinds?: Record<string, string>;
};

describe("recipe alternatives", () => {
	it("finds the recipe files by itself", () => {
		expect(Object.keys(recipeFiles).length).toBeGreaterThan(0);
		for (const name of ["cooking", "alchemy", "draughts", "furniture"]) expect(recipeFiles[name]).toBeDefined();
		expect(recipeFiles["furniture-kinds"]).toBeUndefined();
	});

	for (const [category, file] of Object.entries(recipeFiles)) {
		it(`${category}: every alternative is an object with an itemId and a positive amount`, () => {
			const bad: string[] = [];
			for (const recipe of file.recipes) {
				for (const ing of recipe.ingredients ?? []) {
					if (ing.alternatives === undefined) continue;
					if (!Array.isArray(ing.alternatives) || ing.alternatives.length === 0) {
						bad.push(`${recipe.name} / ${ing.itemId}: alternatives is empty or not a list`);
						continue;
					}
					for (const alt of ing.alternatives) {
						const ok =
							typeof alt === "object" &&
							alt !== null &&
							typeof alt.itemId === "string" &&
							alt.itemId.length > 0 &&
							typeof alt.amount === "number" &&
							alt.amount > 0;
						if (!ok) bad.push(`${recipe.name} / ${ing.itemId}: ${JSON.stringify(alt)}`);
					}
				}
			}
			expect(bad).toEqual([]);
		});
	}

	it("no item is named after a leaked image file", () => {
		for (const file of Object.values(recipeFiles)) {
			for (const item of file.items ?? []) {
				expect(item.name).not.toMatch(/\.(png|webp|jpe?g)$/i);
			}
		}
	});
});

describe("a recipe lists a material once", () => {
	// Known repeats, kept as the data source states them (the owner verifies in game). The app
	// merges them into one summed slot at load (recipe-ingredients.ts), so they are harmless;
	// a NEW repeat fails here so it gets looked at instead of slipping in unnoticed.
	const KNOWN_REPEATS = [
		"alchemy: Sturdy Whale Tendon Elixir: Sturdy Forest Tread",
		"alchemy: Sturdy Whale Tendon Potion: Sturdy Forest Tread",
		"furniture: Bandless Coral Carpet: Flax Fabric",
	];

	it("only the pinned recipes repeat a material", () => {
		const found: string[] = [];
		for (const [category, file] of Object.entries(recipeFiles)) {
			for (const r of file.recipes) {
				for (const id of repeatedIngredientIds({ ingredients: r.ingredients ?? [] })) found.push(`${category}: ${r.name}: ${id}`);
			}
		}
		expect(found.sort()).toEqual([...KNOWN_REPEATS].sort());
	});
});

describe("item-ids.json", () => {
	const used = new Set(collectItemNames(data).map((e) => e.key));

	it("every id key is an item name the app uses", () => {
		const stray = Object.keys(itemIds.ids).filter((k) => !used.has(k));
		expect(stray).toEqual([]);
	});

	it("every id is a positive integer", () => {
		for (const id of Object.values(itemIds.ids)) {
			expect(Number.isInteger(id) && id > 0).toBe(true);
		}
	});

	it("every group and every unresolved name is an item name the app uses", () => {
		expect(Object.keys(itemIds.groups).filter((k) => !used.has(k))).toEqual([]);
		expect(itemIds.unresolved.filter((k) => !used.has(k))).toEqual([]);
	});

	it("every group member is a name the app uses, and a name is in only one list", () => {
		for (const g of Object.values(itemIds.groups)) {
			// A pinned group (memberIds) carries its own member ids; the others name items the app uses.
			if (g.memberIds) {
				for (const m of g.members) expect(Number.isInteger(g.memberIds[m])).toBe(true);
			} else {
				for (const m of g.members) expect(used.has(m)).toBe(true);
			}
		}
		const seen = new Set<string>();
		for (const k of [...Object.keys(itemIds.ids), ...Object.keys(itemIds.groups), ...itemIds.unresolved]) {
			expect(seen.has(k)).toBe(false);
			seen.add(k);
		}
	});
});

describe("furniture.json", () => {
	const furniture = recipeFiles.furniture as unknown as {
		workshops: Array<{ id: string; maxLevel: number }>;
		recipes: Array<{
			name: string;
			ingredients: Array<{ itemId: string; amount: number }>;
			craftedAt: Array<{ workshop: string; level: number }>;
			tags?: string[];
		}>;
	};
	const workshopIds = new Set(furniture.workshops.map((w) => w.id));
	const used = new Set(collectItemNames(data).map((e) => e.key));
	const mapped = new Set([...Object.keys(itemIds.ids), ...Object.keys(itemIds.groups), ...itemIds.unresolved]);

	it("every ingredient and output name is in the id map, a group or the unresolved list", () => {
		const missing: string[] = [];
		for (const r of furniture.recipes) {
			for (const name of [r.name, ...r.ingredients.map((i) => i.itemId)]) {
				if (!mapped.has(name.toLowerCase())) missing.push(name);
			}
		}
		expect([...new Set(missing)]).toEqual([]);
	});

	it("every craftedAt names a workshop that exists, at a level the workshop has", () => {
		const bad: string[] = [];
		const maxLevel = new Map(furniture.workshops.map((w) => [w.id, w.maxLevel]));
		for (const r of furniture.recipes) {
			if (r.craftedAt.length === 0) bad.push(`${r.name}: no craftedAt`);
			for (const c of r.craftedAt) {
				if (!workshopIds.has(c.workshop)) bad.push(`${r.name}: unknown workshop ${c.workshop}`);
				else if (c.level < 1 || c.level > maxLevel.get(c.workshop)!) bad.push(`${r.name}: level ${c.level} at ${c.workshop}`);
			}
		}
		expect(bad).toEqual([]);
	});

	it("no recipe has an empty ingredient list, and every amount is a positive integer", () => {
		const bad = furniture.recipes.filter(
			(r) => r.ingredients.length === 0 || r.ingredients.some((i) => !Number.isInteger(i.amount) || i.amount <= 0),
		);
		expect(bad.map((r) => r.name)).toEqual([]);
	});

	it("recipe names are unique and [Manor] items carry the manor tag", () => {
		const names = furniture.recipes.map((r) => r.name.toLowerCase());
		expect(new Set(names).size).toBe(names.length);
		for (const r of furniture.recipes) {
			expect(r.tags?.includes("manor") ?? false).toBe(/^\[Manor\]/i.test(r.name));
		}
	});

	it("every 'Design: ' material is marked kind design, and kinds names only used items", () => {
		const kinds = itemIds.kinds ?? {};
		const designs = new Set<string>();
		for (const r of furniture.recipes) {
			for (const i of r.ingredients) if (/^design:\s/i.test(i.itemId)) designs.add(i.itemId.toLowerCase());
		}
		expect(designs.size).toBeGreaterThan(0);
		for (const d of designs) expect(kinds[d]).toBe("design");
		for (const [k, v] of Object.entries(kinds)) {
			expect(v).toBe("design");
			expect(used.has(k)).toBe(true);
		}
	});
});
