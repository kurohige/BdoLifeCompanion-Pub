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

/** Known disagreements waiting on the owner. Remove an entry when it is settled. */
const OPEN: Record<string, { stored: number; byName: number }> = {
	// 768768 is the green-grade crystal named Siege in the item list; 15135 is not in the item list.
	"Magic Crystal of Infinity - Siege": { stored: 15135, byName: 768768 },
};

/**
 * Recipes that share one stored id on purpose: two recipes for the same item, with different
 * ingredients. The owner approved this pair on 2026-12-15 (both carry the game's name since
 * 2026-12-16; see stores/one-name-per-item.test.ts). The old Elixir names and the plain
 * Imperfect Alchemy Stone were deleted the same day (see services/recipe-renames.ts).
 */
const SHARED_APPROVED: Record<number, string[]> = {
	6601: ["Oil of Regeneration", "Oil of Regeneration"],
};

describe("alchemy recipe ids", () => {
	it("every recipe's stored id equals the id its name maps to, except the listed open ones", () => {
		const bad: string[] = [];
		for (const r of recipes) {
			const byName = ids[inventoryKey(r.name)];
			if (byName === undefined || r.bdolytics_id === undefined) continue;
			if (r.bdolytics_id === byName) continue;
			const open = OPEN[r.name];
			if (open && open.stored === r.bdolytics_id && open.byName === byName) continue;
			bad.push(`${r.name}: stored ${r.bdolytics_id}, name ${byName}`);
		}
		expect(bad).toEqual([]);
	});

	it("the open list only holds recipes that still disagree", () => {
		for (const [name, o] of Object.entries(OPEN)) {
			const r = recipes.find((x) => x.name === name);
			expect(r?.bdolytics_id, name).toBe(o.stored);
			expect(ids[inventoryKey(name)], name).toBe(o.byName);
		}
	});

	it("no two alchemy recipes share a stored id, except the approved pairs", () => {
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
