import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	buildItemKeys,
	findInventoryKey,
	getHeldQuantity,
	inventoryKey,
	itemDisplayName,
	migrateItemKeys,
	resolveItemKey,
	stockKey,
} from "./inventory-keys";

const migrate = (inv: Map<string, number>, items: Array<{ id?: string; name: string }>) =>
	migrateItemKeys(inv, buildItemKeys(items), (n) => n);

const recipes = [
	{ id: "aloe_cookie", name: "Aloe Cookie" },
	{ id: "ahkrad_crystal", name: "Ah'krad Crystal" },
	{ id: "salt", name: "Salt" },
];

describe("migrateItemKeys", () => {
	it("moves an id-only key onto the name key", () => {
		const inv = new Map([["aloe_cookie", 5]]);
		const { inventory, moved } = migrate(inv, recipes);
		expect(moved).toBe(1);
		expect(inventory.get("aloe cookie")).toBe(5);
		expect(inventory.has("aloe_cookie")).toBe(false);
	});

	it("adds onto an existing name key when both are present", () => {
		const inv = new Map([
			["ahkrad_crystal", 2],
			["ah'krad crystal", 3],
		]);
		const { inventory } = migrate(inv, recipes);
		expect(inventory.get("ah'krad crystal")).toBe(5);
		expect(inventory.has("ahkrad_crystal")).toBe(false);
	});

	it("leaves unknown keys and same-key recipes untouched", () => {
		const inv = new Map([
			["black_stone", 7],
			["salt", 4],
			["some_custom_item", 1],
		]);
		const { inventory, moved } = migrate(inv, recipes);
		expect(moved).toBe(0);
		expect(inventory).toBe(inv);
		expect([...inventory.entries()]).toEqual([...inv.entries()]);
	});

	it("is a no-op on the second run", () => {
		const inv = new Map([
			["aloe_cookie", 5],
			["black_stone", 7],
		]);
		const first = migrate(inv, recipes);
		const second = migrate(first.inventory, recipes);
		expect(second.moved).toBe(0);
		expect(second.inventory).toBe(first.inventory);
		expect(second.inventory.get("aloe cookie")).toBe(5);
		expect(second.inventory.get("black_stone")).toBe(7);
	});

	it("does not mutate the input map", () => {
		const inv = new Map([["aloe_cookie", 5]]);
		migrate(inv, recipes);
		expect(inv.get("aloe_cookie")).toBe(5);
	});

	it("skips an id that is another recipe's name key", () => {
		const r = [
			{ id: "a", name: "Alpha" },
			{ id: "alpha", name: "Beta" },
		];
		const inv = new Map([["alpha", 3]]);
		expect(migrate(inv, r).moved).toBe(0);
	});
});

describe("resolveItemKey", () => {
	const keys = buildItemKeys([
		{ id: "fishers_elixir", name: "[Party] Fisher's Elixir" },
		{ name: "Fisher's Elixir" },
		{ id: "hard_boiled_egg", name: "Hard-boiled Egg" },
		{ id: "golden_herb_102", name: "102 Year Old Golden Herb" },
		{ id: "map", name: "Archaeologist's Map" },
		{ name: "Nymphamaré's Song" },
	]);

	it("finds the item's name key from an id, a punctuation-free name or the name itself", () => {
		for (const form of ["hard_boiled_egg", "Hard_Boiled_Egg", "hard boiled egg", "Hard-boiled Egg"]) {
			expect(resolveItemKey(form, keys), form).toBe("hard-boiled egg");
		}
		expect(resolveItemKey("golden_herb_102", keys)).toBe("102 year old golden herb");
		expect(resolveItemKey("nymphamares_song", keys)).toBe("nymphamaré's song");
		expect(resolveItemKey("hp_potion_small", keys)).toBe("hp potion (small)");
		expect(resolveItemKey("no_such_item", keys)).toBeUndefined();
		expect(resolveItemKey("???", keys)).toBeUndefined();
	});
	it("leaves an id that two items share, unless the name beside it says which", () => {
		expect(resolveItemKey("fishers_elixir", keys)).toBe("fishers_elixir");
		expect(resolveItemKey("fishers_elixir", keys, "Fisher's Elixir")).toBe("fisher's elixir");
		expect(resolveItemKey("fishers_elixir", keys, "[Party] Fisher's Elixir")).toBe("[party] fisher's elixir");
		// A loot row renamed by hand to something the id cannot be.
		expect(resolveItemKey("fishers_elixir", keys, "my elixirs")).toBe("fishers_elixir");
		expect(resolveItemKey("hard_boiled_egg", keys, "Fisher's Elixir")).toBe("hard-boiled egg");
	});
	it("reads a plain word as an id only for a loot row", () => {
		expect(resolveItemKey("map", keys)).toBeUndefined();
		expect(resolveItemKey("map", keys, "Archaeologist's Map")).toBe("archaeologist's map");
	});
	it("stockKey keeps an unknown item in the row it already has", () => {
		expect(stockKey("my thing", keys, new Map([["my_thing", 1]]))).toBe("my_thing");
		expect(stockKey("My Thing", keys, new Map())).toBe("my thing");
		// A known item never goes to the ambiguous id's row.
		expect(stockKey("Fisher's Elixir", keys, new Map([["fishers_elixir", 1]]))).toBe("fisher's elixir");
	});
	it("shows a readable name for every row, known or not", () => {
		const catalog = { itemFor: (id: string) => ({ name: id === "hard-boiled egg" ? "Hard-Boiled Egg" : id.replace(/_/g, " ") }) };
		expect(itemDisplayName("hard-boiled egg", keys, [catalog])).toBe("Hard-Boiled Egg");
		expect(itemDisplayName("102 year old golden herb", keys, [catalog])).toBe("102 Year Old Golden Herb");
		expect(itemDisplayName("no_such_item", keys, [catalog])).toBe("No Such Item");
		expect(itemDisplayName("fishers_elixir", keys, [catalog])).toBe("Fishers Elixir");
	});
});

describe("findInventoryKey / getHeldQuantity", () => {
	it("reads the canonical key only; finding an unknown item's row tries both spellings", () => {
		const inv = new Map([
			["black_stone", 4],
			["aloe cookie", 2],
		]);
		expect(getHeldQuantity("Aloe Cookie", inv)).toBe(2);
		expect(getHeldQuantity("Black Stone", inv)).toBe(0);
		expect(findInventoryKey("Black Stone", inv)).toBe("black_stone");
		expect(getHeldQuantity("Missing", inv)).toBe(0);
	});
});

describe("recipe data integrity", () => {
	it("every recipe resolves through the normaliser to its name key, and ids migrate there", () => {
		const all: Array<{ id: string; name: string; ingredients: Array<{ itemId: string }> }> = [];
		for (const c of ["cooking", "alchemy", "draughts"]) {
			const file = resolve(__dirname, `../../../static/data/recipes/${c}.json`);
			all.push(...JSON.parse(readFileSync(file, "utf8")).recipes);
		}
		expect(all.length).toBeGreaterThan(100);
		for (const r of all) {
			// the crafting screen writes recipe.name and reads ingredient.itemId
			expect(inventoryKey(r.name)).toBe(r.name.toLowerCase());
			const held = new Map([[inventoryKey(r.name), 3]]);
			expect(getHeldQuantity(r.name, held)).toBe(3);
		}
		// an id key stored by an older build lands where the readers look, unless it could be two items
		const names = all.flatMap((r) => [r, ...r.ingredients.map((i) => ({ name: i.itemId }))]);
		const keys = buildItemKeys(names);
		const left: string[] = [];
		for (const r of all) {
			const target = resolveItemKey(r.id, keys);
			if (target !== inventoryKey(r.name)) {
				expect(target, r.id).toBe(inventoryKey(r.id));
				expect(r.name, r.id).toMatch(/^\[Party\] /);
				left.push(r.id);
			}
		}
		expect(left.length).toBeGreaterThan(30);
	});
});
