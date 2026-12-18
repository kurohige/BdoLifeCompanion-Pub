import { describe, it, expect } from "vitest";
import { buildItemIndex, isDesignItem, isPermitItem, obtainFor, usageFor } from "./item-usage";
import type { Recipe } from "../models/recipe";

const bookshelf: Recipe = {
	id: "manor_olvian_bookshelf",
	name: "[Manor] Olvian Bookshelf",
	category: "furniture",
	ingredients: [
		{ itemId: "Design: Olvian Bookshelf", amount: 1 },
		{ itemId: "Mystical Parchment", amount: 3 },
		{ itemId: "Log", amount: 12 },
	],
	craftedAt: [{ workshop: "w", level: 5 }],
};

const index = buildItemIndex({
	catalogs: [{ category: "furniture", recipes: [bookshelf] }],
	groups: {},
	ids: { "mystical parchment": 820901, log: 4001 },
	kinds: { "design: olvian bookshelf": "design" },
});

describe("furniture item kinds", () => {
	it("marks a design from the kinds table, by name", () => {
		expect(isDesignItem(index, "Design: Olvian Bookshelf")).toBe(true);
		expect(isDesignItem(index, "design: olvian bookshelf")).toBe(true);
		expect(isDesignItem(index, "Log")).toBe(false);
		expect(isDesignItem(null, "Log")).toBe(false);
	});
	it("finds the permit by its game id, not its name alone", () => {
		expect(isPermitItem(index, "Mystical Parchment")).toBe(true);
		expect(isPermitItem(index, "Log")).toBe(false);
	});
	it("a furniture output is 'crafted in' the furniture category", () => {
		const o = obtainFor(usageFor(index, "[Manor] Olvian Bookshelf"));
		expect(o).toMatchObject({ kind: "recipe", category: "furniture" });
	});
	it("a design and the permit have no recipe and no gathering: nothing from obtainFor", () => {
		expect(obtainFor(usageFor(index, "Design: Olvian Bookshelf"))).toBeNull();
		expect(obtainFor(usageFor(index, "Mystical Parchment"))).toBeNull();
	});
});
