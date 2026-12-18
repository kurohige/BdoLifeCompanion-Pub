/**
 * The Inventory list shows an item's picture from the item index, like the item panel. It used to ask
 * the catalogs' items, which are only the ingredients: anything crafted that no recipe uses (Charred
 * Stone, most furniture) and anything only gathered or dropped had an empty box.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RecipeCatalog } from "$lib/models/recipe-catalog";
import { itemDisplayName, buildItemKeys, inventoryKey } from "./inventory-keys";
import { buildItemIndex, imageCandidates, type ItemIndex } from "./item-usage";
import { recipeRepository } from "./recipe-repository";

const staticRoot = resolve(__dirname, "../../../static");
const readJson = (rel: string) => JSON.parse(readFileSync(resolve(staticRoot, "data", rel), "utf8"));
let catalogs: Map<string, RecipeCatalog>;
let index: ItemIndex;

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => {
		const file = resolve(staticRoot, `.${url}`);
		return existsSync(file)
			? { ok: true, json: async () => JSON.parse(readFileSync(file, "utf8")) }
			: { ok: false, statusText: "missing" };
	});
	catalogs = await recipeRepository.loadAll();
	const ids = readJson("items/item-ids.json");
	index = buildItemIndex({
		catalogs: catalogs.values(),
		groups: ids.groups,
		ids: ids.ids,
		kinds: ids.kinds ?? null,
		gathering: readJson("gathering/gathering-items.json").items,
		grinding: readJson("grinding/grindspots.json"),
		hunting: readJson("hunting/huntingspots.json"),
	});
});

const hasPicture = (name: string) => imageCandidates(index, name).some((p) => existsSync(resolve(staticRoot, p)));

describe("pictures in the Inventory list", () => {
	it("Charred Stone, Coral Sofa and Calpheon Marble and Gold Bed", () => {
		for (const name of ["Charred Stone", "Coral Sofa", "Calpheon Marble and Gold Bed"]) expect(hasPicture(name), name).toBe(true);
	});

	it("every recipe whose picture is in the app, under the name its row shows", () => {
		const recipes = [...catalogs.values()].flatMap((c) => c.recipes);
		const keys = buildItemKeys(recipes);
		const catalogItems = new Set([...catalogs.values()].flatMap((c) => [...c.itemsById.values()].map((i) => inventoryKey(i.name))));
		const missing: string[] = [];
		const products = new Set<string>();
		for (const r of recipes) {
			if (!r.image || !existsSync(resolve(staticRoot, r.image))) continue;
			const shown = itemDisplayName(inventoryKey(r.name), keys, []);
			if (!hasPicture(shown)) missing.push(r.name);
			if (!catalogItems.has(inventoryKey(r.name))) products.add(r.name);
		}
		expect(missing).toEqual([]);
		// The rows the old lookup left empty: far more than three.
		expect(products.size).toBeGreaterThan(500);
	});
});
