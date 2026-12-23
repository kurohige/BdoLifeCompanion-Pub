import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryKey } from "./inventory-keys";

/**
 * An alchemy recipe's stored `bdolytics_id` and the id its name maps to in item-ids.json must
 * agree, or the recipe's market price, icon and item panel point at another item. 31 recipes
 * once carried an older, shifted id (Elixir of Life 645 instead of 708, Perfume of Tenacity 1412,
 * which is Immortal: Perfume of Envy). See the card "Check the 36 alchemy recipes whose name id
 * disagrees with their stored id".
 */

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));
const recipes = readJson("recipes/alchemy.json").recipes as Array<{ name: string; bdolytics_id?: number }>;
const ids = readJson("items/item-ids.json").ids as Record<string, number>;

/**
 * Recipes that share one stored id on purpose: two recipes for the same item, with different
 * ingredients. The owner approved Infinity variants on 2026-12-22 and the oil pair on 2026-12-15 (both carry the game's name since
 * 2026-12-16; see stores/one-name-per-item.test.ts). The old Elixir names and the plain
 * Imperfect Alchemy Stone were deleted the same day (see services/recipe-renames.ts).
 */
const SHARED_APPROVED: Record<number, string[]> = {
	6601: ["Oil of Regeneration", "Oil of Regeneration"],
	15103: Array(4).fill("Magic Crystal of Infinity - Carnage"),
	15107: Array(2).fill("Magic Crystal of Infinity - Vigor"),
	15108: Array(2).fill("Magic Crystal of Infinity - Patience"),
	15114: Array(2).fill("Magic Crystal of Infinity - Descent"),
	15115: Array(2).fill("Magic Crystal of Infinity - Endurance"),
	15119: Array(2).fill("Magic Crystal of Infinity - Ensnare"),
	15126: Array(2).fill("Magic Crystal of Infinity - Durability"),
	15127: Array(2).fill("Magic Crystal of Infinity - HP Recovery"),
	15128: Array(2).fill("Magic Crystal of Infinity - MP Recovery"),
	15129: Array(2).fill("Magic Crystal of Infinity - Back Attack"),
	15130: Array(2).fill("Magic Crystal of Infinity - Down Attack"),
	15131: Array(2).fill("Magic Crystal of Infinity - Air Attack"),
	15132: Array(2).fill("Magic Crystal of Infinity - Critical Hit"),
	15133: Array(2).fill("Magic Crystal of Infinity - Speed Attack"),
	15134: Array(2).fill("Magic Crystal of Infinity - Counter Attack"),
	15137: Array(2).fill("Magic Crystal of Infinity - Melee Defense"),
	15138: Array(2).fill("Magic Crystal of Infinity - Ranged Defense"),
	15139: Array(2).fill("Magic Crystal of Infinity - Magic Defense"),
	15146: Array(2).fill("Magic Crystal of Infinity - Energy"),
	15147: Array(2).fill("Magic Crystal of Infinity - Submergence"),
	15148: Array(2).fill("Magic Crystal of Infinity - Melee Attack"),
	15149: Array(2).fill("Magic Crystal of Infinity - Ranged Attack"),
	15150: Array(2).fill("Magic Crystal of Infinity - Magic Attack"),
};

describe("alchemy recipe ids", () => {
	it("every mapped recipe's stored id equals the id its name maps to", () => {
		const bad: string[] = [];
		for (const r of recipes) {
			const byName = ids[inventoryKey(r.name)];
			if (byName === undefined || r.bdolytics_id === undefined) continue;
			if (r.bdolytics_id === byName) continue;
			bad.push(`${r.name}: stored ${r.bdolytics_id}, name ${byName}`);
		}
		expect(bad).toEqual([]);
	});

	it("uses the Siege crystal id whose cached tooltip matches its recipe", () => {
		const name = "Magic Crystal of Infinity - Siege";
		expect(recipes.find((r) => r.name === name)?.bdolytics_id).toBe(768768);
		expect(ids[inventoryKey(name)]).toBe(768768);
	});

	it("only approved recipe variants share a stored id", () => {
		const byId = new Map<number, string[]>();
		for (const r of recipes) {
			if (r.bdolytics_id === undefined) continue;
			byId.set(r.bdolytics_id, [...(byId.get(r.bdolytics_id) ?? []), r.name]);
		}
		const shared: Record<number, string[]> = {};
		for (const [id, names] of byId) if (names.length > 1) shared[id] = [...names].sort();
		const expected: Record<number, string[]> = {};
		for (const [id, names] of Object.entries(SHARED_APPROVED)) expected[Number(id)] = [...names].sort();
		expect(shared).toEqual(expected);
	});
});
