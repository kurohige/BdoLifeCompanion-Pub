import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { METHOD_IDS } from "./processing-import";
import { buildRecipeIndex } from "./recipe-index";

// The shape of static/data/recipes/processing.json (written by scripts/import_processing.mjs).
// The file is game data: absent from the public repository, so the checks skip when it is missing.
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes/processing.json");
const present = fs.existsSync(file);

interface Rec {
	id: string;
	name: string;
	category: string;
	method: string;
	ingredients: { itemId: string; amount: number; alternatives?: unknown }[];
	outputAmount?: number;
	outputAmountMax?: number;
	byproducts?: { itemId: string; amount: number; amountMax?: number }[];
	primary?: boolean;
	meltsGear?: boolean;
	sourceId?: number;
}

describe.skipIf(!present)("processing.json", () => {
	const data = present ? JSON.parse(fs.readFileSync(file, "utf8")) : { recipes: [] };
	const recipes: Rec[] = data.recipes;

	it("is a processing recipe file with recipes", () => {
		expect(data.category).toBe("processing");
		expect(recipes.length).toBeGreaterThan(1000);
	});

	it("every id is unique and built from the method, never from a source id", () => {
		const ids = recipes.map((r) => r.id.toLowerCase());
		expect(new Set(ids).size).toBe(ids.length);
		for (const r of recipes) expect(r.id.startsWith(`${r.method}_`)).toBe(true);
	});

	it("every recipe has a known method, a name, inputs with positive whole amounts and no substitution groups", () => {
		for (const r of recipes) {
			expect(r.category).toBe("processing");
			expect(METHOD_IDS).toContain(r.method);
			expect(r.name.length).toBeGreaterThan(0);
			expect(r.ingredients.length).toBeGreaterThan(0);
			for (const i of r.ingredients) {
				expect(Number.isInteger(i.amount) && i.amount > 0).toBe(true);
				expect(i.alternatives).toBeUndefined();
			}
		}
	});

	it("sourceId is a number; outputAmount and outputAmountMax follow the yield rule", () => {
		// A recipe added by hand from the patch notes (scripts/processing-patch-overrides.json) has no source row.
		const patchFile = path.resolve(path.dirname(file), "../../../../scripts/processing-patch-overrides.json");
		const handAdded = new Set<string>(fs.existsSync(patchFile) ? (JSON.parse(fs.readFileSync(patchFile, "utf8")).add ?? []).map((a: { id: string }) => a.id) : []);
		for (const r of recipes) {
			if (handAdded.has(r.id)) expect(r.sourceId).toBeUndefined();
			else expect(typeof r.sourceId).toBe("number");
			if (r.outputAmount !== undefined) expect(Number.isInteger(r.outputAmount) && r.outputAmount >= 1).toBe(true);
			if (r.outputAmountMax !== undefined) {
				expect(r.outputAmount).toBeDefined();
				expect(r.outputAmountMax).toBeGreaterThan(r.outputAmount!);
			}
			for (const b of r.byproducts ?? []) {
				expect(b.amount).toBeGreaterThan(0);
				if (b.amountMax !== undefined) expect(b.amountMax).toBeGreaterThan(b.amount);
			}
		}
	});

	it("a result list the export states twice is shipped once; real repeats stay", () => {
		// Source rows 919-923 and 934-941; the Rice way (5767) is a row of its own, stated once as a plain x1.
		const juice = recipes.filter((r) => /^(Grain|Herbal) Juice$/.test(r.name) && r.sourceId !== 5767);
		expect(juice).toHaveLength(13);
		for (const r of juice) {
			expect(r.outputAmount).toBe(12);
			expect(r.byproducts).toMatchObject([{ itemId: `Concentrated ${r.name}`, amount: 4 }]);
		}
		expect(recipes.find((r) => r.sourceId === 2007)).toMatchObject({ name: "Splendid Helix Elixir", outputAmount: 10 });
		expect(recipes.find((r) => r.sourceId === 2007)?.byproducts).toBeUndefined();
		// Other ids (treasure maps) or other amounts (Trace of Nature 1 and 1~4) are not a repeat.
		expect(recipes.find((r) => r.sourceId === 4911)?.byproducts).toHaveLength(15);
		expect(recipes.find((r) => r.sourceId === 1993)?.byproducts).toHaveLength(3);
	});

	it("a byproduct keeps its range: Necklace of Good Deeds gives 7 to 15 Melted Platinum Shards", () => {
		const r = recipes.find((x) => x.sourceId === 2929);
		expect(r?.byproducts).toMatchObject([
			{ itemId: "Sharp Black Crystal Shard", amount: 1, amountMax: 2 },
			{ itemId: "Sharp Black Crystal Shard", amount: 2 },
			{ itemId: "Melted Platinum Shard", amount: 7, amountMax: 15 },
			{ itemId: "Polished Opal", amount: 1 },
		]);
	});

	it("meltsGear is only ever true, and Trace of Nature has gear recipes only (a plain material in the Planner)", () => {
		for (const r of recipes) expect(r.meltsGear === undefined || r.meltsGear === true).toBe(true);
		const trace = recipes.filter((r) => r.name === "Trace of Nature");
		expect(trace.length).toBeGreaterThan(0);
		expect(trace.every((r) => r.meltsGear === true)).toBe(true);
		const index = buildRecipeIndex([["processing", { recipes: recipes as never }]]);
		expect(index.get("trace of nature")).toBeUndefined();
		expect(index.get(trace[0].id.toLowerCase())).toBeDefined();
	});

	it("a name with both kinds of recipe defaults to a non-gear one", () => {
		const byName = new Map<string, Rec[]>();
		for (const r of recipes) byName.set(r.name.toLowerCase(), [...(byName.get(r.name.toLowerCase()) ?? []), r]);
		const mixed = [...byName.entries()].filter(([, l]) => l.some((r) => r.meltsGear) && l.some((r) => !r.meltsGear));
		expect(mixed.length).toBeGreaterThan(0);
		const index = buildRecipeIndex([["processing", { recipes: recipes as never }]]);
		for (const [key] of mixed) expect(index.get(key)?.recipe.meltsGear).not.toBe(true);
	});

	it("at most one recipe per output name is flagged primary", () => {
		const flagged = new Map<string, number>();
		for (const r of recipes) if (r.primary) flagged.set(r.name.toLowerCase(), (flagged.get(r.name.toLowerCase()) ?? 0) + 1);
		for (const n of flagged.values()) expect(n).toBe(1);
	});
});
