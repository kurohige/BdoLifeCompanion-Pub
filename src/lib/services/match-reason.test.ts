import { describe, it, expect } from "vitest";
import { ingredientMatchReason, searchMatch } from "./match-reason";

const names: Record<string, string> = { beer: "Beer", sugar: "Sugar", wheat: "Wheat" };
const nameOf = (id: string) => names[id] ?? id;
const recipe = {
	name: "Fruit Wine",
	tags: ["drink"],
	effect: "Max Stamina +50",
	ingredients: [{ itemId: "sugar" }, { itemId: "beer" }],
};

describe("ingredientMatchReason", () => {
	it("names the ingredient that matched", () => {
		expect(ingredientMatchReason(recipe, "beer", nameOf)).toBe("Beer");
		expect(ingredientMatchReason(recipe, "  BEE ", nameOf)).toBe("Beer");
	});
	it("returns the first matching ingredient", () => {
		expect(ingredientMatchReason(recipe, "e", nameOf)).toBeNull(); // "e" is in the name: no reason
		expect(ingredientMatchReason({ ...recipe, name: "X", tags: [], effect: "" }, "e", nameOf)).toBe("Beer");
	});
	it("gives no reason when the name matched, even if an ingredient also does", () => {
		expect(ingredientMatchReason({ ...recipe, name: "Beer Soup" }, "beer", nameOf)).toBeNull();
	});
	it("gives no reason when a tag or the effect matched", () => {
		expect(ingredientMatchReason({ ...recipe, tags: ["beer"] }, "beer", nameOf)).toBeNull();
		expect(ingredientMatchReason({ ...recipe, effect: "Beer buff" }, "beer", nameOf)).toBeNull();
	});
	it("gives no reason for an empty query or no match", () => {
		expect(ingredientMatchReason(recipe, "  ", nameOf)).toBeNull();
		expect(ingredientMatchReason(recipe, "zzz", nameOf)).toBeNull();
	});
	it("names an alternative a slot accepts", () => {
		const r = { ...recipe, ingredients: [{ itemId: "sugar", alternatives: [{ itemId: "beer" }] }] };
		expect(ingredientMatchReason(r, "beer", nameOf)).toBe("Beer");
	});
	it("prefers a main ingredient over an earlier slot's alternative", () => {
		const r = {
			...recipe,
			ingredients: [{ itemId: "sugar", alternatives: [{ itemId: "beer" }] }, { itemId: "beer" }],
		};
		expect(ingredientMatchReason(r, "beer", nameOf)).toBe("Beer");
		const r2 = { ...recipe, ingredients: [{ itemId: "wheat", alternatives: [{ itemId: "sugar" }] }, { itemId: "sugar" }] };
		expect(searchMatch(r2, "sug", nameOf)).toEqual({ via: "Sugar" });
	});
	it("gives no reason for an alternative when the name matched", () => {
		const r = { ...recipe, name: "Beer Soup", ingredients: [{ itemId: "sugar", alternatives: [{ itemId: "beer" }] }] };
		expect(ingredientMatchReason(r, "beer", nameOf)).toBeNull();
	});
});

describe("searchMatch", () => {
	it("agrees with the reason: match iff name/tag/effect/main/alternative", () => {
		const r = { ...recipe, ingredients: [{ itemId: "sugar", alternatives: [{ itemId: "wheat" }] }] };
		expect(searchMatch(r, "wheat", nameOf)).toEqual({ via: "Wheat" });
		expect(searchMatch(r, "fruit", nameOf)).toEqual({ via: null });
		expect(searchMatch(r, "zzz", nameOf)).toBeNull();
	});
});

describe("an ingredient group (Meat, Flour) in a slot", () => {
	const dish = (...ingredients: { itemId: string; groupMembers?: string[] }[]) => ({ name: "Dish", ingredients });

	it("matches a member and names it", () => {
		expect(searchMatch(dish({ itemId: "Meat", groupMembers: ["Beef", "Pork"] }), "beef", nameOf)).toEqual({ via: "Beef", group: true });
	});

	it("names the slot itself first, then a listed item of a later slot", () => {
		const meat = { itemId: "Meat", groupMembers: ["Goat Meat"] };
		expect(searchMatch(dish(meat), "meat", nameOf)).toEqual({ via: "Meat" });
		expect(searchMatch(dish(meat, { itemId: "Goat Meat Pie" }), "goat", nameOf)).toEqual({ via: "Goat Meat Pie" });
	});
});
