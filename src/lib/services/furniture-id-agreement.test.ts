import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryKey } from "./inventory-keys";

/**
 * Every furniture recipe's name must map to a game id in item-ids.json, or its icon and market
 * price cannot be found. Five names are still open: none is in the item list (arsha dump of
 * 2026-12-12), none has a cached tooltip page or a local icon, and the nearest names are other
 * items. They wait on the owner's name check on bdocodex. See the card "12 furniture names have
 * no game id for their icons".
 */

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));
const recipes = readJson("recipes/furniture.json").recipes as Array<{ name: string }>;
const ids = readJson("items/item-ids.json").ids as Record<string, number>;

/** Recipes with no id yet. Remove an entry when its id is added to item-ids.json. */
const OPEN: readonly string[] = [
	"Emerald Gourd Shaped Bottle",
	"Ruby Gourd Shaped Bottle",
	"Tarif Gourd-Shaped Bottle",
	"Valencian Handcrafted Table",
	"Kamasylvia Backrest Chair",
];

describe("furniture recipe ids", () => {
	it("every recipe name maps to an id, except the listed open ones", () => {
		const bad = recipes
			.map((r) => r.name)
			.filter((n) => ids[inventoryKey(n)] === undefined && !OPEN.includes(n));
		expect(bad).toEqual([]);
	});

	it("the open list only holds recipes that exist and still have no id", () => {
		for (const name of OPEN) {
			expect(
				recipes.some((r) => r.name === name),
				`${name} is not a furniture recipe`,
			).toBe(true);
			expect(ids[inventoryKey(name)], name).toBeUndefined();
		}
	});
});
