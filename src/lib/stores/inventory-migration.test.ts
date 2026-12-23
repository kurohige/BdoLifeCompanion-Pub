import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
const loadInventory = vi.fn();
vi.mock("$lib/services/persistence", () => ({
	loadInventory: (...a: unknown[]) => loadInventory(...a),
	saveInventory: vi.fn().mockResolvedValue(undefined),
}));

import { RecipeCatalog } from "$lib/models/recipe-catalog";
import { catalogsStore } from "./recipes";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { saveInventory } from "$lib/services/persistence";
import { remapInventory } from "$lib/services/recipe-renames";
import { clampSavedInt } from "$lib/utils/quantity";
import { inventoryStore, initInventory, addHeldStock, addToInventory, importInventoryFromCSV, setInventoryQuantity } from "./inventory";

const catalogs = () =>
	new Map([
		[
			"cooking",
			new RecipeCatalog(
				"cooking",
				[{ id: "aloe_cookie", name: "Aloe Cookie", category: "cooking", ingredients: [] }] as never,
				new Map(),
			),
		],
	]);

describe("inventory load migration", () => {
	it("waits for the catalogues, then moves id keys once", async () => {
		loadInventory.mockResolvedValue(new Map([["aloe_cookie", 4], ["black_stone", 9]]));
		await initInventory();
		// catalogues not loaded yet: nothing moves
		expect(get(inventoryStore).get("aloe_cookie")).toBe(4);

		catalogsStore.set(catalogs());
		expect(get(inventoryStore).get("aloe cookie")).toBe(4);
		expect(get(inventoryStore).has("aloe_cookie")).toBe(false);
		expect(get(inventoryStore).get("black_stone")).toBe(9);

		// a crafted yield lands on the name key and a re-trigger is a no-op
		addToInventory("Aloe Cookie", 2);
		catalogsStore.set(catalogs());
		expect(get(inventoryStore).get("aloe cookie")).toBe(6);
	});
});

describe("inventory rename migration", () => {
	it("adds old-name stock to the kept name, once, capped", async () => {
		loadInventory.mockResolvedValue(
			new Map([
				["khalk's elixir", 3],
				["khalk’s elixir", 2],
				["perfume of khalk", 4],
				["elixir_of_deep_sea", 5],
				["spirit perfume elixir", 2_000_000_000],
				["perfume of spirits", 2_000_000_000],
				["black stone", 1],
			]),
		);
		await initInventory();
		const inv = get(inventoryStore);
		expect(inv.get("perfume of khalk")).toBe(9);
		expect(inv.get("perfume of deep sea")).toBe(5);
		expect(inv.get("perfume of spirits")).toBe(2_147_483_647);
		expect(inv.get("black stone")).toBe(1);
		for (const k of ["khalk's elixir", "khalk’s elixir", "elixir_of_deep_sea", "spirit perfume elixir"]) {
			expect(inv.has(k), k).toBe(false);
		}
		// idempotent: same map instance, no save
		const again = remapInventory(inv, clampSavedInt);
		expect(again.moved).toBe(0);
		expect(again.inventory).toBe(inv);
	});

	it("does nothing and does not save when the inventory failed to load", async () => {
		vi.mocked(saveInventory).mockClear();
		loadInventory.mockRejectedValue(new Error("boom"));
		await initInventory();
		expect(get(inventoryStore).size).toBe(0);
		expect(saveInventory).not.toHaveBeenCalled();
	});

	it("sums an old-name row from a CSV import onto the new name", async () => {
		vi.mocked(open).mockResolvedValue("x.csv" as never);
		vi.mocked(readTextFile).mockResolvedValue('Item,Quantity\n"Khalk\'s Elixir",3\nPerfume of Khalk,4\nImperfect Alchemy Stone,2\n');
		expect(await importInventoryFromCSV(false)).toEqual({ applied: true, unreadableRows: [], caseClashRows: [] });
		const inv = get(inventoryStore);
		expect(inv.get("perfume of khalk")).toBe(7);
		expect(inv.get("imperfect alchemy stone of destruction")).toBe(2);
		expect(inv.has("khalk's elixir")).toBe(false);
	});

	it("reports original CSV lines skipped or sharing capitalization", async () => {
		vi.mocked(open).mockResolvedValue("x.csv");
		vi.mocked(readTextFile).mockResolvedValue(
			'\nItem,Quantity\nBeer,2\n\nBad,3x\nbeer,5\n"broken,3\nSalt,"4\n"Item, ""Special""","6"\n',
		);
		expect(await importInventoryFromCSV()).toEqual({
			applied: true,
			unreadableRows: [5, 7, 8],
			caseClashRows: [3, 6],
		});
		expect([...get(inventoryStore)]).toEqual([["beer", 7], ['item, "special"', 6]]);
	});

	it.each([
		["Item,Quantity\nBeer,broken", 2],
		['"Item,Quantity', 1],
		['Item,Quantity"', 1],
	] as const)("keeps existing stock when replacement is unreadable: %s", async (csv, line) => {
		vi.mocked(open).mockResolvedValue("x.csv");
		vi.mocked(readTextFile).mockResolvedValue(csv);
		inventoryStore.set(new Map([["beer", 7]]));
		expect(await importInventoryFromCSV()).toEqual({ applied: false, unreadableRows: [line], caseClashRows: [] });
		expect([...get(inventoryStore)]).toEqual([["beer", 7]]);
	});
});

describe("corrected ingredient spellings", () => {
	it("adds both rows on load and saves the result", async () => {
		vi.useFakeTimers();
		try {
			vi.mocked(saveInventory).mockClear();
			loadInventory.mockResolvedValue(new Map([["hp potion small", 1000], ["hp potion (small)", 50], ["red_spotted_amanita", 4]]));
			await initInventory();
			const moved = [["hp potion (small)", 1050], ["red-spotted amanita", 4]];
			expect([...get(inventoryStore)].sort()).toEqual(moved);
			await vi.advanceTimersByTimeAsync(600);
			expect(saveInventory).toHaveBeenCalledTimes(1);
			expect([...vi.mocked(saveInventory).mock.calls[0][0]].sort()).toEqual(moved);

			// The next start reads the saved file: nothing moves, nothing is saved.
			vi.mocked(saveInventory).mockClear();
			loadInventory.mockResolvedValue(new Map(moved as Array<[string, number]>));
			await initInventory();
			await vi.advanceTimersByTimeAsync(600);
			expect([...get(inventoryStore)].sort()).toEqual(moved);
			expect(saveInventory).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("a loot log merge of the punctuation-free id lands on the item's name", () => {
		inventoryStore.set(new Map([["hp potion (small)", 5]]));
		addToInventory("hp_potion_small", 10);
		expect([...get(inventoryStore)]).toEqual([["hp potion (small)", 15]]);
	});
});

describe("addHeldStock (the Inventory add box)", () => {
	it("adds to the stock held; the row itself still sets an exact amount", () => {
		inventoryStore.set(new Map([["beer", 500]]));
		expect(addHeldStock("Beer", 10)).toBe(true);
		expect([...get(inventoryStore)]).toEqual([["beer", 510]]);
		setInventoryQuantity("beer", 10);
		expect(get(inventoryStore).get("beer")).toBe(10);
	});
	it("adds under the key the item is held under, so no second row appears", () => {
		inventoryStore.set(new Map([["trace_of_nature", 5]]));
		addHeldStock(" Trace of Nature ", 2);
		expect([...get(inventoryStore)]).toEqual([["trace_of_nature", 7]]);
		addHeldStock("Hp Potion Small", 3);
		expect(get(inventoryStore).get("hp potion (small)")).toBe(3);
	});
	it("keeps the saved limit", () => {
		inventoryStore.set(new Map([["beer", 2_147_483_000]]));
		addHeldStock("beer", 5_000);
		expect(get(inventoryStore).get("beer")).toBe(2_147_483_647);
	});
	it("changes nothing for blank text or less than one", () => {
		inventoryStore.set(new Map([["beer", 1]]));
		for (const [n, q] of [["  ", 5], ["beer", 0], ["beer", -3], ["beer", 0.5], ["new", 0.5], ["beer", NaN]] as const) {
			expect(addHeldStock(n, q)).toBe(false);
		}
		expect([...get(inventoryStore)]).toEqual([["beer", 1]]);
	});
});
