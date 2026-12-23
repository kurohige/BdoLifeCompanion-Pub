/**
 * Stock merged from a loot log, against the shipped data: one row per item, under the name its
 * recipes read, so Crafting, the Planner and the Inventory all show the same amount.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("$lib/services/persistence", () => ({
	loadInventory: vi.fn(),
	saveInventory: vi.fn().mockResolvedValue(undefined),
}));

import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import type { CapturedRow } from "$lib/models/loot";
import { loadInventory, saveInventory } from "$lib/services/persistence";
import { recipeRepository } from "$lib/services/recipe-repository";
import { heldOf } from "$lib/services/recipe-stock";
import { logCraft, undoLoggedCraft } from "$lib/services/craft-undo";
import { catalogsStore } from "./recipes";
import { getLootExactIndex, loadLootCatalog, lootCatalogStore } from "./loot-catalog";
import { mergeMatchedRowsToInventory } from "./loot-session";
import { addHeldStock, importInventoryFromCSV, initInventory, inventoryStore } from "./inventory";
import { activePlanIdStore, plannerPlansStore, shoppingListStore } from "./planner";

const staticRoot = resolve(__dirname, "../../../static");

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => {
		try {
			const text = readFileSync(staticRoot + url, "utf8");
			return { ok: true, json: async () => JSON.parse(text) };
		} catch {
			return { ok: false, statusText: "Not Found" };
		}
	});
	await loadLootCatalog();
	catalogsStore.set(await recipeRepository.loadAll());
});

/** A loot-log row as the matcher writes it for a clean read of `name`. */
function row(name: string, count: number, change: Partial<CapturedRow> = {}): CapturedRow {
	const entry = [...getLootExactIndex().values()].find((e) => e.name === name);
	if (!entry) throw new Error(`not in the loot catalog: ${name}`);
	return {
		key: entry.id,
		rawName: name,
		normalizedRawName: entry.normalized,
		matchedItemId: entry.id,
		matchedSource: entry.source,
		displayName: entry.name,
		count,
		firstSeenAt: 1,
		lastSeenAt: 1,
		...change,
	};
}

const stock = () => Object.fromEntries(get(inventoryStore));
const craftingCount = (name: string) => heldOf(get(inventoryStore), name);

/** What the Planner's shopping list says is held of `item`, for a plan whose recipe uses it. */
function plannerCount(item: string): number {
	for (const catalog of get(catalogsStore).values()) {
		const recipe = catalog.recipes.find((r) => r.ingredients.some((i) => i.itemId === item));
		if (!recipe) continue;
		plannerPlansStore.set([
			{
				id: "p",
				goalRecipeId: recipe.id,
				goalRecipeName: recipe.name,
				goalCategory: catalog.category,
				goalQuantity: 1,
				completedSteps: [],
			} as never,
		]);
		activePlanIdStore.set("p");
		const line = get(shoppingListStore).find((l) => l.itemId === item);
		if (line) return line.inventoryQuantity;
	}
	throw new Error(`no plan lists ${item}`);
}

beforeEach(() => {
	inventoryStore.set(new Map());
	vi.mocked(saveInventory).mockClear();
});

describe("merging a loot log into the Inventory", () => {
	it("is counted the same in Crafting and in the Planner", () => {
		expect(mergeMatchedRowsToInventory([row("Wolf Blood", 12)]).itemsMerged).toBe(1);
		expect({ planner: plannerCount("Wolf Blood"), crafting: craftingCount("Wolf Blood") }).toEqual({ planner: 12, crafting: 12 });
	});

	it("adds to the row already held, for names with punctuation too", () => {
		inventoryStore.set(new Map([["wolf blood", 3]]));
		addHeldStock("Nymphamaré's Song", 1);
		mergeMatchedRowsToInventory([row("Wolf Blood", 2), row("Nymphamaré's Song", 4), row("Red-spotted Amanita", 5)]);
		mergeMatchedRowsToInventory([row("Wolf Blood", 1)]);
		addHeldStock("Wolf Blood", 10);
		addHeldStock("wolf_blood", 1);
		expect(stock()).toEqual({ "wolf blood": 17, "nymphamaré's song": 5, "red-spotted amanita": 5 });
	});

	it("puts every item of the loot catalog under its own name", () => {
		const rows = get(lootCatalogStore).map((e) => row(e.name, 1));
		mergeMatchedRowsToInventory(rows);
		expect(new Set(get(inventoryStore).keys())).toEqual(new Set(rows.map((r) => r.displayName.toLowerCase())));
		expect([...get(inventoryStore).values()].every((n) => n === 1)).toBe(true);
	});

	it("a row renamed by hand still goes to the item it matched", () => {
		mergeMatchedRowsToInventory([row("Wolf Blood", 2, { displayName: "blood for elixirs", edited: true })]);
		expect(stock()).toEqual({ "wolf blood": 2 });
	});

	it("a craft takes the merged stock, and Undo gives it back to the same row", () => {
		const recipe = get(catalogsStore)
			.get("alchemy")!
			.recipes.find((r) => r.ingredients.some((i) => i.itemId === "Wolf Blood"))!;
		mergeMatchedRowsToInventory(recipe.ingredients.map((i) => row(i.itemId, i.amount)));
		const before = stock();
		const undo = logCraft({ recipe, category: "alchemy", mastery: 0, crafted: 1, yielded: 2, canCraft: 1 });
		expect(stock()).toEqual({ [recipe.name.toLowerCase()]: 2 });
		expect(undoLoggedCraft(undo).status).toBe("undone");
		expect(stock()).toEqual(before);
	});
});

describe("stock an older version saved under loot ids", () => {
	it("moves on load, adds to the row with the name, and is saved once", async () => {
		vi.useFakeTimers();
		try {
			vi.mocked(loadInventory).mockResolvedValue(
				new Map([
					["wolf_blood", 12],
					["wolf blood", 5],
					["golden_herb_102", 2],
					["nymphamares_song", 3],
					["hp_potion_small", 7],
					["trace_of_nature", 2_147_483_000],
					["trace of nature", 1_000],
					["beer", 1],
					// Left alone: two items share the id, a plain word, an item no list knows.
					["fishers_elixir", 4],
					["map", 6],
					["my_own_thing", 8],
				]),
			);
			await initInventory();
			const moved = {
				"wolf blood": 17,
				"102 year old golden herb": 2,
				"nymphamaré's song": 3,
				"hp potion (small)": 7,
				"trace of nature": 2_147_483_647,
				beer: 1,
				fishers_elixir: 4,
				map: 6,
				my_own_thing: 8,
			};
			expect(stock()).toEqual(moved);
			expect(craftingCount("Wolf Blood")).toBe(17);
			expect(plannerCount("Wolf Blood")).toBe(17);
			await vi.advanceTimersByTimeAsync(600);
			expect(saveInventory).toHaveBeenCalledTimes(1);
			expect(Object.fromEntries(vi.mocked(saveInventory).mock.calls[0][0])).toEqual(moved);

			vi.mocked(saveInventory).mockClear();
			vi.mocked(loadInventory).mockResolvedValue(new Map(Object.entries(moved)));
			await initInventory();
			catalogsStore.set(new Map(get(catalogsStore)));
			await vi.advanceTimersByTimeAsync(600);
			expect(stock()).toEqual(moved);
			expect(saveInventory).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("moves and saves nothing after a failed load", async () => {
		vi.useFakeTimers();
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			vi.mocked(loadInventory).mockRejectedValue(new Error("boom"));
			await initInventory();
			inventoryStore.set(new Map([["wolf_blood", 1]]));
			catalogsStore.set(new Map(get(catalogsStore)));
			await vi.advanceTimersByTimeAsync(600);
			expect(stock()).toEqual({ wolf_blood: 1 });
			expect(saveInventory).not.toHaveBeenCalled();
		} finally {
			error.mockRestore();
			vi.useRealTimers();
		}
	});

	it("a CSV file adds an id row to the item's own row, in either order", async () => {
		vi.mocked(open).mockResolvedValue("x.csv" as never);
		vi.mocked(readTextFile).mockResolvedValue("Item,Quantity\nwolf_blood,3\nWolf Blood,4\nTrace of Nature,1\ntrace_of_nature,2\nfishers_elixir,5\n");
		expect((await importInventoryFromCSV(false))?.applied).toBe(true);
		expect(stock()).toEqual({ "wolf blood": 7, "trace of nature": 3, fishers_elixir: 5 });
	});
});
