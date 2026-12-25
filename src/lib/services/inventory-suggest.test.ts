import { describe, it, expect } from "vitest";
import { collectInventoryItems, filterInventoryRows, suggestForText } from "./inventory-suggest";
import { getHeldQuantity, inventoryKey } from "./inventory-keys";

const names: Record<string, string> = { SUGAR: "Sugar", Ox_Blood: "Ox Blood", strawberry: "Strawberry" };
const catalog = {
	recipes: [
		{ ingredients: [{ itemId: "SUGAR", alternatives: [{ itemId: "Ox_Blood" }, { itemId: "strawberry" }] }] },
		{ ingredients: [{ itemId: "SUGAR" }] },
	],
	itemFor: (id: string) => ({ name: names[id] ?? id }),
};

describe("collectInventoryItems", () => {
	it("keeps a unique selection key when a product shares an ingredient id but has another label", () => {
		const out = collectInventoryItems([{ category: "alchemy", itemFor: () => ({ name: "Red-spotted Amanita" }),
			recipes: [{ name: "Red Spotted Amanita", ingredients: [{ itemId: "red spotted amanita" }] }] }]);
		expect(out).toEqual([{ id: "red spotted amanita", name: "Red-spotted Amanita", kind: "ingredient" }]);
	});
	it("lists main ingredients and alternatives once, sorted by name", () => {
		const out = collectInventoryItems([catalog]);
		expect(out.map((i) => i.name)).toEqual(["Ox Blood", "Strawberry", "Sugar"]);
	});
	it("saves under the key Crafting and the Planner read", () => {
		const alt = collectInventoryItems([catalog]).find((i) => i.name === "Ox Blood")!;
		// What the add box stores: setInventoryQuantity(id) -> inventoryKey(id).
		const stock = new Map<string, number>([[inventoryKey(alt.id), 7]]);
		// What the readers look up: the alternative's itemId from the recipe.
		expect(getHeldQuantity("Ox_Blood", stock)).toBe(7);
	});
});

const cooking = {
	category: "cooking",
	recipes: [
		{ name: "Sugar", ingredients: [{ itemId: "Ox_Blood" }] },
		{ name: "Aloe Cookie", ingredients: [{ itemId: "SUGAR" }] },
		{ name: "Ox Blood", ingredients: [] },
	],
	itemFor: (id: string) => ({ name: names[id] ?? id }),
};
const processing = {
	category: "processing",
	recipes: [{ name: "Powder", ingredients: [{ itemId: "SUGAR" }] }],
	itemFor: (id: string) => ({ name: names[id] ?? id }),
};

describe("finished products", () => {
	const out = collectInventoryItems([catalog, cooking, processing]);
	it("lists products after ingredients, once, and skips Processing", () => {
		expect(out.map((i) => `${i.kind}:${i.name}`)).toEqual([
			"ingredient:Ox Blood",
			"ingredient:Strawberry",
			"ingredient:Sugar",
			"product:Aloe Cookie",
		]);
	});
	it("a product is saved under its name key, which getHeldQuantity reads by recipe name", () => {
		const cookie = out.find((i) => i.name === "Aloe Cookie")!;
		expect(cookie.id).toBe(inventoryKey("Aloe Cookie"));
		const stock = new Map<string, number>([[inventoryKey(cookie.id), 4]]);
		expect(getHeldQuantity("Aloe Cookie", stock)).toBe(4);
	});
});

describe("suggestForText", () => {
	const items = [
		...Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, name: `Cookie Dough ${i}`, kind: "ingredient" as const })),
		{ id: "cookie", name: "Cookie", kind: "product" as const },
		{ id: "cookie cake", name: "Cookie Cake", kind: "product" as const },
	];
	it("puts an exact name first even past the cut", () => {
		const r = suggestForText(items, "  cOOkie ");
		expect(r[0].id).toBe("cookie");
		expect(r).toHaveLength(8);
	});
	it("otherwise keeps ingredients before products", () => {
		const r = suggestForText(items, "cookie c", 20);
		expect(r.map((i) => i.id).slice(-1)).toEqual(["cookie cake"]);
	});
	it("returns nothing for blank text", () => {
		expect(suggestForText(items, "  ")).toEqual([]);
	});
});

describe("filterInventoryRows", () => {
	const rows = [{ itemId: "beer" }, { itemId: "red_spotted_amanita" }, { itemId: "trace of nature" }];
	const shown: Record<string, string> = { beer: "Beer", red_spotted_amanita: "Red-spotted Amanita", "trace of nature": "Trace of Nature" };
	const find = (text: string) => filterInventoryRows(rows, text, (id) => shown[id]).map((r) => r.itemId);
	it("matches the shown name", () => {
		expect(find("Red-spotted")).toEqual(["red_spotted_amanita"]);
	});
	it("still matches the key", () => {
		expect(find("red_spotted")).toEqual(["red_spotted_amanita"]);
	});
	it("trims the text", () => {
		expect(find("  beer ")).toEqual(["beer"]);
	});
	it("keeps every row, in order, for blank text", () => {
		expect(find("   ")).toEqual(rows.map((r) => r.itemId));
	});
});

describe("collectInventoryItems with an ingredient group", () => {
	it("offers the members too, once, and never renames a listed item", () => {
		const out = collectInventoryItems([{ category: "cooking", itemFor: (id: string) => ({ name: id }),
			recipes: [{ name: "Stew", ingredients: [{ itemId: "Meat", groupMembers: ["Beef", "Goat Meat"] }] }, { name: "Roast", ingredients: [{ itemId: "Beef" }] }] }]);
		expect(out.filter((i) => i.kind === "ingredient")).toEqual([
			{ id: "beef", name: "Beef", kind: "ingredient" },
			{ id: "goat meat", name: "Goat Meat", kind: "ingredient" },
			{ id: "meat", name: "Meat", kind: "ingredient" },
		]);
	});
});
