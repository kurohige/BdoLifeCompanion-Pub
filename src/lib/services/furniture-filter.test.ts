import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Recipe, RecipeFile, Workshop } from "../models/recipe";
import {
	DEFAULT_FURNITURE_FILTER,
	activeFurnitureFilterCount,
	craftedAtRows,
	distinctWorkshopCount,
	filterFurniture,
	furnitureMenuCounts,
	furnitureSortKey,
	isFurnitureFilterActive,
	recipeKind,
	regionsInOrder,
	sortFurniture,
	specialtyKeyId,
	typesInRegion,
	type FurnitureFilter,
} from "./furniture-filter";
import { FURNITURE_KINDS, type FurnitureKind } from "./furniture-kinds";

const file: RecipeFile = JSON.parse(
	fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes/furniture.json"), "utf8"),
);
const workshops = new Map<string, Workshop>(file.workshops!.map((w) => [w.id, w]));
const f = (over: Partial<FurnitureFilter>): FurnitureFilter => ({ ...DEFAULT_FURNITURE_FILTER, ...over });
const noKinds = new Map<string, FurnitureKind>();
const byName = (n: string) => file.recipes.find((r) => r.name === n) as Recipe;

describe("filterFurniture", () => {
	it("keeps everything by default", () => {
		expect(filterFurniture(file.recipes, workshops, f({}), noKinds).length).toBe(file.recipes.length);
		expect(isFurnitureFilterActive(f({}))).toBe(false);
	});
	it("region keeps recipes crafted in that region", () => {
		const out = filterFurniture(file.recipes, workshops, f({ region: "Drieghan" }), noKinds);
		expect(out.length).toBeGreaterThan(0);
		for (const r of out) expect(r.craftedAt!.some((c) => workshops.get(c.workshop)!.region === "Drieghan")).toBe(true);
	});
	it("type filters by workshop type", () => {
		const out = filterFurniture(file.recipes, workshops, f({ type: "old-moon" }), noKinds);
		expect(out.every((r) => r.craftedAt!.some((c) => workshops.get(c.workshop)!.type === "old-moon"))).toBe(true);
	});
	it("level is 'up to': any entry at or below passes", () => {
		const carpet = byName("Multi-Patterned Carpet"); // levels 4, 3, 4, 4, 4
		expect(filterFurniture([carpet], workshops, f({ maxLevel: 3 }), noKinds)).toHaveLength(1);
		expect(filterFurniture([carpet], workshops, f({ maxLevel: 2 }), noKinds)).toHaveLength(0);
	});
	it("level, region and type must hold at the SAME workshop", () => {
		// Carpet: level 3 only at Calpheon (Furniture type); Serendia is level 4.
		const carpet = byName("Multi-Patterned Carpet");
		expect(filterFurniture([carpet], workshops, f({ region: "Calpheon", maxLevel: 3 }), noKinds)).toHaveLength(1);
		expect(filterFurniture([carpet], workshops, f({ region: "Serendia", maxLevel: 3 }), noKinds)).toHaveLength(0);
		expect(filterFurniture([carpet], workshops, f({ region: "Calpheon", type: "old-moon" }), noKinds)).toHaveLength(0);
	});
	it("Manor only keeps the manor tag", () => {
		const out = filterFurniture(file.recipes, workshops, f({ manorOnly: true }), noKinds);
		expect(out.length).toBe(file.recipes.filter((r) => r.tags?.includes("manor")).length);
		expect(out.length).toBe(71);
	});
	it("counts the filters that are set", () => {
		expect(activeFurnitureFilterCount(f({ region: "Calpheon", manorOnly: true, maxLevel: 2 }))).toBe(3);
	});
});

describe("option counts", () => {
	const all = file.recipes;
	it("the Drieghan type menu has Furniture 0 and Old Moon 0", () => {
		const { types: c } = furnitureMenuCounts(all, workshops, f({ region: "Drieghan" }), noKinds);
		expect(c.furniture).toBe(0);
		expect(c["old-moon"]).toBe(0);
		expect(c.specialty).toBeGreaterThan(0);
	});
	it("a count equals the list length once that option is chosen", () => {
		const base = f({ region: "Calpheon", maxLevel: 3 });
		const counts = furnitureMenuCounts(all, workshops, base, noKinds);
		expect(counts.types["old-moon"]).toBe(filterFurniture(all, workshops, { ...base, type: "old-moon" }, noKinds).length);
		expect(counts.regions.get("Mediah")).toBe(filterFurniture(all, workshops, { ...base, region: "Mediah" }, noKinds).length);
		expect(counts.levels.get(2)).toBe(filterFurniture(all, workshops, { ...base, maxLevel: 2 }, noKinds).length);
	});
	it("updates every option and All when Craftable now is toggled", () => {
		const craftable = new Map<string, number>();
		const craftableRecipes = all.filter((recipe, index) => {
			if (index % 5 === 0) {
				craftable.set(recipe.id, 3);
				return true;
			}
			if (index % 5 === 1) craftable.set(recipe.id, 0);
			return false;
		});
		const base = f({ region: "Calpheon", type: "furniture", maxLevel: 3, manorOnly: true, kind: "other" });
		const on = furnitureMenuCounts(all, workshops, base, noKinds, {}, craftable);
		const off = furnitureMenuCounts(all, workshops, base, noKinds);
		expect(on).not.toEqual(off);
		for (const [counts, recipes] of [[on, craftableRecipes], [off, all]] as const) {
			const menuCount = (over: Partial<FurnitureFilter>) => filterFurniture(recipes, workshops, { ...base, ...over }, noKinds).length;
			for (const [region, count] of counts.regions) expect(count).toBe(menuCount({ region }));
			for (const type of ["furniture", "old-moon", "specialty"] as const) expect(counts.types[type]).toBe(menuCount({ type }));
			for (const [maxLevel, count] of counts.levels) expect(count).toBe(menuCount({ maxLevel }));
			for (const [kind, count] of counts.kinds) expect(count).toBe(menuCount({ kind }));
			expect(counts.regionAll).toBe(menuCount({ region: "all" }));
			expect(counts.typeAll).toBe(menuCount({ type: "all" }));
			expect(counts.levelAll).toBe(menuCount({ maxLevel: "all" }));
			expect(counts.kindAll).toBe(menuCount({ kind: "all" }));
		}
	});
	it("counts a recipe once when eligible workshops overlap in region and type", () => {
		const [first, second, elsewhere] = [
			{ id: "first", region: "Calpheon", type: "furniture" },
			{ id: "second", region: "Calpheon", type: "furniture" },
			{ id: "elsewhere", region: "Mediah", type: "old-moon" },
		] as const;
		const houses = new Map<string, Workshop>([first, second, elsewhere].map((w) => [
			w.id, { ...w, house: w.id, cpBuilding: 1, cpTotal: 1, maxLevel: 5 },
		]));
		const recipe = { ...byName("Floor Carpet"), craftedAt: [
			{ workshop: first.id, level: 4 },
			{ workshop: second.id, level: 2 },
			{ workshop: elsewhere.id, level: 1 },
		] };
		const counts = furnitureMenuCounts([recipe], houses, f({ region: "Calpheon", type: "furniture" }), noKinds);
		expect(counts.regions).toEqual(new Map([["Calpheon", 1], ["Mediah", 0]]));
		expect(counts.types).toEqual({ furniture: 1, "old-moon": 0, specialty: 0 });
		expect(counts.levels).toEqual(new Map([[1, 0], [2, 1], [3, 1], [4, 1]]));
		expect(counts.kinds.get("other")).toBe(1);
		expect([counts.regionAll, counts.typeAll, counts.levelAll, counts.kindAll]).toEqual([1, 1, 1, 1]);
	});
	it("lists the 11 regions in data order and a region's types", () => {
		expect(regionsInOrder(workshops)).toHaveLength(11);
		expect(regionsInOrder(workshops)[0]).toBe("Balenos");
		expect(typesInRegion(workshops, "Drieghan")).toEqual(["specialty"]);
	});
});

describe("ordering and summary rows", () => {
	it("sorting ignores a leading bracket tag", () => {
		expect(furnitureSortKey("[Manor] Carpet of a Forgotten King")).toBe("carpet of a forgotten king");
		const sorted = sortFurniture([byName("[Manor] Carpet of a Forgotten King"), byName("Floor Carpet"), byName("Calpheon Artisanal Carpet")]);
		expect(sorted.map((r) => r.name)).toEqual(["Calpheon Artisanal Carpet", "[Manor] Carpet of a Forgotten King", "Floor Carpet"]);
	});
	it("crafted-at rows: matching houses first, then lowest level, then data order", () => {
		const carpet = byName("Multi-Patterned Carpet");
		const plain = craftedAtRows(carpet, workshops);
		expect(plain[0].level).toBe(3);
		expect(plain).toHaveLength(5);
		const mediah = craftedAtRows(carpet, workshops, f({ region: "Mediah" }));
		expect(mediah[0].workshop.region).toBe("Mediah");
		expect(mediah[0].matches).toBe(true);
		expect(mediah[2].matches).toBe(false);
	});
	it("counts only the workshops the filter lets through", () => {
		const two = [byName("Multi-Patterned Carpet"), byName("Floor Carpet")];
		expect(distinctWorkshopCount(two, workshops, f({ region: "Mediah" }))).toBe(2);
		expect(distinctWorkshopCount(two, workshops, f({ maxLevel: 3 }))).toBeLessThan(distinctWorkshopCount(two));
		expect(distinctWorkshopCount(two, workshops, f({ maxLevel: 1 }))).toBe(0);
	});
	it("counts distinct workshops", () => {
		expect(distinctWorkshopCount([byName("Multi-Patterned Carpet"), byName("Floor Carpet")])).toBe(7); // the two recipes share Heidel 5-3, Calpheon 2-3 and Valencia 15-5
	});
});

describe("kind filter", () => {
	const kinds = new Map<string, FurnitureKind>([
		[byName("Multi-Patterned Carpet").id, "carpet_floor"],
		[byName("Floor Carpet").id, "chair"],
	]);
	it("keeps only that kind; a recipe absent from the table is other", () => {
		const carpet = byName("Multi-Patterned Carpet");
		const floor = byName("Floor Carpet");
		const unlisted = { ...carpet, id: "not_in_the_table", name: "Unlisted" };
		const three = [carpet, floor, unlisted];
		expect(filterFurniture(three, workshops, f({ kind: "carpet_floor" }), kinds).map((r) => r.name)).toEqual([carpet.name]);
		expect(recipeKind(unlisted, kinds)).toBe("other");
		expect(filterFurniture(three, workshops, f({ kind: "other" }), kinds).map((r) => r.name)).toEqual(["Unlisted"]);
		expect(filterFurniture(three, workshops, f({}), kinds)).toHaveLength(3);
	});
	it("a kind count equals the list length once that kind is chosen", () => {
		const all = file.recipes;
		const base = f({ region: "Calpheon" });
		const { kinds: c } = furnitureMenuCounts(all, workshops, base, kinds);
		for (const k of FURNITURE_KINDS) expect(c.get(k)).toBe(filterFurniture(all, workshops, { ...base, kind: k }, kinds).length);
	});
	it("counts toward the active filters", () => {
		expect(isFurnitureFilterActive(f({ kind: "chair" }))).toBe(true);
		expect(activeFurnitureFilterCount(f({ kind: "chair" }))).toBe(1);
		expect(DEFAULT_FURNITURE_FILTER.kind).toBe("all");
	});
	it("every kind has an en and es name, and the chip labels exist", () => {
		const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../messages");
		for (const lang of ["en", "es"]) {
			const msgs = JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), "utf8"));
			for (const k of FURNITURE_KINDS) expect(msgs[`furniture_kind_${k}`], `${lang} ${k}`).toBeTruthy();
			expect(msgs.furniture_filter_kind).toBeTruthy();
			expect(msgs.furniture_filter_kind_all).toBeTruthy();
		}
	});
});

describe("specialtyKeyId", () => {
	it("turns every label in the data into a key suffix", () => {
		const ids = new Set(file.workshops!.filter((w) => w.label).map((w) => specialtyKeyId(w.label)));
		expect([...ids].sort()).toEqual(["arehaza", "ceramics", "duvencrune", "florin", "grana", "odraxxia", "tarif"]);
		expect(specialtyKeyId(undefined)).toBeNull();
	});
});
