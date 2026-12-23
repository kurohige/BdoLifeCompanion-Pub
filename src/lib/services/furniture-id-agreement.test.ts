import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryKey } from "./inventory-keys";

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));
const recipes = readJson("recipes/furniture.json").recipes as Array<{ name: string }>;
const ids = readJson("items/item-ids.json").ids as Record<string, number>;

describe("furniture recipe ids", () => {
	it("maps every recipe name to a positive integer game id", () => {
		const missingOrInvalid = recipes.filter(({ name }) => {
			const id = ids[inventoryKey(name)];
			return !Number.isInteger(id) || id <= 0;
		});
		expect(missingOrInvalid.map(({ name }) => name)).toEqual([]);
	});

	it.each([
		["Coral Sofa", 28164],
		["Emerald Gourd Shaped Bottle", 24208],
		["Ruby Gourd Shaped Bottle", 24206],
		["Tarif Gourd-Shaped Bottle", 24224],
		["Kamasylvia Backrest Chair", 2383],
		["Valencian Handcrafted Table", 2220],
		["Valencian Handcrafted Dining Table", 2218],
	])("maps %s to game id %i", (name, id) => {
		expect(recipes.some((recipe) => recipe.name === name)).toBe(true);
		expect(ids[inventoryKey(name)]).toBe(id);
	});
});
