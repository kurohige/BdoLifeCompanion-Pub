import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RecipeRepository } from "./recipe-repository";
import type { RecipeCatalog } from "../models/recipe-catalog";
import { getHeldQuantity, inventoryKey } from "./inventory-keys";
import { collectInventoryItems } from "./inventory-suggest";
import { RENAMED_ITEMS } from "./recipe-renames";
import { calculateCanCraft } from "./recipe-stock";

/**
 * Stock is saved under the name the app shows and read by a recipe's `itemId`, so the two must give
 * the same inventory key. A spelling that drops a bracket, a hyphen or an apostrophe splits one item
 * into two and the stock is never counted (found 2026-12-16). Runs on the shipped recipe files.
 */

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));
/** Letters and digits only: what is left when two spellings of one name are compared. */
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

let catalogs: Map<string, RecipeCatalog>;
const refs = new Set<string>();

beforeAll(async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => ({ ok: true, statusText: "OK", json: async () => readJson(url.replace("/data/", "")) })),
	);
	catalogs = await new RecipeRepository().loadAll();
	for (const catalog of catalogs.values()) {
		for (const r of catalog.recipes) {
			for (const i of r.ingredients) {
				refs.add(i.itemId);
				for (const a of i.alternatives ?? []) refs.add(a.itemId);
			}
			for (const b of r.byproducts ?? []) refs.add(b.itemId);
		}
	}
});
afterAll(() => vi.unstubAllGlobals());

describe("ingredient names and inventory keys", () => {
	it("reads all five recipe files", () => {
		expect([...catalogs.keys()].sort()).toEqual(["alchemy", "cooking", "draughts", "furniture", "processing"]);
		expect(refs.size).toBeGreaterThan(3000);
	});

	it("every ingredient's key resolves to the key of its own name, in every catalog that names it", () => {
		const bad: string[] = [];
		for (const id of refs) {
			const key = inventoryKey(id);
			for (const catalog of catalogs.values()) {
				// The lookup of RecipeCatalog.itemFor, without its scan over every item.
				const item =
					catalog.itemsById.get(key) ??
					catalog.itemsById.get(key.replace(/_/g, " ")) ??
					catalog.itemsById.get(key.replace(/ /g, "_"));
				if (!item) continue;
				const held = new Map([[inventoryKey(item.name), 1]]);
				if (getHeldQuantity(id, held) === 0) bad.push(`${catalog.category}: "${id}" is shown as "${item.name}"`);
			}
		}
		expect(bad).toEqual([]);
	});

	it("a suggestion saves under the same key whether it is picked or typed in full", () => {
		const bad = collectInventoryItems(catalogs.values()).filter((s) => inventoryKey(s.name) !== s.id);
		expect(bad).toEqual([]);
	});

	it("the add box never offers one item under two spellings", () => {
		const seen = new Map<string, string>();
		const twice: string[] = [];
		for (const s of collectInventoryItems(catalogs.values())) {
			const other = seen.get(loose(s.name));
			if (other) twice.push(`${other} / ${s.name}`);
			seen.set(loose(s.name), s.name);
		}
		expect(twice).toEqual([]);
	});

	it("recipes, grinding, hunting and gathering spell a name one way", () => {
		const ids = readJson("items/item-ids.json");
		const seen = new Map<string, string>();
		const twice: string[] = [];
		for (const name of [...Object.keys(ids.ids), ...Object.keys(ids.groups), ...ids.unresolved]) {
			const other = seen.get(loose(name));
			if (other) twice.push(`${other} / ${name}`);
			seen.set(loose(name), name);
		}
		expect(twice).toEqual([]);
	});

	it("no recipe uses a corrected spelling again, and every corrected name is in use", () => {
		const products = [...catalogs.values()].flatMap((c) => c.recipes.map((r) => r.name));
		// Items only the loot lists name (Archaeologist's Map Piece, Forgotten Limbo Box) are in use there.
		const loot = ["gathering/gathering-items.json", "grinding/grindspots.json", "hunting/huntingspots.json"].flatMap((f) =>
			Object.values(readJson(f).items as Record<string, { name: string }>).map((i) => i.name),
		);
		const used = new Set([...refs, ...products, ...loot].map(inventoryKey));
		for (const [old, name] of RENAMED_ITEMS) {
			expect(used.has(inventoryKey(old)), old).toBe(false);
			expect(used.has(inventoryKey(name)), name).toBe(true);
		}
	});

	it("1,000 HP Potion (Small) make 333 Elixir of Life", () => {
		const recipe = catalogs.get("alchemy")!.recipes.find((r) => r.name === "Elixir of Life")!;
		const stock = new Map(recipe.ingredients.map((i) => [inventoryKey(i.itemId), 1_000_000]));
		const potion = recipe.ingredients.find((i) => loose(i.itemId) === "hppotionsmall")!;
		stock.delete(inventoryKey(potion.itemId));
		expect(calculateCanCraft(recipe, stock)).toBe(0);
		stock.set("hp potion (small)", 1000);
		expect(calculateCanCraft(recipe, stock)).toBe(333);
	});
});
