import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPatchOverrides, type ImportedRecipe, type PatchRecipe } from "./processing-import";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const processing = read("tauri-svelte/static/data/recipes/processing.json").recipes as ImportedRecipe[];
const patch = read("scripts/processing-patch-overrides.json") as { remove: string[]; outputAmount: Record<string, number>; add: PatchRecipe[] };

const rec = (id: string, extra: Partial<ImportedRecipe> = {}): ImportedRecipe => ({
	id,
	name: id,
	outputGameId: 0,
	sourceId: 0,
	category: "processing",
	method: "heating",
	ingredients: [{ itemId: "Iron Ore", amount: 1, gameId: 1 }],
	...extra,
});

describe("applyPatchOverrides", () => {
	it("removes, sets the yield and adds, without touching the input list", () => {
		const input = [rec("a"), rec("b", { outputAmount: 3 }), rec("c")];
		const r = applyPatchOverrides(input, { remove: ["a", "gone"], outputAmount: { c: 5, b: 1, nope: 2 }, add: [rec("d")] });
		expect(r.recipes.map((x) => x.id)).toEqual(["b", "c", "d"]);
		expect(r.recipes.find((x) => x.id === "c")?.outputAmount).toBe(5);
		expect(r.recipes.find((x) => x.id === "b")?.outputAmount).toBeUndefined(); // 1 is the default: not stored
		expect(r.removed).toEqual(["a"]);
		expect(r.removeMissing).toEqual(["gone"]);
		expect(r.amountMissing).toEqual(["nope"]);
		expect(r.added).toEqual(["d"]);
		expect(input).toHaveLength(3);
	});

	it("refuses an added id that is already taken and a yield that is not a whole number", () => {
		expect(() => applyPatchOverrides([rec("a")], { add: [rec("a")] })).toThrow();
		expect(() => applyPatchOverrides([rec("a")], { outputAmount: { a: 0 } })).toThrow();
		expect(() => applyPatchOverrides([rec("a")], { outputAmount: { a: 2.5 } })).toThrow();
	});
});

describe("processing.json after the patch corrections", () => {
	const byId = new Map(processing.map((r) => [r.id, r]));

	it("resolves Jar of Plenty in the item name index", () => {
		const itemIds = read("tauri-svelte/static/data/items/item-ids.json");
		expect(itemIds.ids["jar of plenty"]).toBe(821474);
		expect(itemIds.unresolved).not.toContain("jar of plenty");
	});

	it("re-applying the patch file changes nothing: the data already carries it", () => {
		const again = applyPatchOverrides(structuredClone(processing), { ...patch, add: [] });
		expect(again.removed).toEqual([]);
		expect(again.removeMissing.sort()).toEqual([...patch.remove].sort());
		expect(again.amountMissing).toEqual([]);
		// The added recipes are already there: adding them again is refused, never doubled.
		expect(() => applyPatchOverrides(structuredClone(processing), patch)).toThrow();
	});

	it("has none of the removed Apeiron recipes, but keeps the reverse and Causality ones", () => {
		for (const id of patch.remove) expect(byId.has(id), id).toBe(false);
		expect(processing.filter((r) => /^heating_twilight_of_the_end_[a-z]+$/.test(r.id))).toHaveLength(4);
		expect(processing.filter((r) => /^heating_causality_shardstone_[a-z]+$/.test(r.id))).toHaveLength(4);
	});

	it("gives 5 from the four Causality Shardstone conversions, and no other recipe changed by this", () => {
		const ids = Object.keys(patch.outputAmount);
		expect(ids).toHaveLength(4);
		for (const id of ids) {
			expect(byId.get(id)?.outputAmount, id).toBe(5);
			expect(byId.get(id)?.ingredients, id).toHaveLength(1);
		}
	});

	it("lists the two Jar of Plenty recipes as simple cooking, with ingredient ids and no invented output id", () => {
		const jars = processing.filter((r) => r.name === "Jar of Plenty");
		expect(jars).toHaveLength(2);
		for (const j of jars) {
			expect(j.method).toBe("simple-cooking");
			expect(j.outputGameId).toBeUndefined();
			expect(j.sourceId).toBeUndefined();
			expect(j.outputAmount).toBeUndefined();
			expect(j.ingredients).toHaveLength(5);
			for (const i of j.ingredients) expect(typeof i.gameId, i.itemId).toBe("number");
		}
		const feeds = jars.map((j) => j.ingredients[0]);
		expect(feeds.map((f) => f.amount).sort((a, b) => a - b)).toEqual([5000, 8000]);
		expect(new Set(jars.map((j) => j.id)).size).toBe(2);
	});

	it("keeps every recipe id unique", () => {
		expect(byId.size).toBe(processing.length);
	});
});
