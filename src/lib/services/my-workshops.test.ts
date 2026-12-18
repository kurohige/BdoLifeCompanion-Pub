import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Recipe, RecipeFile, Workshop } from "../models/recipe";
import {
	entryReach,
	houseReach,
	orphanEntries,
	otherUsages,
	ownedHouseCount,
	ownedLevel,
	ownedRegions,
	recipeInReach,
	recipesInReach,
	sameRecipeHouses,
	withWorkshopLevel,
} from "./my-workshops";
import {
	DEFAULT_FURNITURE_FILTER,
	activeFurnitureFilterCount,
	craftedAtRows,
	distinctWorkshopCount,
	filterFurniture,
	isFurnitureFilterActive,
	regionCounts,
	typeCounts,
	type FurnitureFilter,
} from "./furniture-filter";
import type { FurnitureKind } from "./furniture-kinds";

const file: RecipeFile = JSON.parse(
	fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes/furniture.json"), "utf8"),
);
const workshops = new Map<string, Workshop>(file.workshops!.map((w) => [w.id, w]));
const recipes = file.recipes;
const byName = (n: string) => recipes.find((r) => r.name === n) as Recipe;
const house = (id: string) => workshops.get(id) as Workshop;
const f = (over: Partial<FurnitureFilter>): FurnitureFilter => ({ ...DEFAULT_FURNITURE_FILTER, ...over });
const noKinds = new Map<string, FurnitureKind>();

const HEIDEL_5_3 = "serendia-heidel-5-3";
const CAL_2_3 = "calpheon-workshop-district-2-3-2f";
const CAL_1_3 = "calpheon-workshop-district-1-3";
const VELIA = "balenos-velia-3-1";
const FLORIN = "calpheon-florin-1-3";
const YUKJO = "land-of-the-morning-light-morning-light-yukjo-street-3";
const YUKJO_OLD_MOON = "land-of-the-morning-light-morning-light-yukjo-street-3-old-moon";

// The mockup's sample: five houses.
const sample = { [VELIA]: 2, [HEIDEL_5_3]: 5, [CAL_2_3]: 2, [CAL_1_3]: 2, [FLORIN]: 3 };

describe("reach of a craftedAt entry", () => {
	const carpet = byName("Multi-Patterned Carpet"); // Heidel 5-3 at 4, Calpheon 2-3 at 3, ...
	it("yours when your level reaches it, low when it does not, none when not yours", () => {
		const at = (id: string) => carpet.craftedAt!.find((c) => c.workshop === id)!;
		expect(entryReach(at(HEIDEL_5_3), sample, workshops)).toBe("yours");
		expect(entryReach(at(CAL_2_3), sample, workshops)).toBe("low");
		expect(entryReach(at("mediah-altinova-10-4"), sample, workshops)).toBe("none");
	});
	it("a level above the house's top counts as the top level", () => {
		expect(ownedLevel({ [VELIA]: 9 }, VELIA, workshops)).toBe(2);
		expect(ownedLevel({ [VELIA]: 1 }, VELIA, workshops)).toBe(1);
		expect(ownedLevel({}, VELIA, workshops)).toBeNull();
		expect(ownedLevel({ [VELIA]: 0 }, VELIA, workshops)).toBeNull();
		expect(ownedLevel({ "gone-id": 2 }, "gone-id", workshops)).toBeNull();
	});
	it("a recipe is in reach when some house of yours reaches it", () => {
		expect(recipeInReach(carpet, sample, workshops)).toBe(true);
		expect(recipeInReach(carpet, { [CAL_2_3]: 2 }, workshops)).toBe(false);
		expect(recipeInReach(carpet, { [CAL_2_3]: 3 }, workshops)).toBe(true);
		expect(recipesInReach(recipes, {}, workshops)).toHaveLength(0);
	});
});

describe("recipes in reach", () => {
	it("every recipe of a house at its top level", () => {
		const n = recipes.filter((r) => r.craftedAt?.some((c) => c.workshop === HEIDEL_5_3)).length;
		expect(recipesInReach(recipes, { [HEIDEL_5_3]: 5 }, workshops)).toHaveLength(n);
	});
	it("the union over houses counts a recipe once", () => {
		const a = recipesInReach(recipes, { [HEIDEL_5_3]: 5 }, workshops).length;
		const b = recipesInReach(recipes, { [CAL_2_3]: 5 }, workshops).length;
		const both = recipesInReach(recipes, { [HEIDEL_5_3]: 5, [CAL_2_3]: 5 }, workshops).length;
		expect(both).toBeLessThan(a + b);
		expect(both).toBeGreaterThanOrEqual(Math.max(a, b));
	});
});

describe("houseReach: 'N of M recipes at level L · level L+1 adds K'", () => {
	it("not yours: only the total", () => {
		const r = houseReach(recipes, house(CAL_2_3), {}, workshops);
		expect(r.total).toBeGreaterThan(0);
		expect(r.at).toBe(0);
		expect(r.level).toBeNull();
		expect(r.next).toBeNull();
	});
	it("below the top: at, and the next level that adds something", () => {
		const r = houseReach(recipes, house(CAL_2_3), { [CAL_2_3]: 2 }, workshops);
		const levels = recipes.flatMap((x) => x.craftedAt!.filter((c) => c.workshop === CAL_2_3).map((c) => c.level));
		expect(r.total).toBe(levels.length);
		expect(r.at).toBe(levels.filter((l) => l <= 2).length);
		const nextLevel = Math.min(...levels.filter((l) => l > 2));
		expect(r.next).toEqual({ level: nextLevel, adds: levels.filter((l) => l === nextLevel).length });
	});
	it("at the top: all recipes, no next", () => {
		const r = houseReach(recipes, house(HEIDEL_5_3), { [HEIDEL_5_3]: 5 }, workshops);
		expect(r.at).toBe(r.total);
		expect(r.next).toBeNull();
	});
	it("a saved level above the top counts as the top", () => {
		const r = houseReach(recipes, house(VELIA), { [VELIA]: 7 }, workshops);
		expect(r.level).toBe(2);
		expect(r.at).toBe(r.total);
	});
});

describe("same recipes as ...", () => {
	const same = sameRecipeHouses(recipes, workshops);
	it("the three Morning Light furniture houses are one group", () => {
		const nampo = "land-of-the-morning-light-morning-light-nampo-4";
		const dalbeol = "land-of-the-morning-light-morning-light-dalbeol-5";
		expect(same.get(nampo)!.map((w) => w.id)).toEqual([dalbeol, YUKJO]);
		expect(same.get(YUKJO)!.map((w) => w.id)).toEqual([nampo, dalbeol]);
	});
	it("Altinova 10-4 and 3-5 are identical", () => {
		expect(same.get("mediah-altinova-10-4")!.map((w) => w.id)).toEqual(["mediah-altinova-3-5"]);
	});
	it("Calpheon's Old Moon houses share no recipe", () => {
		expect(same.has(CAL_1_3)).toBe(false);
		expect(same.has("calpheon-keplan-1-1")).toBe(false);
	});
});

describe("one house, two usages (Morning Light Yukjo Street 3)", () => {
	it("each usage names the other", () => {
		expect(otherUsages(workshops, YUKJO).map((w) => w.id)).toEqual([YUKJO_OLD_MOON]);
		expect(otherUsages(workshops, YUKJO_OLD_MOON).map((w) => w.id)).toEqual([YUKJO]);
		expect(otherUsages(workshops, HEIDEL_5_3)).toEqual([]);
	});
	it("setting a level on one usage clears the other", () => {
		const one = withWorkshopLevel({ [YUKJO]: 2, [HEIDEL_5_3]: 5 }, YUKJO_OLD_MOON, 3, [YUKJO]);
		expect(one).toEqual({ [YUKJO_OLD_MOON]: 3, [HEIDEL_5_3]: 5 });
		const back = withWorkshopLevel(one, YUKJO, 1, [YUKJO_OLD_MOON]);
		expect(back).toEqual({ [YUKJO]: 1, [HEIDEL_5_3]: 5 });
	});
	it("setting — on one usage leaves the other alone", () => {
		expect(withWorkshopLevel({ [YUKJO]: 2 }, YUKJO_OLD_MOON, null, [YUKJO])).toEqual({ [YUKJO]: 2 });
	});
});

describe("withWorkshopLevel", () => {
	it("sets, changes and clears one key, leaving the rest (orphans and kind: keys) alone", () => {
		const start = { "gone-id": 2, "kind:costume": 3 };
		const set = withWorkshopLevel(start, VELIA, 2);
		expect(set).toEqual({ "gone-id": 2, "kind:costume": 3, [VELIA]: 2 });
		expect(start).toEqual({ "gone-id": 2, "kind:costume": 3 }); // never mutated
		expect(withWorkshopLevel(set, VELIA, null)).toEqual(start);
		expect(withWorkshopLevel(set, "gone-id", null)).toEqual({ "kind:costume": 3, [VELIA]: 2 });
	});
	it("a non-level clears", () => {
		expect(withWorkshopLevel({ [VELIA]: 2 }, VELIA, 0)).toEqual({});
	});
});

describe("orphans, counts and regions", () => {
	it("an id the data no longer has is listed; kind: keys are not orphans", () => {
		const owned = { [VELIA]: 2, "calpheon-workshop-district-2-3": 3, "kind:costume": 1 };
		expect(orphanEntries(owned, workshops)).toEqual([{ id: "calpheon-workshop-district-2-3", level: 3 }]);
		expect(ownedHouseCount(owned, workshops)).toBe(1);
	});
	it("regions with a house of yours, in data order", () => {
		expect(ownedRegions(sample, workshops)).toEqual(["Balenos", "Serendia", "Calpheon"]);
		expect(ownedHouseCount(sample, workshops)).toBe(5);
	});
});

describe("'In my workshops' filter", () => {
	it("is one more condition: off changes nothing, on keeps the recipes in reach", () => {
		expect(filterFurniture(recipes, workshops, f({}), noKinds, sample)).toHaveLength(recipes.length);
		const mine = filterFurniture(recipes, workshops, f({ mine: true }), noKinds, sample);
		expect(mine.map((r) => r.id)).toEqual(recipesInReach(recipes, sample, workshops).map((r) => r.id));
	});
	it("with nothing set it leaves nothing (the filter never turns itself off)", () => {
		expect(filterFurniture(recipes, workshops, f({ mine: true }), noKinds, {})).toHaveLength(0);
	});
	it("region, type and level must hold at the SAME entry as the house in reach", () => {
		const carpet = byName("Multi-Patterned Carpet");
		// Yours in Serendia (Heidel 5-3 at 5): Calpheon + mine has no house of yours that reaches it.
		expect(filterFurniture([carpet], workshops, f({ mine: true, region: "Serendia" }), noKinds, sample)).toHaveLength(1);
		expect(filterFurniture([carpet], workshops, f({ mine: true, region: "Calpheon" }), noKinds, sample)).toHaveLength(0);
		// Heidel 5-3 crafts it at level 4: "Up to level 3" + mine finds no entry.
		expect(filterFurniture([carpet], workshops, f({ mine: true, maxLevel: 3 }), noKinds, sample)).toHaveLength(0);
	});
	it("counts as an active filter and is cleared with the rest", () => {
		expect(isFurnitureFilterActive(f({ mine: true }))).toBe(true);
		expect(activeFurnitureFilterCount(f({ mine: true, manorOnly: true }))).toBe(2);
		expect(DEFAULT_FURNITURE_FILTER.mine).toBe(false);
	});
	it("the menu counts follow it", () => {
		const base = f({ mine: true });
		const r = regionCounts(recipes, workshops, base, noKinds, sample);
		expect(r.get("Mediah")).toBe(0);
		expect(r.get("Serendia")).toBe(filterFurniture(recipes, workshops, { ...base, region: "Serendia" }, noKinds, sample).length);
		const t = typeCounts(recipes, workshops, base, noKinds, sample);
		expect(t["old-moon"]).toBe(filterFurniture(recipes, workshops, { ...base, type: "old-moon" }, noKinds, sample).length);
	});
	it("the page stat counts only your houses while it is on", () => {
		const list = filterFurniture(recipes, workshops, f({ mine: true }), noKinds, sample);
		expect(distinctWorkshopCount(list, workshops, f({ mine: true }), sample)).toBeLessThanOrEqual(5);
		expect(distinctWorkshopCount(list, workshops, f({}), sample)).toBeGreaterThan(5);
	});
});

describe("Crafted at rows", () => {
	it("yours first, then yours too low, then the shipped order", () => {
		const carpet = byName("Multi-Patterned Carpet");
		const rows = craftedAtRows(carpet, workshops, f({}), sample);
		expect(rows[0].workshop.id).toBe(HEIDEL_5_3);
		expect(rows[0].reach).toBe("yours");
		expect(rows[0].owned).toBe(5);
		expect(rows[1].workshop.id).toBe(CAL_2_3);
		expect(rows[1].reach).toBe("low");
		expect(rows[1].owned).toBe(2);
		expect(rows.slice(2).every((r) => r.reach === "none" && r.owned === null)).toBe(true);
		// Without houses the shipped order stands (Calpheon at level 3 first).
		const plain = craftedAtRows(carpet, workshops);
		expect(plain[0].workshop.id).toBe(CAL_2_3);
		expect(plain.every((r) => r.reach === "none")).toBe(true);
	});
});
