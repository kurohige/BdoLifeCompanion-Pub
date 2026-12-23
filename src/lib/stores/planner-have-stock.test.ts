/**
 * The Planner's Have boxes on the shipped recipe data: the amount typed is the amount stored and
 * shown, under the item's one key. The tree used to write it under the recipe's id ("balenos_meal"),
 * so a second row appeared and the next start added the two together.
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
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("$lib/services/persistence", () => ({ loadInventory: vi.fn(), saveInventory: vi.fn().mockResolvedValue(undefined) }));

import type { PlannerNode } from "$lib/models/planner";
import { loadInventory } from "$lib/services/persistence";
import { getHeldQuantity } from "$lib/services/inventory-keys";
import { recipeRepository } from "$lib/services/recipe-repository";
import { sanitizeQuantityText } from "$lib/utils/quantity-format";
import { catalogsStore } from "./recipes";
import { consumeFromInventory, getInventoryQuantity, initInventory, inventoryStore, setInventoryQuantity } from "./inventory";
import { activePlanIdStore, craftingStepsStore, plannerPlansStore, plannerTreeStore, shoppingListStore } from "./planner";

const staticRoot = resolve(__dirname, "../../../static");
const rows = () => [...get(inventoryStore)].sort();
const tree = () => get(plannerTreeStore)!;

function plan(goalRecipeId: string, goalRecipeName: string, goalQuantity = 10) {
	plannerPlansStore.set([
		{ id: "p", goalRecipeId, goalRecipeName, goalCategory: "cooking", goalQuantity, completedSteps: [], createdAt: "", updatedAt: "" },
	]);
	activePlanIdStore.set("p");
}
/** What a Have box does with typed text (CraftingPlanner's committedHave). */
const type = (node: { stockName: string }, text: string) =>
	setInventoryQuantity(node.stockName, parseInt(sanitizeQuantityText(text) || "0", 10));
async function restart() {
	vi.mocked(loadInventory).mockResolvedValue(new Map(get(inventoryStore)));
	await initInventory();
}
function nodes(node: PlannerNode): PlannerNode[] {
	return [node, ...node.children.flatMap(nodes)];
}

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => {
		const file = resolve(staticRoot, `.${url}`);
		return existsSync(file)
			? { ok: true, json: async () => JSON.parse(readFileSync(file, "utf8")) }
			: { ok: false, statusText: "missing" };
	});
	catalogsStore.set(await recipeRepository.loadAll());
});
beforeEach(() => inventoryStore.set(new Map()));

it("counts the shipped Beer recipe by whole grain batches without writing substitute totals into Have", () => {
	plan("beer", "Beer", 2);
	inventoryStore.set(new Map([["wheat", 7], ["barley", 3], ["purified water", 6]]));
	const line = (name: string) => get(shoppingListStore).find((row) => row.stockName === name)!;
	expect(line("Starch")).toMatchObject({ inventoryQuantity: 0, deficit: 5, substitutes: [{ name: "Wheat", quantity: 5 }] });
	expect(line("Mineral Water")).toMatchObject({ deficit: 0, substitutes: [{ name: "Purified Water", quantity: 6 }] });
	type(line("Starch"), "5");
	expect(line("Starch")).toMatchObject({ inventoryQuantity: 5, deficit: 0 });
	expect(get(inventoryStore).get("wheat")).toBe(7);
	expect(get(inventoryStore).get("barley")).toBe(3);
});

describe("a Have box in the plan tree", () => {
	beforeEach(() => plan("balenos_meal", "Balenos Meal"));

	it("replaces the amount held, in one row, and a restart keeps it", async () => {
		inventoryStore.set(new Map([["balenos meal", 77]]));
		type(tree(), "5");
		expect(rows()).toEqual([["balenos meal", 5]]);
		expect(tree().inventoryQuantity).toBe(5);
		await restart();
		expect(rows()).toEqual([["balenos meal", 5]]);
	});

	it("leaves one row with the typed amount when the stock already sits under both keys", async () => {
		inventoryStore.set(new Map([["balenos meal", 77], ["balenos_meal", 5], ["beer", 3]]));
		type(tree(), "5");
		expect(rows()).toEqual([["balenos meal", 5], ["beer", 3]]);
		await restart();
		expect(rows()).toEqual([["balenos meal", 5], ["beer", 3]]);
	});

	it("0 and an emptied box remove both rows; 2.5 is 2", () => {
		for (const text of ["0", ""]) {
			inventoryStore.set(new Map([["balenos meal", 77], ["balenos_meal", 5]]));
			type(tree(), text);
			expect(rows()).toEqual([]);
			expect(tree().inventoryQuantity).toBe(0);
		}
		type(tree(), "2.5");
		expect(rows()).toEqual([["balenos meal", 2]]);
	});

	it("works for a recipe whose id is its name (Beer)", async () => {
		inventoryStore.set(new Map([["beer", 77]]));
		const beer = nodes(tree()).find((n) => n.name === "Beer")!;
		expect(beer.id).toBe(beer.name.toLowerCase());
		type(beer, "5");
		expect(rows()).toEqual([["beer", 5]]);
		await restart();
		expect(rows()).toEqual([["beer", 5]]);
	});
});

describe("every Have box shows what it stores", () => {
	it("keeps a [Party] elixir apart from the plain one its id also names", () => {
		plan("elixir_of_strong_life", "[Party] Elixir of Strong Life");
		type(tree(), "5");
		expect(rows()).toEqual([["[party] elixir of strong life", 5]]);
		expect(tree().inventoryQuantity).toBe(5);
	});

	it("shows and counts the stock of an item that is its own material", () => {
		plan("jin_dawn_crystal_evasion", "Jin Dawn Crystal - Evasion", 1);
		const circular = () => nodes(tree()).find((n) => n.name.endsWith("(circular)"))!;
		type(circular(), "5");
		expect(rows()).toEqual([["jin dawn crystal - evasion", 5]]);
		expect(circular().inventoryQuantity).toBe(5);
		expect(circular().deficit).toBe(0);
	});

	it("shows the stock of a crafted ingredient in the steps view", () => {
		plan("balenos_meal", "Balenos Meal");
		inventoryStore.set(new Map([["beer", 1]]));
		for (const ing of get(craftingStepsStore).flatMap((s) => s.ingredients)) {
			inventoryStore.set(new Map());
			type(ing, "5");
			expect(getHeldQuantity(ing.stockName, get(inventoryStore)), ing.name).toBe(5);
			expect(get(inventoryStore).size).toBe(1);
		}
	});

	it("for the goal, every ingredient and every shopping row of every recipe", () => {
		const bad: string[] = [];
		for (const [category, catalog] of get(catalogsStore)) {
			if (category === "processing") continue;
			for (const r of catalog.recipes) {
				inventoryStore.set(new Map());
				plan(r.id, r.name);
				const shown = [...new Map([tree(), ...tree().children, ...get(shoppingListStore)].map((n) => [n.stockName, n])).values()];
				for (const n of shown) {
					inventoryStore.set(new Map());
					type(n, "5");
					const inv = get(inventoryStore);
					if (inv.size !== 1 || inv.get(n.stockName.toLowerCase()) !== 5 || getHeldQuantity(n.stockName, inv) !== 5) bad.push(`${r.name}: ${n.name}`);
				}
			}
		}
		expect(bad).toEqual([]);
	}, 60_000);
});

describe("the other inventory functions", () => {
	it("find the item's stock by id or name", () => {
		inventoryStore.set(new Map([["balenos meal", 77]]));
		expect(getInventoryQuantity("balenos_meal")).toBe(77);
		consumeFromInventory("balenos_meal", 7);
		expect(rows()).toEqual([["balenos meal", 70]]);
		setInventoryQuantity("balenos_meal", 5);
		expect(rows()).toEqual([["balenos meal", 5]]);
	});
	it("never guess an id that could be two items", () => {
		inventoryStore.set(new Map([["elixir_of_thorn", 2], ["elixir of thorn", 3]]));
		setInventoryQuantity("elixir_of_thorn", 4);
		expect(rows()).toEqual([["elixir of thorn", 3], ["elixir_of_thorn", 4]]);
	});
});
