import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectItemNames, type ItemDataFiles } from "./item-id-resolution";
import { repeatedIngredientIds } from "./recipe-ingredients";
import { shipMaterialName, shipStageName } from "./ship-item-names";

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
	barterItems: readJson("bartering/barter-items.json"),
	landGoods: readJson("bartering/land-goods.json"),
	shipUpgrades: readJson("bartering/ship-upgrades.json"),
	shipMaterials: readJson("bartering/ship-material-recipes.json"),
	treasures: readJson("treasures/treasures.json"),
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
	// The owner verified these two repeats in game on 2026-12-23.
	// The app sums their quantities at load. New repeats fail here and need review.
	const KNOWN_REPEATS = [
		"alchemy: Sturdy Whale Tendon Elixir: Sturdy Forest Tread",
		"alchemy: Sturdy Whale Tendon Potion: Sturdy Forest Tread",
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

	it("keeps the confirmed grain group member IDs and current Spirit Stones", () => {
		const facts = readJson("items/items.json").items;
		const crops = ["wheat", "barley", "potato", "sweet potato", "corn"];
		for (const [group, start] of [["flour", 7101], ["dough", 7201]] as const) {
			const memberIds = Object.fromEntries(crops.map((crop, i) => [`${crop} ${group}`, start + i]));
			expect(itemIds.groups[group].memberIds).toEqual(memberIds);
			for (const [name, id] of Object.entries(memberIds)) {
				expect(itemIds.ids[name]).toBe(id);
				expect(facts[id].substitutionGroup).toBe(group === "flour" ? 6002 : 6003);
			}
		}
		expect(itemIds.ids).toMatchObject({
			"destruction spirit stone": 45298,
			"guardian spirit stone": 45300,
			"life spirit stone": 45302,
			"sharp spirit stone of destruction": 45334,
			"sharp spirit stone of protection": 45340,
		});
	});

	it("links crystal outputs to the game ID on each alchemy recipe", () => {
		const recipes = readJson("recipes/alchemy.json").recipes as { name: string; bdolytics_id: number }[];
		const crystals = recipes.filter((r) => /^(Black Magic Crystal|Magic Crystal of Infinity) - /.test(r.name));
		expect(crystals.length).toBeGreaterThanOrEqual(49);
		for (const r of crystals) expect(itemIds.ids[r.name.toLowerCase()], r.name).toBe(r.bdolytics_id);
	});

	it("keeps the explicit barter, land goods and treasure IDs", () => {
		for (const item of data.barterItems!.items) {
			const resolved = itemIds.ids[item.name.toLowerCase()];
			if (item.codexId) expect(resolved, item.name).toBe(item.codexId);
			else expect(resolved, item.name).toBeGreaterThan(0);
		}
		for (const item of data.landGoods!.items) {
			if (item.marketId) expect(itemIds.ids[item.name.toLowerCase()], item.name).toBe(item.marketId);
			if (item.currentName) {
				expect(item.marketId, item.name).toBeDefined();
				expect(itemIds.ids[item.currentName.toLowerCase()], item.currentName).toBe(item.marketId);
			}
		}
		for (const treasure of data.treasures!.treasures) {
			for (const piece of treasure.pieces) expect(itemIds.ids[piece.name.toLowerCase()], piece.name).toBe(piece.itemId);
		}
		expect(itemIds.ids["[level 7] tarif magic pot"]).toBe(800236);
		expect(itemIds.ids["trace of earth"]).toBe(5954);
		expect(itemIds.ids["trace of forest"]).toBe(5960);
		expect(data.landGoods!.items.find((item) => item.id === "trace_of_forest")?.currentName).toBe("Trace of Nature");
		expect(itemIds.ids["trace of nature"]).toBe(5960);
		const unmappedLandGoods = data.landGoods!.items
			.filter((item) => itemIds.ids[item.name.toLowerCase()] === undefined)
			.map((item) => item.name);
		expect(unmappedLandGoods).toEqual(["Stone Jar"]);
		expect(itemIds.unresolved).toContain("stone jar");
	});

	it("keeps the game item ID of each compass and map piece", () => {
		const pieceIds = Object.fromEntries(
			data.treasures!.treasures.flatMap((treasure) =>
				treasure.pieces.map((piece) => [piece.id, piece.itemId]),
			),
		);
		expect(pieceIds).toMatchObject({
			compass_parts_hystria_1: 44277,
			compass_parts_hystria_2: 44279,
			compass_parts_aakman: 44278,
			map_piece_sulfur_1: 44273,
			map_piece_sulfur_2: 44275,
			map_piece_pila_ku_1: 44274,
			map_piece_pila_ku_2: 44276,
		});
	});

	describe("imported item facts and text", () => {
		const { items } = readJson("items/items.json") as {
			items: Record<string, { weight?: number }>;
		};
		const english = readJson("items/text.en.json") as Record<string, { description?: string }>;
		const spanish = readJson("items/text.es.json") as Record<string, { description?: string }>;

		it("keeps the expected weight and both language descriptions for all barter items", () => {
			const { items: barterItems, tierProperties } = data.barterItems!;
			expect(barterItems).toHaveLength(123);
			for (const item of barterItems) {
				const id = itemIds.ids[item.name.toLowerCase()];
				expect(id, item.name).toBeGreaterThan(0);
				expect(items[id]?.weight, item.name).toBe(tierProperties[item.tier].weight);
				expect(english[id]?.description?.trim(), item.name).toBeTruthy();
				expect(spanish[id]?.description?.trim(), item.name).toBeTruthy();
			}
		});

		it("keeps all seven map and compass pieces at 0.30 LT with both language descriptions", () => {
			for (let id = 44273; id <= 44279; id++) {
				expect(items[id]?.weight, String(id)).toBe(0.3);
				expect(english[id]?.description?.trim(), String(id)).toBeTruthy();
				expect(spanish[id]?.description?.trim(), String(id)).toBeTruthy();
			}
		});
	});

	it("resolves every ship stage and stage material with its variant and part", () => {
		const id = (name: string) => itemIds.ids[name.toLowerCase()];
		for (const path of data.shipUpgrades!.paths) {
			expect(id(shipStageName(path.label)), path.label).toBeGreaterThan(0);
			for (const stage of path.stages) {
				expect(id(shipStageName(stage.name)), stage.name).toBeGreaterThan(0);
				for (const mat of stage.materials) expect(id(shipMaterialName(mat.name, path.variant, stage.id)), mat.name).toBeGreaterThan(0);
			}
		}
		expect(id(shipStageName("Panokseon Cheongun"))).toBe(49037);
		expect(id(shipStageName("Carrack Advance (Falasi's Cannon)"))).toBe(49778);
		expect(id(shipStageName("Carrack Advance"))).toBe(49029);
		expect(id(shipStageName("Epheria Caravel: Brass Prow +10"))).toBe(49653);
		expect(id(shipStageName("Epheria Galleass: Dragon Prow +10"))).toBe(49667);
		expect(id(shipMaterialName("+10 Epheria Carrack: Chiro's Cannon", "volante"))).toBe(49766);
		expect(id(shipMaterialName("Falasi's Epheria Carrack Parts Upgrade Permit", "valor"))).toBe(59467);
		expect(id(shipMaterialName("+10 Panokseon: Byukgye's Plating", "panokseon"))).toBe(59409);
		expect(id(shipMaterialName("Blueprint: Cheongun", "panokseon", "cheongun_sail"))).toBe(821359);
		expect(shipMaterialName("Blueprint: Cheongun", "panokseon")).toBe("Blueprint: Cheongun");
		expect(id("Blueprint: Cheongun")).toBeUndefined();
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

it("lists all 18 one-unit crystal choices on each legacy HAN Alchemy recipe", () => {
	type Ingredient = { itemId: string; amount: number; alternatives?: Ingredient[] };
	const recipes = readJson("recipes/alchemy.json").recipes as Array<{ name: string; ingredients: Ingredient[] }>;
	const han = recipes.filter((recipe) => /^HAN Combined Magic Crystal - /i.test(recipe.name));
	expect(han).toHaveLength(3);
	for (const recipe of han) {
		const [crystal, combined, scale] = recipe.ingredients;
		const part = recipe.name.split(" - ")[1];
		expect(recipe.ingredients).toHaveLength(3);
		expect(combined).toEqual({ itemId: `Combined Magic Crystal - ${part}`, amount: 1 });
		expect(scale).toEqual({ itemId: "Garmoth's Scale", amount: 3 });
		const choices = [crystal, ...crystal.alternatives ?? []];
		expect(choices.map((choice) => choice.amount)).toEqual(Array(18).fill(1));
		expect(choices.map((choice) => itemIds.ids[choice.itemId.toLowerCase()])).toEqual(Array.from({ length: 18 }, (_, i) => 15801 + i));
	}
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
