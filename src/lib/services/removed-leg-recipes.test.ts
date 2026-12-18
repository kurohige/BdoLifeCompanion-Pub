/**
 * Hard-boiled Gargoyle Leg and Stir-fried Gazelle Hind Leg were removed (owner, 2026-12-17): no game id,
 * retired. No recipe replaces them, so saved stock, favorites, plans, queue batches and log rows that
 * name them are left as they are, and the app has to cope with the recipe being absent.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { remapFavorites, remapInventory, remapPlans, remapQueue, renamedRecipeId, renamedRecipeName } from "./recipe-renames";

const cooking = JSON.parse(readFileSync(resolve(__dirname, "../../../static/data/recipes/cooking.json"), "utf8"));
const GONE = ["hard_boiled_gargoyle_leg", "stir_fried_gazelle_hind_leg"];

describe("removed leg recipes", () => {
	it("are not in the cooking data, and nothing uses the raw legs", () => {
		const text = JSON.stringify(cooking).toLowerCase();
		for (const id of GONE) expect(cooking.recipes.some((r: { id: string }) => r.id === id)).toBe(false);
		expect(text).not.toContain("gargoyle leg");
		expect(text).not.toContain("gazelle hind leg");
	});

	it("leave saved references untouched (no remap, nothing dropped)", () => {
		expect(GONE.map(renamedRecipeId)).toEqual(GONE);
		expect(renamedRecipeName("Hard-boiled Gargoyle Leg")).toBe("Hard-boiled Gargoyle Leg");
		expect(remapFavorites([...GONE, "beer"])).toEqual([...GONE, "beer"]);
		const queue = [{ recipeId: GONE[0], recipeName: "Hard-boiled Gargoyle Leg", quantity: 3 }];
		expect(remapQueue(queue)).toEqual(queue);
		const plans = [{ goalRecipeId: GONE[1], goalRecipeName: "Stir-fried Gazelle Hind Leg", completedSteps: [GONE[1]] }];
		expect(remapPlans(plans)).toEqual(plans);
	});

	it("keep the stock a user holds of the dishes", () => {
		const held = new Map([["hard-boiled gargoyle leg", 4], ["stir-fried gazelle hind leg", 2]]);
		const out = remapInventory(held, (n) => n);
		expect(out.moved).toBe(0);
		expect(out.inventory).toBe(held);
	});
});
