import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { goalListKey, goalListTyped, rankGoalRecipes, type GoalListState } from "./goal-search";
import type { MatchSubject } from "./match-reason";

const names: Record<string, string> = { beer: "Beer", sugar: "Sugar", ox_blood: "Ox Blood" };
const nameOf = (_c: string, id: string) => names[id] ?? id;
const ing = (itemId: string, alts: string[] = []) => ({ itemId, alternatives: alts.map((a) => ({ itemId: a })) });
const r = (name: string, extra: Record<string, unknown> = {}) => ({
	recipe: { name, ingredients: [ing("sugar")], ...extra } as MatchSubject,
	category: "cooking",
});

describe("rankGoalRecipes", () => {
	it("ranks an exact output ahead of other names starting with the query", () => {
		const out = rankGoalRecipes([r("Beer Soup"), r("Beer")], "beer", nameOf, 1);
		expect(out.map((h) => h.recipe.name)).toEqual(["Beer"]);
	});

	it("returns nothing for an empty query and trims the query", () => {
		expect(rankGoalRecipes([r("Beer")], "   ", nameOf)).toEqual([]);
		expect(rankGoalRecipes([r("Beer")], "  beer ", nameOf).map((h) => h.recipe.name)).toEqual(["Beer"]);
	});
	it("orders: starts with, name contains, tag or effect, ingredient", () => {
		const entries = [
			r("A Uses It", { ingredients: [ing("beer")] }),
			r("B Tagged", { tags: ["beer"] }),
			r("C Strong Beer"),
			r("Beer Soup"),
			r("E Effect", { effect: "Beer buff" }),
		];
		const out = rankGoalRecipes(entries, "beer", nameOf);
		expect(out.map((h) => h.recipe.name)).toEqual(["Beer Soup", "C Strong Beer", "B Tagged", "E Effect", "A Uses It"]);
	});
	it("finds a recipe through an alternative and reports it", () => {
		const out = rankGoalRecipes([r("Dish", { ingredients: [ing("sugar", ["ox_blood"])] })], "ox", nameOf);
		expect(out).toHaveLength(1);
		expect(out[0].via).toBe("Ox Blood");
	});
	it("never pushes a recipe named by the query out of the cut list", () => {
		const many = Array.from({ length: 40 }, (_, i) => r(`A${String(i).padStart(2, "0")} Maker`, { ingredients: [ing("beer")] }));
		const out = rankGoalRecipes([...many, r("Zed Beer")], "beer", nameOf, 15);
		expect(out).toHaveLength(15);
		expect(out[0].recipe.name).toBe("Zed Beer");
		expect(out[0].via).toBeNull();
	});

	it("skips ingredient lookups when literal names fill the limit", () => {
		const first = r("Beer");
		const second = r("Beer");
		const lookup = vi.fn(nameOf);
		const out = rankGoalRecipes([r("Dish"), r("Beer Soup"), first, second], "beer", lookup, 2);

		expect(out.map((hit) => hit.recipe)).toEqual([first.recipe, second.recipe]);
		expect(out[0].recipe).toBe(first.recipe);
		expect(out[1].recipe).toBe(second.recipe);
		expect(lookup).not.toHaveBeenCalled();
	});

	it("retains output aliases in tag order and reports a renamed alternative by its current name", () => {
		const ingredient = r("Dish", { ingredients: [ing("sugar", ["oil"])] });
		const alias = r("Great Ocean Oil");
		const tag = r("Tagged", { tags: ["Blue Whale Oil"] });
		const literal = r("A Blue Whale Oil Recipe");
		const lookup = (category: string, id: string) => id === "oil" ? "Great Ocean Oil" : nameOf(category, id);

		const out = rankGoalRecipes([ingredient, alias, tag, literal], "blue whale oil", lookup, 4);
		expect(out.map((hit) => [hit.recipe.name, hit.via])).toEqual([
			[literal.recipe.name, null], [alias.recipe.name, null], [tag.recipe.name, null], [ingredient.recipe.name, "Great Ocean Oil"],
		]);
	});
});

describe("goal dropdown: typing and keys", () => {
	const recipesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/recipes");
	const all = ["cooking", "alchemy", "draughts", "furniture"]
		.flatMap((category) =>
			(JSON.parse(fs.readFileSync(path.join(recipesDir, `${category}.json`), "utf8")).recipes as MatchSubject[]).map((recipe) => ({ recipe, category })),
		)
		.sort((a, b) => a.recipe.name.localeCompare(b.recipe.name));

	/** The search box as the Planner wires it: text events and key events against the ranked rows. */
	function box() {
		let text = "";
		let state: GoalListState = { open: true, index: 0 };
		const rows = () => (text.trim().length >= 2 ? rankGoalRecipes(all, text, (_c, id) => id, 15) : []);
		return {
			type(more: string) {
				text += more;
				state = goalListTyped();
			},
			press(key: string): string | undefined {
				const hit = goalListKey(state, key, rows().length);
				if (hit) state = hit.state;
				return hit?.pick === undefined ? undefined : rows()[hit.pick].recipe.name;
			},
			state: () => state,
			top: () => rows()[0].recipe.name,
		};
	}

	it("Enter plans the top row after more typing, not the row highlighted before", () => {
		const b = box();
		b.type("oil of");
		b.press("ArrowDown");
		b.press("ArrowDown");
		expect(b.state().index).toBe(2);
		b.type(" s");
		expect(b.top()).toBe("Oil of Storms");
		expect(b.press("Enter")).toBe("Oil of Storms");
	});
	it("typing after Escape opens the list again, on the first row", () => {
		const b = box();
		b.type("oil of");
		b.press("ArrowDown");
		b.press("Escape");
		expect(b.state().open).toBe(false);
		expect(b.press("Enter")).toBeUndefined();
		b.type(" s");
		expect(b.state()).toEqual({ open: true, index: 0 });
	});
	it("arrows, Home and End stay inside the list; an arrow opens a closed list without moving", () => {
		const s = { open: true, index: 1 };
		expect(goalListKey(s, "ArrowDown", 2)?.state.index).toBe(1);
		expect(goalListKey({ ...s, index: 0 }, "ArrowUp", 2)?.state.index).toBe(0);
		expect(goalListKey(s, "Home", 5)?.state.index).toBe(0);
		expect(goalListKey(s, "End", 5)?.state.index).toBe(4);
		expect(goalListKey({ open: false, index: 1 }, "ArrowDown", 5)?.state).toEqual({ open: true, index: 1 });
	});
	it("leaves other keys, and an empty list, to the box", () => {
		expect(goalListKey({ open: true, index: 0 }, "a", 5)).toBeNull();
		expect(goalListKey({ open: true, index: 0 }, "Enter", 0)).toBeNull();
	});

	it("leaves composition keys and modified caret shortcuts to the input", () => {
		const state = { open: true, index: 1 };
		expect(goalListKey(state, "Enter", 5, { isComposing: true })).toBeNull();
		expect(goalListKey(state, "Enter", 5, { keyCode: 229 })).toBeNull();
		expect(goalListKey(state, "ArrowDown", 5, { isComposing: true })).toBeNull();
		expect(goalListKey(state, "Home", 5, { shiftKey: true })).toBeNull();
		expect(goalListKey(state, "End", 5, { ctrlKey: true })).toBeNull();
		expect(goalListKey(state, "ArrowUp", 5, { altKey: true })).toBeNull();
		expect(goalListKey(state, "ArrowDown", 5, { metaKey: true })).toBeNull();
		expect(goalListKey(state, "Enter", 5, {})?.pick).toBe(1);
	});
});

describe("rankGoalRecipes with an ingredient group", () => {
	it("keeps recipes that list the item itself ahead of those that take any of its group", () => {
		const any = r("Any Meat Stew", { ingredients: [{ itemId: "Meat", groupMembers: ["Beef"] }] });
		const own = r("Roast", { ingredients: [ing("Beef")] });
		expect(rankGoalRecipes([any, own], "beef", nameOf).map((h) => [h.recipe.name, h.via])).toEqual([["Roast", "Beef"], ["Any Meat Stew", "Beef"]]);
		expect(rankGoalRecipes([any, own], "beef", nameOf, 1).map((h) => h.recipe.name)).toEqual(["Roast"]);
	});
});
