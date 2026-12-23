import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RecipeRepository } from "./recipe-repository";
import { calculateCanCraft } from "./recipe-stock";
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
