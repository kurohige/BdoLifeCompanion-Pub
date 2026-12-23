import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Recipe } from "../models/recipe";
import {
	buildItemIndex,
	directUsedInCount,
	gcd,
	imageCandidates,
	ingredientGroupsFor,
	obtainFor,
	replacementGroupsFor,
	replacementRowsFor,
	showDropsFor,
	usageFor,
	type CatalogInput,
	type UsageInput,
} from "./item-usage";

const r = (id: string, name: string, ingredients: Recipe["ingredients"], image?: string): Recipe => ({
	id,
	name,
	category: "cooking",
	image,
	ingredients,
});

function input(over: Partial<UsageInput> = {}): UsageInput {
	const cooking: CatalogInput = {
		category: "cooking",
		recipes: [
			r("beer", "Beer", [
				{
					itemId: "Starch",
					amount: 5,
					alternatives: [
						{ itemId: "Potato", amount: 5 },
						{ itemId: "Corn", amount: 5 },
					],
				},
				{ itemId: "Mineral Water", amount: 6 },
			], "items/Beer.png"),
			r("balenos", "Balenos Meal", [{ itemId: "Beer", amount: 2 }, { itemId: "Potato", amount: 3 }]),
			r("stew", "Potato Stew", [{ itemId: "Potato", amount: 5 }]),
		],
	};
	const draughts: CatalogInput = {
		category: "draughts",
		recipes: [
			r("tidal", "Tidal Draught", [
				{ itemId: "Fisher's Elixir", amount: 36, alternatives: [{ itemId: "Skilled Fisher's Elixir", amount: 12 }] },
			]),
			r("blue", "Blue Tidal Draught", [
				{ itemId: "Fisher's Elixir", amount: 72, alternatives: [{ itemId: "Skilled Fisher's Elixir", amount: 24 }] },
			]),
			r("odd", "Odd Draught", [
				{ itemId: "Fisher's Elixir", amount: 10, alternatives: [{ itemId: "Plain Elixir", amount: 10 }] },
			]),
		],
	};
	const alchemy: CatalogInput = {
		category: "alchemy",
		recipes: [
			r("fishers", "Fisher's Elixir", []),
			r("pudding", "Dark Pudding", [
				{ itemId: "Blood 2", amount: 7, alternatives: [{ itemId: "Waragon Blood", amount: 7 }, { itemId: "Deer Blood", amount: 7 }] },
			]),
		],
	};
	return {
		catalogs: [cooking, alchemy, draughts],
		groups: {
			starch: { label: "Starch", members: ["potato", "corn"] },
			"blood 2": { label: "Blood 2", members: ["waragon blood", "deer blood"] },
		},
		ids: { beer: 9213, potato: 7003 },
		gathering: {
			potato: { name: "Potato", image: "gathering/items/potato.png" },
			corn: { name: "Corn", image: "gathering/items/corn.png" },
		},
		grinding: {
			spots: [{ id: "waragon_nest", name: "Waragon Nest", image: "grinding/spots/waragon_nest.png", loot: ["waragon_blood", "black_stone"] }],
			items: {
				waragon_blood: { name: "Waragon Blood", image: "grinding/items/waragon_blood.png" },
				black_stone: { name: "Black Stone", image: "grinding/items/black_stone.png" },
			},
		},
		hunting: {
			spots: [{ id: "sheep", name: "Cliffside Mountain Sheep", loot: ["lamb"] }],
			items: { lamb: { name: "Lamb Meat" } },
		},
		...over,
	};
}

describe("used in", () => {
	const index = buildItemIndex(input());

	it("lists each recipe once with its amount, sorted by name", () => {
		const u = usageFor(index, "Potato");
		expect(u.usedIn.map((e) => [e.name, e.amount, e.asAlternativeFor ?? null])).toEqual([
			["Balenos Meal", 3, null],
			["Beer", 5, "Starch"],
			["Potato Stew", 5, null],
		]);
	});

	it("is looked up by the lowercased name", () => {
		expect(usageFor(index, "MINERAL WATER").usedIn.map((e) => e.name)).toEqual(["Beer"]);
	});

	it("counts only direct use for the recipe list's column, as usedInCounts always did", () => {
		expect(directUsedInCount(index, "Potato")).toBe(2);
		expect(directUsedInCount(index, "Beer")).toBe(1);
		expect(directUsedInCount(index, "Nothing")).toBe(0);
		expect(directUsedInCount(null, "Beer")).toBe(0);
	});

	it("gives a group the recipes that name it, with no substitute marker", () => {
		const g = usageFor(index, "Starch");
		expect(g.isGroup).toBe(true);
		expect(g.usedIn.map((e) => [e.name, e.asAlternativeFor ?? null])).toEqual([["Beer", null]]);
	});

	it("lets a direct use win over the same recipe's substitute entry", () => {
		const idx = buildItemIndex(
			input({
				catalogs: [
					{
						category: "cooking",
						recipes: [
							r("x", "X", [
								{ itemId: "Starch", amount: 1, alternatives: [{ itemId: "Potato", amount: 1 }] },
								{ itemId: "Potato", amount: 2 },
							]),
						],
					},
				],
			}),
		);
		expect(usageFor(idx, "Potato").usedIn).toHaveLength(1);
		expect(usageFor(idx, "Potato").usedIn[0].asAlternativeFor).toBeUndefined();
		expect(usageFor(idx, "Potato").usedIn[0].amount).toBe(2);
	});
});

describe("can be replaced by", () => {
	const index = buildItemIndex(input());

	it("reduces the ratio and groups it by name across recipes", () => {
		const f = usageFor(index, "Fisher's Elixir");
		expect(f.replaceableBy).toEqual([
			{ key: "plain elixir", name: "Plain Elixir", amount: 1, per: 1, recipes: 1 },
			{ key: "skilled fisher's elixir", name: "Skilled Fisher's Elixir", amount: 1, per: 3, recipes: 2 },
		]);
	});

	it("never lists a group's members as replacements of the group", () => {
		expect(usageFor(index, "Starch").replaceableBy).toEqual([]);
		expect(usageFor(index, "Blood 2").replaceableBy).toEqual([]);
	});

	it("keeps each ratio and count within one row for the same substitute", () => {
		const idx = buildItemIndex(
			input({
				catalogs: [
					{
						category: "draughts",
						recipes: [
							r("a", "A", [{ itemId: "Old", amount: 6, alternatives: [{ itemId: "New", amount: 2 }] }]),
							r("b", "B", [{ itemId: "Old", amount: 6, alternatives: [{ itemId: "New", amount: 6 }] }]),
							r("c", "C", [{ itemId: "Old", amount: 3, alternatives: [{ itemId: "NEW", amount: 1 }] }]),
						],
					},
				],
			}),
		);
		const rows = replacementRowsFor(usageFor(idx, "Old").replaceableBy);
		expect(rows.map(({ key, name, ratios }) => [key, name, ratios.map(({ amount, per, recipes }) => [amount, per, recipes])])).toEqual([
			["new", "New", [[1, 3, 2], [1, 1, 1]]],
		]);
	});

	it("reduces with gcd", () => {
		expect(gcd(12, 36)).toBe(12);
		expect(gcd(24, 72)).toBe(24);
		expect(gcd(5, 3)).toBe(1);
	});
});

describe("ingredient groups on recipe outputs", () => {
	it("takes each choice's amount from that slot, preferring explicit choices over suggestions", () => {
		const index = buildItemIndex(input({
			catalogs: [{ category: "cooking", recipes: [
				r("bread", "Bread", [
					{ itemId: "Starch", amount: 5, alternatives: [{ itemId: "Potato", amount: 2 }] },
					{ itemId: "Blood 2", amount: 3, alternatives: [{ itemId: "Deer Blood", amount: 0 }] },
					{ itemId: "Mineral Water", amount: 1 },
				]),
			] }],
		}));
		const groups = ingredientGroupsFor(index, usageFor(index, "Bread").madeBy);
		expect(groups.map(({ group, amount, choices }) => [group.label, amount, choices])).toEqual([
			["Starch", 5, [{ key: "potato", name: "Potato", amount: 2 }]],
			["Blood 2", 3, index.groups.get("blood 2")?.members],
		]);
		expect(groups[1].choices.every((choice) => choice.amount === undefined)).toBe(true);
		expect(ingredientGroupsFor(index, usageFor(index, "Mineral Water").madeBy)).toEqual([]);
	});
});

describe("group membership", () => {
	const index = buildItemIndex(input());

	it("points an item used only as a group member to its group", () => {
		const u = usageFor(index, "Waragon Blood");
		expect(u.replaceableBy).toEqual([]);
		expect(replacementGroupsFor(index, u).map((g) => g.label)).toEqual(["Blood 2"]);
	});

	it("gives the group its members, display-named from the data", () => {
		expect(index.groups.get("starch")?.members).toEqual([
			{ key: "potato", name: "Potato" },
			{ key: "corn", name: "Corn" },
		]);
	});

	it("does not point a group at itself", () => {
		expect(replacementGroupsFor(index, usageFor(index, "Starch"))).toEqual([]);
	});

	it("names a member no data mentions from its key", () => {
		const idx = buildItemIndex(input({ groups: { starch: { label: "Starch", members: ["sweet potato"] } } }));
		expect(idx.groups.get("starch")?.members).toEqual([{ key: "sweet potato", name: "Sweet Potato" }]);
	});
});

describe("drops at, how to obtain, panel rules", () => {
	const index = buildItemIndex(input());

	it("lists the grinding spots and the hunting spots an item drops at", () => {
		expect(usageFor(index, "Waragon Blood").dropsAt).toEqual([
			{ kind: "grinding", spotId: "waragon_nest", name: "Waragon Nest", image: "grinding/spots/waragon_nest.png" },
		]);
		expect(usageFor(index, "Lamb Meat").dropsAt.map((d) => [d.kind, d.spotId])).toEqual([["hunting", "sheep"]]);
	});

	it("falls back to the app's own data: crafted in a category, or gathered", () => {
		const beer = obtainFor(usageFor(index, "Beer"));
		expect(beer).toMatchObject({ kind: "recipe", category: "cooking" });
		expect(obtainFor(usageFor(index, "Corn"))).toEqual({ kind: "gathered" });
		expect(obtainFor(usageFor(index, "Black Stone"))).toBeNull();
		expect(obtainFor(usageFor(index, "Starch"))).toBeNull();
	});

	it("leaves Drops at out for crafted items and groups, keeps it for gathered items and loot", () => {
		expect(showDropsFor(usageFor(index, "Beer"))).toBe(false);
		expect(showDropsFor(usageFor(index, "Starch"))).toBe(false);
		expect(showDropsFor(usageFor(index, "Corn"))).toBe(true);
		expect(showDropsFor(usageFor(index, "Black Stone"))).toBe(true);
		expect(showDropsFor(usageFor(index, "Unknown Thing"))).toBe(true);
	});

	it("answers for a name the data never mentions, and for no index at all", () => {
		const u = usageFor(index, "Zzz");
		expect(u).toMatchObject({ key: "zzz", name: "Zzz", usedIn: [], replaceableBy: [], dropsAt: [], gathered: false });
		expect(usageFor(null, "Beer").usedIn).toEqual([]);
	});
});

describe("icons", () => {
	it("tries the recipe's icon, then the catalog's, then gathering, grinding and hunting", () => {
		const idx = buildItemIndex(
			input({
				catalogs: [
					{
						category: "cooking",
						recipes: [r("b", "Beer", [{ itemId: "Potato", amount: 1 }], "items/Beer.png")],
						itemsById: new Map([
							["potato", { name: "Potato", image: "items/Potato.png" }],
							["beer", { name: "Beer", image: "items/beer_guess.png" }],
						]),
					},
				],
			}),
		);
		expect(imageCandidates(idx, "Beer")).toEqual(["items/Beer.png", "items/beer_guess.png"]);
		expect(imageCandidates(idx, "Potato")).toEqual(["items/Potato.png", "gathering/items/potato.png"]);
		// Corn exists only under gathering/.
		expect(imageCandidates(idx, "Corn")).toEqual(["gathering/items/corn.png"]);
		expect(imageCandidates(idx, "Waragon Blood")).toEqual(["grinding/items/waragon_blood.png"]);
		expect(imageCandidates(idx, "Nothing")).toEqual([]);
		expect(imageCandidates(null, "Beer")).toEqual([]);
	});
});

describe("the real recipe data", () => {
	const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
	const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(dataDir, rel), "utf8"));
	const ids = readJson("items/item-ids.json");
	const catalogs: CatalogInput[] = ["cooking", "alchemy", "draughts"].map((category) => ({
		category,
		recipes: readJson(`recipes/${category}.json`).recipes,
	}));
	const toMap = (o: Record<string, { name: string; image?: string }>) => o;
	const index = buildItemIndex({
		catalogs,
		groups: ids.groups,
		ids: ids.ids,
		gathering: toMap(readJson("gathering/gathering-items.json").items),
		grinding: readJson("grinding/grindspots.json"),
		hunting: readJson("hunting/huntingspots.json"),
	});

	it("shows one Purified Water row with all five real ratios and their recipe counts", () => {
		const rows = replacementRowsFor(usageFor(index, "Mineral Water").replaceableBy);
		const water = rows.filter((row) => row.key === "purified water");
		expect(water).toHaveLength(1);
		expect(water[0].ratios.map(({ amount, per, recipes }) => [amount, per, recipes])).toEqual([
			[1, 3, 3], [2, 5, 1], [3, 7, 1], [1, 2, 10], [1, 1, 1],
		]);
	});

	it("matches the old usedInCounts for every recipe output", () => {
		const old = new Map<string, number>();
		for (const c of catalogs) for (const rec of c.recipes) for (const ing of rec.ingredients) {
			const k = ing.itemId.toLowerCase();
			old.set(k, (old.get(k) ?? 0) + 1);
		}
		const diffs: string[] = [];
		for (const c of catalogs) for (const rec of c.recipes) {
			const want = old.get(rec.name.toLowerCase()) ?? 0;
			const got = directUsedInCount(index, rec.name);
			if (want !== got) diffs.push(`${rec.name}: ${want} vs ${got}`);
		}
		expect(diffs).toEqual([]);
	});

	it("explains Beer: Starch is a group of five, Potato is a substitute for it", () => {
		const beer = usageFor(index, "Beer");
		expect(beer.madeBy?.category).toBe("cooking");
		expect(index.groups.get("starch")?.members.map((m) => m.name)).toEqual(["Potato", "Corn", "Barley", "Sweet Potato", "Wheat"]);
		const [starch] = ingredientGroupsFor(index, beer.madeBy);
		expect(starch.amount).toBe(5);
		expect(starch.choices.map(({ name, amount }) => [name, amount])).toEqual([
			["Potato", 5], ["Corn", 5], ["Barley", 5], ["Sweet Potato", 5], ["Wheat", 5],
		]);
		const potato = usageFor(index, "Potato");
		expect(potato.usedIn.find((e) => e.name === "Beer")?.asAlternativeFor).toBe("Starch");
		expect(potato.gathered).toBe(true);
		expect(imageCandidates(index, "Corn")).toContain("gathering/items/corn.png");
	});

	it("keeps Mineral Water out of 'crafted', with a usage count, and Waragon Blood as a Blood 2 drop", () => {
		expect(usageFor(index, "Mineral Water").usedIn.length).toBeGreaterThan(40);
		const w = usageFor(index, "Waragon Blood");
		expect(w.memberOf).toContain("blood 2");
		expect(w.dropsAt.length).toBeGreaterThan(0);
		expect(w.usedIn.every((e) => e.asAlternativeFor === "Blood 2")).toBe(true);
	});

	it("uses the potion's explicit acquisition text over the generic gathering label", () => {
		const potion = usageFor(index, "MP Potion (Small)");
		expect(obtainFor(potion)).toEqual({ kind: "gathered" });
		for (const lang of ["en", "es"]) {
			const obtain = readJson(`items/text.${lang}.json`)[520].obtain;
			expect(obtain).toBeTruthy();
			expect(obtainFor(potion, obtain)).toBeNull();
		}
		expect(imageCandidates(index, potion.name)).toContain("gathering/items/mp_potion_small.png");
		expect(obtainFor(usageFor(index, "Potato"), "Example obtain text")).toEqual({ kind: "gathered" });
	});

	it("never produces a ratio with a zero side, or a group among its own replacements", () => {
		for (const u of index.usage.values()) {
			for (const rep of u.replaceableBy) {
				expect(rep.amount).toBeGreaterThan(0);
				expect(rep.per).toBeGreaterThan(0);
			}
			if (u.isGroup) expect(u.replaceableBy).toEqual([]);
		}
	});
});
