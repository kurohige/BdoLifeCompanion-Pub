import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RecipeRepository } from "./recipe-repository";
import { calculateCanCraft } from "./recipe-stock";
import { searchMatch } from "./match-reason";
import { inventoryKey } from "./inventory-keys";
import type { Recipe, RecipeFile } from "../models/recipe";

const recipesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes");
const readFile = (name: string): RecipeFile => JSON.parse(fs.readFileSync(path.join(recipesDir, `${name}.json`), "utf8"));

/** fetch() answering from the files on disk; `missing` names return 404 (the public build). */
function stubFetch(missing: string[] = [], bodyFor: Record<string, string> = {}) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			const name = url.replace("/data/recipes/", "").replace(".json", "");
			if (missing.includes(name)) return { ok: false, statusText: "Not Found", json: async () => ({}) };
			if (bodyFor[name] !== undefined) return { ok: true, statusText: "OK", json: async () => JSON.parse(bodyFor[name]) };
			return { ok: true, statusText: "OK", json: async () => readFile(name) };
		}),
	);
}
afterEach(() => vi.unstubAllGlobals());

describe("RecipeRepository furniture", () => {
	it("builds the furniture catalog with its workshops table", async () => {
		stubFetch();
		const catalog = await new RecipeRepository().loadCategory("furniture");
		expect(catalog.recipes.length).toBe(772);
		expect(catalog.workshops.size).toBe(34);
		const r = catalog.recipes.find((x) => x.name === "Multi-Patterned Carpet");
		expect(r?.craftedAt?.length).toBe(5);
		for (const c of r!.craftedAt!) expect(catalog.workshops.has(c.workshop)).toBe(true);
	});

	it("loadAll returns five catalogs when furniture and processing are present", async () => {
		stubFetch();
		const all = await new RecipeRepository().loadAll();
		expect([...all.keys()].sort()).toEqual(["alchemy", "cooking", "draughts", "furniture", "processing"]);
	});

	it("loadAll still returns the other catalogs when the furniture file is missing", async () => {
		stubFetch(["furniture"]);
		const all = await new RecipeRepository().loadAll();
		expect([...all.keys()].sort()).toEqual(["alchemy", "cooking", "draughts", "processing"]);
	});

	it("loadAll still returns the other catalogs when the processing file is missing (public build)", async () => {
		stubFetch(["processing"]);
		const all = await new RecipeRepository().loadAll();
		expect([...all.keys()].sort()).toEqual(["alchemy", "cooking", "draughts", "furniture"]);
	});

	it("a processing recipe gets its icon from the output name, by the shared file-name rule", async () => {
		stubFetch([], {
			processing: JSON.stringify({
				version: 1,
				category: "processing",
				recipes: [{ id: "heating_melted_iron_shard", name: "Melted Iron Shard", category: "processing", method: "heating", ingredients: [{ itemId: "Iron Ore", amount: 5 }] }],
			}),
		});
		const catalog = await new RecipeRepository().loadCategory("processing");
		expect(catalog.recipes[0].image).toBe("items/Melted_Iron_Shard.png");
	});

	it("loadAll survives an empty placeholder and a non-JSON answer", async () => {
		stubFetch([], { furniture: JSON.stringify({ version: 1, category: "furniture", recipes: [] }) });
		expect((await new RecipeRepository().loadAll()).has("furniture")).toBe(false);
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (url.includes("furniture")) return { ok: true, statusText: "OK", json: async () => { throw new SyntaxError("<html>"); } };
				return { ok: true, statusText: "OK", json: async () => readFile(url.replace("/data/recipes/", "").replace(".json", "")) };
			}),
		);
		expect((await new RecipeRepository().loadAll()).size).toBe(4);
	});

	it("a missing other category still fails loudly", async () => {
		stubFetch(["cooking"]);
		await expect(new RecipeRepository().loadAll()).rejects.toThrow();
	});

	it("loads the kinds file next to the furniture catalog", async () => {
		stubFetch();
		const catalog = await new RecipeRepository().loadCategory("furniture");
		const kinds = JSON.parse(fs.readFileSync(path.join(recipesDir, "furniture-kinds.json"), "utf8")).kinds as Record<string, string>;
		const id = catalog.recipes[0].id;
		expect(catalog.kinds?.get(id)).toBe(kinds[id]);
	});

	it("a missing, non-JSON or invalid kinds file leaves the catalog loading with kinds null", async () => {
		stubFetch(["furniture-kinds"]);
		const missing = await new RecipeRepository().loadCategory("furniture");
		expect(missing.recipes.length).toBe(772);
		expect(missing.kinds).toBeNull();
		stubFetch([], { "furniture-kinds": JSON.stringify({ version: 1, kinds: { a: "chairs" } }) });
		expect((await new RecipeRepository().loadCategory("furniture")).kinds).toBeNull();
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (url.includes("furniture-kinds")) return { ok: true, statusText: "OK", json: async () => { throw new SyntaxError("<html>"); } };
				return { ok: true, statusText: "OK", json: async () => readFile("furniture") };
			}),
		);
		expect((await new RecipeRepository().loadCategory("furniture")).kinds).toBeNull();
	});

	it("keeps Bandless Coral Carpet's Flax Fabric and Flax Thread as separate materials", async () => {
		stubFetch();
		const catalog = await new RecipeRepository().loadCategory("furniture");
		const r = catalog.recipes.find((x) => x.name === "Bandless Coral Carpet");
		expect(r?.ingredients).toEqual([
			{ itemId: "Mystical Parchment", amount: 4 },
			{ itemId: "Flax Fabric", amount: 200 },
			{ itemId: "Trace of Nature", amount: 50 },
			{ itemId: "Flax Thread", amount: 30 },
			{ itemId: "Knitting Yarn", amount: 20 },
		]);
	});
});

describe("RecipeRepository alchemy", () => {
	it.each([
		["Sturdy Whale Tendon Elixir", 4],
		["Sturdy Whale Tendon Potion", 2],
	])("sums the repeated Sturdy Forest Tread slots for %s", async (name, amount) => {
		stubFetch();
		const catalog = await new RecipeRepository().loadCategory("alchemy");
		const r = catalog.recipes.find((x) => x.name === name);
		expect(r?.ingredients.filter((i) => i.itemId === "Sturdy Forest Tread")).toEqual([
			{ itemId: "Sturdy Forest Tread", amount },
		]);
	});
});

describe("calculateCanCraft on furniture", () => {
	const r: Recipe = {
		id: "f",
		name: "Test Table",
		category: "furniture",
		ingredients: [
			{ itemId: "Birch Plywood", amount: 2, alternatives: [{ itemId: "Maple Plywood", amount: 2 }] },
			{ itemId: "Log", amount: 12 },
		],
		craftedAt: [{ workshop: "w", level: 1 }],
	};
	it("counts the real recipe and lets an alternative cover a slot", () => {
		expect(calculateCanCraft(r, new Map([["birch plywood", 6], ["log", 36]]))).toBe(3);
		expect(calculateCanCraft(r, new Map([["maple plywood", 4], ["log", 36]]))).toBe(2);
		expect(calculateCanCraft(r, new Map([["log", 36]]))).toBe(0);
	});
});

describe("ingredient groups", () => {
	const idsFile = path.resolve(recipesDir, "../items/item-ids.json");
	const stubWithIds = (ids: () => unknown) =>
		vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
			ok: true, statusText: "OK",
			json: async () => (url.endsWith("item-ids.json") ? ids() : readFile(url.replace("/data/recipes/", "").replace(".json", ""))),
		})));
	const finds = (all: Map<string, { recipes: Recipe[] }>, q: string) =>
		all.get("cooking")!.recipes.filter((r) => searchMatch(r, q, (id) => id) !== null);

	it("finds every recipe with a group slot by any member of that group", async () => {
		const ids = JSON.parse(fs.readFileSync(idsFile, "utf8"));
		stubWithIds(() => ids);
		const all = await new RecipeRepository().loadAll();
		let slots = 0;
		for (const [key, group] of Object.entries(ids.groups as Record<string, { members: string[] }>)) {
			for (const catalog of all.values()) for (const recipe of catalog.recipes) {
				if (!recipe.ingredients.some((i) => inventoryKey(i.itemId) === key)) continue;
				slots++;
				for (const member of group.members) expect(searchMatch(recipe, member, (id) => id), `${recipe.name}: ${member}`).not.toBeNull();
			}
		}
		expect(slots).toBeGreaterThan(100);
		expect(finds(all, "beef").length).toBeGreaterThanOrEqual(16);
		const via = finds(all, "goat meat").map((r) => searchMatch(r, "goat meat", (id) => id)!.via);
		expect(new Set(via)).toEqual(new Set(["Goat Meat"]));
	});

	it("does not change stock: a member without a recipe rate still counts for nothing", async () => {
		stubWithIds(() => JSON.parse(fs.readFileSync(idsFile, "utf8")));
		const all = await new RecipeRepository().loadAll();
		const one: Recipe = { ...all.get("cooking")!.recipes[0], ingredients: [all.get("cooking")!.recipes.flatMap((r) => r.ingredients).find((i) => inventoryKey(i.itemId) === "meat")!] };
		expect(one.ingredients[0].groupMembers).toContain("Beef");
		expect(calculateCanCraft(one, new Map([["beef", 500]]))).toBe(0);
	});

	it("loads the recipes when the id file is missing or broken (public build)", async () => {
		for (const ids of [() => { throw new Error("not JSON"); }, () => ({}), () => null]) {
			stubWithIds(ids);
			expect((await new RecipeRepository().loadAll()).get("cooking")!.recipes.length).toBeGreaterThan(100);
		}
	});
});
