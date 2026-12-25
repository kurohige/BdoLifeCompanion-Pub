/**
 * Svelte stops drawing the whole screen ("each_key_duplicate") when a keyed list
 * repeats a key. This takes the key each list really uses, from the markup, and
 * runs it over the shipped data. Lists keyed by the index cannot repeat and need
 * no entry here, but may have one.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "svelte/compiler";
import { buildItemIndex, replacementRowsFor, type ItemUsage } from "./item-usage";
import { buildUnifiedCatalog } from "./ocr-matcher";
import { validAlternatives } from "./recipe-stock";
import { computeShipProgress } from "./ship-materials";
import type { ShipUpgradesData } from "$lib/models/bartering";
import type { Recipe } from "$lib/models/recipe";

const lib = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataFile = (url: string) => path.join(lib, "../../static", url);
// Game data: absent from the public repository, so the checks skip there.
const present = fs.existsSync(dataFile("/data/recipes/processing.json"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = (url: string): any => JSON.parse(fs.readFileSync(dataFile(url), "utf8"));

/** The key function of `{#each <list> as <item>, <index> (<key>)}` or of a search box, one per place the list is drawn. */
function keysOf(component: string, list: string): Array<(item: unknown, index: number) => unknown> {
	const source = fs.readFileSync(path.join(lib, "components", component), "utf8");
	const at = (n: { start: number; end: number }) => source.slice(n.start, n.end);
	const found: Array<(item: unknown, index: number) => unknown> = [];
	const walk = (node: unknown): void => {
		if (Array.isArray(node)) return node.forEach(walk);
		if (!node || typeof node !== "object") return;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const n = node as any;
		if (n.type === "EachBlock" && at(n.expression) === list) {
			const body = n.key ? at(n.key) : (n.index ?? "__i");
			found.push(new Function(at(n.context), n.index ?? "__i", `return (${body});`) as (item: unknown, index: number) => unknown);
		}
		// The shared search box draws its `rows` and takes the key as `keyOf`.
		if (n.type === "Component" && n.name === "SearchCombo") {
			const value = (name: string) => at(n.attributes.find((a: { name?: string }) => a.name === name).value.expression);
			if (value("rows") === list) found.push(new Function(`return (${value("keyOf")});`)() as (item: unknown) => unknown);
		}
		Object.values(n).forEach(walk);
	};
	walk(parse(source, { modern: true }).fragment);
	return found;
}

/** Fails with the repeated keys when any of `lists` repeats one in the markup's own key. */
function expectUnique(component: string, list: string, lists: Iterable<readonly unknown[]>) {
	const keys = keysOf(component, list);
	expect(keys.length, `${component} no longer draws {#each ${list}}: update this test`).toBeGreaterThan(0);
	const repeated = new Set<string>();
	let checked = 0;
	for (const items of lists) {
		for (const key of keys) {
			const seen = new Set<unknown>();
			items.forEach((item, i) => {
				const k = key(item, i);
				if (seen.has(k)) repeated.add(String(k));
				seen.add(k);
				checked++;
			});
		}
	}
	expect(checked).toBeGreaterThan(0);
	expect([...repeated]).toEqual([]);
}

describe.skipIf(!present)("no keyed list repeats a key in the shipped data", () => {
	const categories = ["cooking", "alchemy", "draughts", "furniture", "processing"];
	const files = present ? categories.map((c) => read(`/data/recipes/${c}.json`) as { recipes: Recipe[] }) : [];
	const recipes = files.flatMap((f) => f.recipes);

	it("recipes: the lists, their ingredients, alternatives and byproducts", () => {
		expectUnique("CraftingScreen.svelte", "matches", files.map((f) => f.recipes));
		expectUnique("CraftingScreen.svelte", "usedInRecipes", [recipes.map((recipe) => ({ recipe }))]);
		expectUnique("CraftingPlanner.svelte", "filteredGoalRecipes", [recipes.map((recipe) => ({ recipe }))]);
		expectUnique("CraftingScreen.svelte", "recipe.ingredients", recipes.map((r) => r.ingredients));
		expectUnique("CraftingScreen.svelte", "way.ingredients", recipes.map((r) => r.ingredients));
		expectUnique("CraftingScreen.svelte", "altLine.tokens", recipes.flatMap((r) => r.ingredients.map(validAlternatives)));
		expectUnique("CraftingScreen.svelte", "recipe.byproducts ?? []", recipes.map((r) => r.byproducts ?? []));
	});

	it("the item panel, for every item", () => {
		const ids = read("/data/items/item-ids.json");
		const index = buildItemIndex({
			catalogs: files.map((f, i) => ({ category: categories[i], recipes: f.recipes })),
			groups: ids.groups,
			ids: ids.ids,
			kinds: ids.kinds,
			grinding: read("/data/grinding/grindspots.json"),
			hunting: read("/data/hunting/huntingspots.json"),
			gathering: read("/data/gathering/gathering-items.json").items,
		});
		const all = (pick: (u: ItemUsage) => readonly unknown[]) => [...index.usage.values()].map(pick);
		expectUnique("ItemPanel.svelte", "processedRows", all((u) => u.processedBy));
		expectUnique("ItemPanel.svelte", "usedInRows", all((u) => u.usedIn));
		const replacements = [...index.usage.values()].map((u) => replacementRowsFor(u.replaceableBy));
		expectUnique("ItemPanel.svelte", "replacementRows", replacements);
		expectUnique("ItemPanel.svelte", "rep.ratios", replacements.flatMap((rows) => rows.map((row) => row.ratios)));
		expectUnique("ItemPanel.svelte", "replacementGroups", all((u) => u.memberOf.map((key) => ({ key }))));
		expectUnique("ItemPanel.svelte", "usage.dropsAt", all((u) => u.dropsAt));
		expectUnique("ItemPanel.svelte", "group.members", [...index.groups.values()].map((g) => g.members));
	});

	it("grinding and hunting spots, and the loot of each", () => {
		for (const [component, url, spots, loot] of [
			["GrindingTracker.svelte", "/data/grinding/grindspots.json", "$filteredSpotsStore", "$selectedSpotItems"],
			["HuntingTracker.svelte", "/data/hunting/huntingspots.json", "$huntingFilteredSpotsStore", "$huntingSelectedSpotItems"],
		]) {
			const data = read(url) as { spots: { loot: string[] }[]; items: Record<string, unknown> };
			expectUnique(component, spots, [data.spots]);
			expectUnique(component, loot, data.spots.map((s) => s.loot.map((id) => data.items[id]).filter(Boolean)));
		}
	});

	it("barter items, ship materials, treasures and weekly tasks", () => {
		const barter = read("/data/bartering/barter-items.json").items;
		expectUnique("BarterInventory.svelte", "items", [barter]);
		expectUnique("RouteTradePopover.svelte", "suggestions", [barter]);
		const { paths } = read("/data/bartering/ship-upgrades.json") as ShipUpgradesData;
		expectUnique("ShipProgress.svelte", "progress.stages", paths.map((p) =>
			computeShipProgress(p, { variant: p.variant, materials: {}, completedStages: {} }).stages
		));
		expectUnique("ShipProgress.svelte", "stage.materials", paths.flatMap((p) => p.stages.map((s) => s.materials)));
		const crafted = Object.values(read("/data/bartering/ship-material-recipes.json").recipes) as { ingredients: unknown[] }[];
		expectUnique("ShipMaterialTotals.svelte", "total.ingredients", crafted.map((r) => r.ingredients));
		const treasures = read("/data/treasures/treasures.json").treasures as { pieces: unknown[] }[];
		expectUnique("TreasureTracker.svelte", "$treasureDataStore.treasures", [treasures]);
		expectUnique("TreasureTracker.svelte", "treasure.pieces", treasures.map((t) => t.pieces));
		const tasks = read("/data/weekly-tasks/weekly-tasks.json").tasks as { stages: unknown[] }[];
		expectUnique("WeeklyTasksView.svelte", "$weeklyTasksDataStore.tasks", [tasks]);
		expectUnique("WeeklyTasksView.svelte", "task.stages", tasks.map((t) => t.stages));
	});

	it("the loot searches, over the whole item list they search", async () => {
		const catalog = await buildUnifiedCatalog(async (url) => read(url));
		expectUnique("loot/LootTrack.svelte", "linkResults", [catalog]);
		expectUnique("loot/LootTrack.svelte", "addResults", [catalog]);
	});
});

describe("lists of scanner reads", () => {
	// Two equal popups on the screen at once are two reads with one time, name and quantity.
	const read = () => ({ ts: 1, rawName: "Rough Stone", qty: 1 });

	it("the scan log and the setup preview take equal reads", () => {
		expectUnique("loot/LootTrack.svelte", "recentScanLog", [[read(), read()]]);
		expectUnique("loot/LootTrack.svelte", "g.entries", [[read(), read()]]);
		expectUnique("loot/LootSetup.svelte", "testRows.slice(0, 6)", [[read(), read()]]);
	});
});
