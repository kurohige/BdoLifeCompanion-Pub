/**
 * One name per game item (owner, 2026-12-16), on the shipped data: 20 items had two names and their
 * stock was split. Each has the game's name now; saved stock, plans, queue batches and favorites
 * keep working, and two recipes for one item are both reachable.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("$lib/services/persistence", () => ({ loadInventory: vi.fn(), saveInventory: vi.fn().mockResolvedValue(undefined) }));

import type { Recipe } from "$lib/models/recipe";
import { loadInventory } from "$lib/services/persistence";
import { searchMatch } from "$lib/services/match-reason";
import { collectInventoryItems, filterInventoryRows, suggestForText } from "$lib/services/inventory-suggest";
import { findRecipeById, sameNameDifferences } from "$lib/services/recipe-index";
import { RENAMED_ITEMS, remapFavorites, remapInventory, remapQueue, renamedRecipeId, renamedRecipeName } from "$lib/services/recipe-renames";
import { recipeRepository } from "$lib/services/recipe-repository";
import { calculateCanCraft } from "$lib/services/recipe-stock";
import { catalogsStore } from "./recipes";
import { addToInventory, initInventory, inventoryStore } from "./inventory";
import { craftingLogStore, loadCraftingLog } from "./crafting-log";
import { activePlanIdStore, craftingStepsStore, loadPlannerData, plannerPlansStore, plannerTreeStore, recipeIndexStore, shoppingListStore } from "./planner";

const staticRoot = resolve(__dirname, "../../../static");
const readJson = (rel: string) => JSON.parse(readFileSync(resolve(staticRoot, "data", rel), "utf8"));
const ids = readJson("items/item-ids.json") as { ids: Record<string, number>; groups: Record<string, { members: string[] }> };

/** [old name, the game's name, game id]. */
const PAIRS: Array<[string, string, number]> = [
	["Addis", "Black Essence: Addis", 4988],
	["Harphia", "Black Essence: Harphia", 4991],
	["Cobelinus", "Black Essence: Cobelinus", 4992],
	["Viper", "Black Essence: Viper", 4993],
	["Hystria", "Black Essence: Hystria", 4994],
	["Carmae", "Black Essence: Carmae", 4995],
	["Belladonna Elephant Hide", "Elephant Hide", 6026],
	["Racoon Blood", "Raccoon Blood", 6210],
	["Cheetah Blood", "Cheetah Dragon Blood", 6216],
	["Kuku Blood", "Kuku Bird Blood", 6217],
	["Oil of Regeneration 2", "Oil of Regeneration", 6601],
	["Reptile Meat", "Lizard Meat", 7908],
	["Exotic Makgeolli", "Makgeolli", 9262],
	["Rb Mushroom Sandwich", "Rainbow Button Mushroom Sandwich", 9316],
	["Rb Mushroom Cheese Melt", "Rainbow Button Mushroom Cheese Melt", 9483],
	["Latent Aura", "Latent Boss Aura", 42435],
	["Fresh Peach Flower Petal", "[Event] Fresh Cherry Blossom Petal", 750075],
	["Vibrant Peach Flower Branch", "[Event] Vibrant Cherry Blossom Branch", 750076],
	["Ginkgo", "Silver Apricot", 820116],
	["Roasted Ginkgo", "Roasted Silver Apricot", 820843],
	["Hunters Salad", "Hunter's Salad", 9459],
	["Khalks Fermented Wine", "Khalk's Fermented Wine", 9469],
];

let recipes: Recipe[] = [];
/** Every name the recipes and the gathering, grinding and hunting lists use, lowercased. */
const names = new Set<string>();

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => JSON.parse(readFileSync(staticRoot + url, "utf8")) }));
	const catalogs = await recipeRepository.loadAll();
	catalogsStore.set(catalogs);
	recipes = [...catalogs.values()].flatMap((c) => c.recipes);
	const add = (n: string) => names.add(n.toLowerCase());
	for (const r of recipes) {
		add(r.name);
		for (const i of r.ingredients) for (const ref of [i, ...(i.alternatives ?? [])]) add(ref.itemId);
		for (const b of r.byproducts ?? []) add(b.itemId);
	}
	for (const f of ["gathering/gathering-items.json", "grinding/grindspots.json", "hunting/huntingspots.json"]) {
		for (const item of Object.values(readJson(f).items as Record<string, { name: string }>)) add(item.name);
	}
});

beforeEach(() => inventoryStore.set(new Map()));

const byId = (id: string) => recipes.find((r) => r.id === id)!;

describe("the data", () => {
	it("uses the game's name only, and it resolves to the game id", () => {
		for (const [old, name, id] of PAIRS) {
			expect(names.has(old.toLowerCase()), old).toBe(false);
			expect(names.has(name.toLowerCase()), name).toBe(true);
			expect(ids.ids[old.toLowerCase()], old).toBeUndefined();
			expect(ids.ids[name.toLowerCase()], name).toBe(id);
			expect(RENAMED_ITEMS.some(([o, n]) => o === old && n === name), old).toBe(true);
		}
		expect(readJson("items/items.json").items["6026"].name).toBe("Elephant Hide");
	});

	it("no two different names share one game id", () => {
		const byGameId = new Map<number, string[]>();
		for (const name of [...names].sort()) {
			const id = ids.ids[name];
			if (id !== undefined) byGameId.set(id, [...(byGameId.get(id) ?? []), name]);
		}
		const shared = Object.fromEntries([...byGameId].filter(([, list]) => list.length > 1));
		expect(shared).toEqual({});
	});

	it("no slot and no group lists an item twice, and alternatives are objects", () => {
		const bad: string[] = [];
		for (const r of recipes) {
			for (const i of r.ingredients) {
				const all = [i, ...(i.alternatives ?? [])].map((a) => (typeof a === "object" && typeof a.itemId === "string" ? a.itemId.toLowerCase() : "?"));
				if (new Set(all).size !== all.length || all.includes("?")) bad.push(`${r.id}: ${all.join(", ")}`);
			}
		}
		for (const [key, g] of Object.entries(ids.groups)) if (new Set(g.members).size !== g.members.length) bad.push(key);
		expect(bad).toEqual([]);
	});

	it("every renamed ingredient that had a picture still has one", () => {
		const missing: string[] = [];
		for (const catalog of get(catalogsStore).values()) {
			if (catalog.category === "processing") continue;
			const used = new Set(catalog.recipes.flatMap((r) => r.ingredients.flatMap((i) => [i, ...(i.alternatives ?? [])].map((a) => a.itemId))));
			for (const [, name] of PAIRS) {
				if (!used.has(name)) continue;
				const image = catalog.itemFor(name).image;
				if (!image || !existsSync(resolve(staticRoot, image))) missing.push(`${catalog.category}: ${name} (${image})`);
			}
		}
		expect(missing).toEqual([]);
	});
});

describe("saved data", () => {
	it("stock of both names is added under the game's name", () => {
		for (const [old, name] of PAIRS) {
			const held = new Map([[old.toLowerCase(), 7], [name.toLowerCase(), 5], ["beer", 1]]);
			expect([...remapInventory(held, (n) => n).inventory].sort(), old).toEqual([["beer", 1], [name.toLowerCase(), 12] as const].sort());
		}
	});

	it("stock saved under the spelling before the hyphen fix lands on the game's name too", () => {
		const held = new Map([["full bodied exotic wine", 2], ["full-bodied exotic wine", 3], ["full-bodied makgeolli", 4]]);
		expect([...remapInventory(held, (n) => n).inventory]).toEqual([["full-bodied makgeolli", 9]]);
		expect(RENAMED_ITEMS.some(([o, n]) => o === "Full Bodied Exotic Wine" && n === "Full-bodied Makgeolli")).toBe(true);
	});

	it("stock saved under a recipe id or a loot list id lands on the same row on load", async () => {
		vi.mocked(loadInventory).mockResolvedValue(
			new Map([
				["exotic_makgeolli", 2], ["makgeolli", 3],
				["oil_of_regeneration_2_2", 1], ["oil_of_regeneration_2", 1], ["oil of regeneration", 1],
				["belladonna_elephant_hide", 4], ["elephant_hide", 5],
				["roasted_ginkgo", 1], ["viper", 6], ["hunters_salad", 8],
			]),
		);
		await initInventory();
		addToInventory("Racoon Blood", 2);
		addToInventory("raccoon_blood", 1);
		expect(Object.fromEntries(get(inventoryStore))).toEqual({
			makgeolli: 5,
			"oil of regeneration": 3,
			"elephant hide": 9,
			"roasted silver apricot": 1,
			"black essence: viper": 6,
			"hunter's salad": 8,
			"raccoon blood": 3,
		});
	});

	const RENAMED_OUTPUTS: Array<[id: string, savedName: string]> = [
		["oil_of_regeneration_2_2", "Oil of Regeneration 2"],
		["exotic_makgeolli", "Exotic Makgeolli"],
		["makgeolli", "Makgeolli"],
		["rb_mushroom_sandwich", "Rb Mushroom Sandwich"],
		["rb_mushroom_cheese_melt", "Rb Mushroom Cheese Melt"],
		["roasted_ginkgo", "Roasted Ginkgo"],
		["roasted_silver_apricot", "Roasted Silver Apricot"],
		["hunters_salad", "Hunters Salad"],
		["khalks_fermented_wine", "Khalks Fermented Wine"],
	];

	it("a saved plan opens its own recipe, with its quantity and ticks", async () => {
		const saved = RENAMED_OUTPUTS.map(([id, name]) => ({
			id: `plan-${id}`, goalRecipeId: id, goalRecipeName: name, goalCategory: "cooking", goalQuantity: 3, completedSteps: [id],
		}));
		invoke.mockResolvedValue({ plans: saved, activePlanId: null });
		await loadPlannerData();
		expect(get(plannerPlansStore)).toHaveLength(saved.length);
		for (const [id, name] of RENAMED_OUTPUTS) {
			activePlanIdStore.set(`plan-${id}`);
			const tree = get(plannerTreeStore)!;
			const kept = renamedRecipeId(id);
			expect(tree.id, id).toBe(kept);
			expect(tree.quantityNeeded, id).toBe(3);
			expect(tree.children.map((c) => c.quantityPerCraft), id).toEqual(byId(kept).ingredients.map((i) => i.amount));
			expect(get(plannerPlansStore).find((p) => p.id === `plan-${id}`)!.goalRecipeName, id).toBe(renamedRecipeName(name));
			expect(tree.name, id).toBe(renamedRecipeName(name));
			expect(get(craftingStepsStore).find((s) => s.recipeId === kept)!.completed, id).toBe(true);
		}
	});

	it("a Kamasylvia Meal plan keeps the steps it had", async () => {
		const plan = { id: "k", goalRecipeId: "kamasylvia_meal", goalRecipeName: "Kamasylvia Meal", goalCategory: "cooking", goalQuantity: 1, completedSteps: ["rb_mushroom_sandwich"] };
		invoke.mockResolvedValue({ plans: [plan], activePlanId: "k" });
		await loadPlannerData();
		const steps = get(craftingStepsStore);
		for (const id of ["rainbow_button_mushroom_sandwich", "rb_mushroom_cheese_melt", "exotic_makgeolli"]) expect(steps.some((s) => s.recipeId === id), id).toBe(true);
		expect(steps.find((s) => s.recipeId === "rainbow_button_mushroom_sandwich")!.completed).toBe(true);
	});

	it("queue batches and favorites keep their recipe; two ways stay two batches", () => {
		const queue = RENAMED_OUTPUTS.filter(([id]) => renamedRecipeId(id) === id).map(([recipeId, recipeName], i) => ({ recipeId, recipeName, quantity: i + 1 }));
		const out = remapQueue(queue);
		expect(out).toEqual(queue.map((b) => ({ ...b, recipeName: renamedRecipeName(b.recipeName) })));
		for (const b of out) expect(byId(b.recipeId).name).toBe(b.recipeName);
		const favorites = queue.map((b) => b.recipeId);
		expect(remapFavorites(favorites)).toEqual(favorites);
	});

	it.each([
		["rb_mushroom_sandwich", "Rb Mushroom Sandwich", "rainbow_button_mushroom_sandwich", "Rainbow Button Mushroom Sandwich"],
		["roasted_ginkgo", "Roasted Ginkgo", "roasted_silver_apricot", "Roasted Silver Apricot"],
	])("the removed row %s loads into the kept recipe", async (oldId, oldName, id, name) => {
		expect(recipes.some((r) => r.id === oldId)).toBe(false);
		expect(recipes.filter((r) => r.name === name).map((r) => r.id)).toEqual([id]);
		// Held under both ids: one favorite, one batch with the sum, one tick.
		expect(remapFavorites([oldId, "beer", id])).toEqual([id, "beer"]);
		expect(remapQueue([{ recipeId: oldId, recipeName: oldName, quantity: 2 }, { recipeId: id, recipeName: name, quantity: 3 }])).toEqual([
			{ recipeId: id, recipeName: name, quantity: 5 },
		]);
		const plan = { id: "r", goalRecipeId: oldId, goalRecipeName: oldName, goalCategory: "cooking", goalQuantity: 4, completedSteps: [oldId, id] };
		invoke.mockResolvedValue({ plans: [plan], activePlanId: "r" });
		await loadPlannerData();
		expect(get(plannerPlansStore)).toEqual([{ ...plan, goalRecipeId: id, goalRecipeName: name, completedSteps: [id] }]);
		expect(get(plannerTreeStore)!.id).toBe(id);
		// A log entry points at the kept recipe and keeps the name and numbers it was saved with.
		const entry = { id: "l", timestamp: "2026-12-01T00:00:00Z", recipeId: oldId, recipeName: oldName, category: "cooking", mastery: 0, crafted: 3, yielded: 7, canCraft: 3 };
		invoke.mockResolvedValue([entry]);
		await loadCraftingLog();
		expect(get(craftingLogStore)).toEqual([{ ...entry, recipeId: id }]);
	});
});

describe("two recipes for one item", () => {
	const WAYS: Array<[first: string, second: string]> = [
		["oil_of_regeneration", "oil_of_regeneration_2_2"],
		["exotic_makgeolli", "makgeolli"],
		["rb_mushroom_cheese_melt", "rainbow_button_mushroom_cheese_melt"],
	];

	it("an ingredient resolves to the first, each is found by its own id, and they share stock", () => {
		const index = get(recipeIndexStore);
		for (const [first, second] of WAYS) {
			expect(byId(second).name).toBe(byId(first).name);
			expect(index.get(byId(first).name.toLowerCase())!.recipe.id).toBe(first);
			for (const id of [first, second]) expect(findRecipeById(id, index, get(catalogsStore))!.recipe.id).toBe(id);
		}
		expect(findRecipeById("spirit_stone_guardian", index, get(catalogsStore))).toBeUndefined();
	});

	it("the Planner asks for the ingredients of the one that was picked", () => {
		const lists = ["exotic_makgeolli", "makgeolli"].map((id) => {
			plannerPlansStore.set([{ id: "p", goalRecipeId: id, goalRecipeName: "Makgeolli", goalCategory: "cooking", goalQuantity: 1, completedSteps: [] } as never]);
			activePlanIdStore.set("p");
			return get(shoppingListStore).map((l) => l.itemId);
		});
		expect(lists[0]).toContain("Dough");
		expect(lists[1]).not.toContain("Dough");
	});

	it("the list says what tells them apart, and no two rows are the same recipe", () => {
		const diff = sameNameDifferences(recipes.filter((r) => r.category === "cooking" || (r.category === "alchemy" && !r.name.startsWith("Magic Crystal of Infinity - "))));
		expect(Object.fromEntries(diff)).toEqual({
			oil_of_regeneration: "Red Tree Lump",
			oil_of_regeneration_2_2: "Everlasting Herb",
			exotic_makgeolli: "Dough",
			makgeolli: "Corn Dough",
			rb_mushroom_cheese_melt: "Meat",
			rainbow_button_mushroom_cheese_melt: "Pork",
		});
		const beer = { id: "a", name: "Beer", ingredients: byId("makgeolli").ingredients };
		expect(sameNameDifferences([beer, { ...beer, id: "b" }]).size).toBe(0);
	});

	const infinity = () => recipes.filter((r) => r.category === "alchemy" && r.name.startsWith("Magic Crystal of Infinity - "));

	it("keeps every Infinity default and distinguishes complete variants by id and ingredient", () => {
		const rows = infinity();
		const index = get(recipeIndexStore);
		const labels = sameNameDifferences(rows);
		expect(rows).toHaveLength(68); // 67 cached rows plus Siege
		expect(new Set(rows.map((r) => r.name)).size).toBe(43);
		for (const r of rows) {
			expect(findRecipeById(r.id, index, get(catalogsStore))?.recipe).toBe(r);
			expect(index.get(r.name.toLowerCase())?.recipe.id).toBe(r.id.split("_variant_")[0]);
			expect(r.ingredients.every((i) => !i.alternatives?.length)).toBe(true);
			const ways = rows.filter((other) => other.name === r.name);
			if (ways.length < 2) continue;
			expect(labels.has(r.id), r.id).toBe(true);
			expect(new Set(ways.map((way) => labels.get(way.id))).size).toBe(ways.length);
		}
	});

	it("requires the correct blood and shard quantity together for Carnage", () => {
		const ways = infinity().filter((r) => r.name.endsWith(" - Carnage"));
		const stock = new Map(byId("magic_crystal_of_infinity_carnage").ingredients.map((i) => [i.itemId.toLowerCase(), i.amount]));
		const craftable = () => ways.filter((r) => calculateCanCraft(r, stock)).map((r) => r.id);
		expect(craftable()).toEqual(["magic_crystal_of_infinity_carnage"]);
		stock.delete("wolf blood");
		stock.set("bear blood", 3);
		expect(craftable()).toEqual([]);
		stock.set("lizard blood", 3);
		stock.set("melted zinc shard", 5);
		expect(craftable()).toEqual([]);
		stock.set("melted zinc shard", 6);
		expect(craftable()).toEqual(["magic_crystal_of_infinity_carnage_variant_514"]);
	});

	it("resolves the selected Durability plan with two Precision crystals and no Power", () => {
		const id = "magic_crystal_of_infinity_durability_variant_520";
		plannerPlansStore.set([{ id: "p", goalRecipeId: id, goalRecipeName: byId(id).name, goalCategory: "alchemy", goalQuantity: 3, completedSteps: [] } as never]);
		activePlanIdStore.set("p");
		const inputs = get(plannerTreeStore)!.children;
		expect(inputs.find((i) => i.name === "Magic Crystal of Crimson Flame - Precision")?.quantityNeeded).toBe(6);
		expect(inputs.some((i) => i.name === "Magic Crystal of Crimson Flame - Power")).toBe(false);
	});
});

describe("search", () => {
	const finds = (id: string, text: string) => searchMatch(byId(id), text.toLowerCase(), (n) => n);

	it("finds a recipe by the game's spelling and by the old name", () => {
		for (const text of ["Hunter's Salad", "Hunters Salad"]) expect(finds("hunters_salad", text), text).toEqual({ via: null });
		for (const text of ["Khalk's Fermented Wine", "Khalks Fermented"]) expect(finds("khalks_fermented_wine", text), text).toEqual({ via: null });
		for (const text of ["Silver Apricot", "ginkgo"]) expect(finds("roasted_silver_apricot", text), text).toEqual({ via: null });
		expect(finds("desert_dumpling", "reptile")).toEqual({ via: "Lizard Meat" });
		expect(finds("elixir_of_life", "racoon")).toEqual({ via: "Raccoon Blood" });
		expect(finds("desert_dumpling", "ginkgo")).toBeNull();
		expect(finds("sweet_honey_wine", "full-bodied exotic")).toEqual({ via: "Full-bodied Makgeolli" });
	});

	it("Inventory suggests and filters by the old name too", () => {
		const items = collectInventoryItems(get(catalogsStore).values());
		expect(suggestForText(items, "Reptile Meat").map((s) => s.name)).toEqual(["Lizard Meat"]);
		expect(suggestForText(items, "latent").filter((s) => s.name === "Latent Boss Aura")).toHaveLength(1);
		for (const [old, name] of [["Full-Bodied Exotic Wine", "Full-bodied Makgeolli"], ["Arenda's Special Base", "Arenda's Special Synthesis Base"]]) {
			expect(suggestForText(items, old).map((s) => s.name), old).toEqual([name]);
		}
		const rows = [{ itemId: "lizard meat" }, { itemId: "beer" }];
		expect(filterInventoryRows(rows, "reptile", (id) => id)).toEqual([rows[0]]);
	});
});
