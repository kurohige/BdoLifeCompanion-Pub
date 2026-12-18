import { describe, expect, it } from "vitest";
import { buildProcessing, boldText, decodeHtml, findCycles, findOverlaps, parseItemCell, slug } from "./processing-import";

// ---- a tiny export: the same markup as mrecipes.json ----

function itemHtml(id: number, qty?: string, enchant = "") {
	const q = qty === undefined ? `<div class="enchant_level">+1</div>` : `<div class="quantity_small nowrap">${qty}</div>`;
	return `<div class="iconset_wrapper_medium inlinediv"><a href="/us/item/${id}/" class="qtooltip" data-id="item--${id}" data-enchant="${enchant}" data-tiptype="recipe"><div class="icon_wrapper">[img src="/items/${id}.webp" alt="icon"]</div>${q}</a></div>`;
}
const cell = (items: Array<[number, string?, string?]>) => items.map(([id, q, e]) => itemHtml(id, q, e ?? "")).join("");

const CODE: Record<string, number> = { Heating: 7, "Simple Alchemy": 1, Grinding: 5, "Imperial Cuisine": 9, "Simple Cooking": 2, Drying: 3 };

function row(
	sourceId: number,
	title: string,
	method: string,
	inputs: Array<[number, string?, string?]>,
	outputs: Array<[number, string?]>,
): unknown[] {
	return [
		sourceId,
		"<icon>",
		`<a href="/us/mrecipe/${sourceId}/" class="qtooltip"><b><span></span>${title}</b></a>`,
		method,
		{ display: "Beginner 0", sort_value: 0 },
		"",
		cell(inputs),
		"1.50",
		cell(outputs),
		"[]",
		"[]",
		CODE[method],
		0,
	];
}

const NAMES = new Map<number, string>([
	[1, "Iron Ore"],
	[2, "Melted Iron Shard"],
	[3, "Iron Ingot"],
	[4, "Black Stone"],
	[5, "Black Stone Powder"],
	[6, "Ain Longbow"],
	[7, "Wheat"],
	[8, "Flour"],
	[9, "Steak"],
	[10, "Sharp Black Crystal Shard"],
	[11, "Black Stone (Armor)"],
	[12, "Caphras Stone"],
	[13, "Sunset Glow Crystal"],
	[14, "Weapon Trace"],
]);

describe("cells", () => {
	it("decodes entities and strips tags from the bold title", () => {
		expect(decodeHtml("Hunter&#39;s &amp; Co")).toBe("Hunter's & Co");
		expect(boldText(`<a><b><span></span>Hunter&#39;s Salad</b></a>`)).toBe("Hunter's Salad");
		expect(boldText("no bold here")).toBeNull();
	});

	it("reads plain amounts and ranges (lower number first)", () => {
		const items = parseItemCell(cell([[1, "5"], [2, "1~4"], [3, "9~5"]]));
		expect(items.map((i) => [i.id, i.amount, i.amountMax])).toEqual([
			[1, 5, undefined],
			[2, 1, 4],
			[3, 5, 9],
		]);
	});

	it("flags an enchanted piece and an abbreviated amount", () => {
		const [e] = parseItemCell(cell([[6, undefined, "1"]]));
		expect(e.enchanted).toBe(true);
		const [k] = parseItemCell(cell([[12, "20k"]]));
		expect(k.badQuantity).toBe(true);
		expect(parseItemCell(cell([[1, "1,000"]]))[0].amount).toBe(1000);
	});
});

describe("slug", () => {
	it("is lowercase ascii with underscores, apostrophes dropped", () => {
		expect(slug("Melted Iron Shard")).toBe("melted_iron_shard");
		expect(slug("Ancient Spirit's Crystal - Swiftness")).toBe("ancient_spirits_crystal_swiftness");
		expect(slug("Grándiha [Event] (x)")).toBe("grandiha_event_x");
	});
});

describe("buildProcessing", () => {
	it("builds a recipe with the id <method>_<output slug>, item names from ids and sourceId as a number", () => {
		const res = buildProcessing({
			rows: [row(719, "Melted Iron Shard", "Heating", [[1, "5"]], [[2, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes).toEqual([
			{
				id: "heating_melted_iron_shard",
				name: "Melted Iron Shard",
				category: "processing",
				method: "heating",
				ingredients: [{ itemId: "Iron Ore", amount: 5, gameId: 1 }],
				outputGameId: 2,
				sourceId: 719,
			},
		]);
		expect(typeof res.recipes[0].sourceId).toBe("number");
	});

	it("never builds an id from the source id: another source id gives the same recipe id", () => {
		const a = buildProcessing({ rows: [row(10, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]])], itemNames: NAMES });
		const b = buildProcessing({ rows: [row(99999, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]])], itemNames: NAMES });
		expect(a.recipes[0].id).toBe(b.recipes[0].id);
	});

	it("a range output keeps the lower number as outputAmount and the upper as outputAmountMax", () => {
		const res = buildProcessing({
			rows: [row(1, "Melted Iron Shard", "Heating", [[1, "5"]], [[2, "1~4"]])],
			itemNames: NAMES,
		});
		expect(res.recipes[0].outputAmount).toBe(1);
		expect(res.recipes[0].outputAmountMax).toBe(4);
		expect(res.rangeRows).toBe(1);
	});

	it("a range that starts above 1 keeps its lower number", () => {
		const res = buildProcessing({ rows: [row(1, "Melted Iron Shard", "Heating", [[3, "1"]], [[2, "5~9"]])], itemNames: NAMES });
		expect(res.recipes[0].outputAmount).toBe(5);
		expect(res.recipes[0].outputAmountMax).toBe(9);
	});

	it("a plain amount above 1 sets outputAmount only; amount 1 writes nothing", () => {
		const res = buildProcessing({
			rows: [row(1, "Black Stone Powder", "Grinding", [[4, "1"]], [[5, "3"]]), row(2, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes[0].outputAmount).toBe(3);
		expect(res.recipes[0].outputAmountMax).toBeUndefined();
		expect("outputAmount" in res.recipes[1]).toBe(false);
	});

	it("a second output is a byproduct, never part of the yield", () => {
		const res = buildProcessing({
			rows: [row(1, "Melted Iron Shard", "Heating", [[1, "5"]], [[2, "1~4"], [3, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes[0].byproducts).toEqual([{ itemId: "Iron Ingot", amount: 1, gameId: 3 }]);
		expect(res.recipes[0].name).toBe("Melted Iron Shard");
		expect(res.byproductRows).toBe(1);
	});

	it("a byproduct keeps the range the source states", () => {
		const res = buildProcessing({
			rows: [row(1, "Melted Iron Shard", "Heating", [[1, "5"]], [[2, "1"], [3, "1~2"], [10, "2"]])],
			itemNames: NAMES,
		});
		expect(res.recipes[0].byproducts).toEqual([
			{ itemId: "Iron Ingot", amount: 1, amountMax: 2, gameId: 3 },
			{ itemId: "Sharp Black Crystal Shard", amount: 2, gameId: 10 },
		]);
	});

	it("a result list stated twice is kept once; any difference keeps every entry", () => {
		const build = (outputs: Array<[number, string?]>) =>
			buildProcessing({ rows: [row(1, "Melted Iron Shard", "Heating", [[1, "5"]], outputs)], itemNames: NAMES });
		const byproducts = (outputs: Array<[number, string?]>) => build(outputs).recipes[0].byproducts?.map((b) => [b.gameId, b.amount, b.amountMax]);

		const twice = build([[2, "12"], [3, "1~4"], [2, "12"], [3, "1~4"]]);
		expect(twice.recipes[0]).toMatchObject({ outputGameId: 2, outputAmount: 12 });
		expect(twice.recipes[0].byproducts).toEqual([{ itemId: "Iron Ingot", amount: 1, amountMax: 4, gameId: 3 }]);
		expect(twice.repeatedOutputRows).toBe(1);
		// One result stated twice leaves no byproduct at all.
		const single = build([[2, "10"], [2, "10"]]);
		expect(single.recipes[0].byproducts).toBeUndefined();
		expect(single.byproductRows).toBe(0);

		expect(byproducts([[2, "12"], [3, "4"], [2, "12"], [3, "5"]])).toHaveLength(3); // an amount
		expect(byproducts([[2, "12"], [3, "1~4"], [2, "12"], [3, "1~5"]])).toHaveLength(3); // the top of a range
		expect(byproducts([[2, "12"], [3, "1~4"], [2, "12"], [3, "1"]])).toHaveLength(3); // a range and a plain amount
		expect(byproducts([[2, "12"], [3, "4"], [2, "12"], [10, "4"]])).toHaveLength(3); // an id
		expect(byproducts([[2, "12"], [3, "4"], [3, "4"], [2, "12"]])).toHaveLength(3); // the order
		expect(byproducts([[2, "1"], [3, "4"], [3, "4"]])).toHaveLength(2); // a part of the list only
		expect(build([[2, "12"], [3, "4"]]).repeatedOutputRows).toBe(0);
	});

	it("names the recipe after its first output item when the row title differs", () => {
		const res = buildProcessing({ rows: [row(5, "Trace of Savagery", "Heating", [[6, "1"]], [[14, "1"]])], itemNames: NAMES });
		expect(res.recipes[0].name).toBe("Weapon Trace");
		expect(res.nameMismatches).toEqual([{ sourceId: 5, recipe: "Trace of Savagery", item: "Weapon Trace" }]);
	});

	it("the first recipe of a method and output keeps the plain id; later ones add the sorted input slug", () => {
		const res = buildProcessing({
			rows: [
				row(1, "Black Stone Powder", "Grinding", [[4, "1"]], [[5, "1"]]),
				row(2, "Black Stone Powder", "Grinding", [[10, "1"]], [[5, "1"]]),
				row(3, "Black Stone Powder", "Grinding", [[10, "1"], [1, "2"]], [[5, "1"]]),
			],
			itemNames: NAMES,
		});
		expect(res.recipes.map((r) => r.id)).toEqual([
			"grinding_black_stone_powder",
			"grinding_black_stone_powder__sharp_black_crystal_shard",
			"grinding_black_stone_powder__iron_ore_sharp_black_crystal_shard",
		]);
		expect(res.collisions).toHaveLength(2);
	});

	it("different methods for one output never collide", () => {
		const res = buildProcessing({
			rows: [row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]), row(2, "Flour", "Drying", [[7, "3"]], [[8, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes.map((r) => r.id)).toEqual(["grinding_flour", "drying_flour"]);
		expect(res.collisions).toHaveLength(0);
	});

	it("same inputs with other amounts still get distinct ids (a counter, last resort)", () => {
		const res = buildProcessing({
			rows: [
				row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]),
				row(2, "Flour", "Grinding", [[7, "3"]], [[8, "1"]]),
				row(3, "Flour", "Grinding", [[7, "4"]], [[8, "1"]]),
			],
			itemNames: NAMES,
		});
		const ids = res.recipes.map((r) => r.id);
		expect(new Set(ids).size).toBe(3);
		expect(ids[0]).toBe("grinding_flour");
	});

	it("ids stay stable when a variant is added after the first one", () => {
		const first = row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]);
		const before = buildProcessing({ rows: [first], itemNames: NAMES }).recipes[0].id;
		const after = buildProcessing({ rows: [first, row(2, "Flour", "Grinding", [[1, "2"]], [[8, "1"]])], itemNames: NAMES }).recipes[0].id;
		expect(after).toBe(before);
	});

	it("an exact duplicate row is dropped and counted", () => {
		const res = buildProcessing({
			rows: [row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]), row(2, "Flour", "Grinding", [[7, "2"]], [[8, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes).toHaveLength(1);
		expect(res.skipped.duplicate).toBe(1);
		expect(res.byMethod.grinding).toBe(1);
	});

	it("sums an input listed twice into one slot", () => {
		const res = buildProcessing({ rows: [row(1, "Flour", "Grinding", [[7, "2"], [7, "3"]], [[8, "1"]])], itemNames: NAMES });
		expect(res.recipes[0].ingredients).toEqual([{ itemId: "Wheat", amount: 5, gameId: 7 }]);
		expect(res.mergedInputs).toBe(1);
	});

	it("skips the four methods P1 does not keep, and counts them by name", () => {
		const res = buildProcessing({
			rows: [row(1, "Steak", "Imperial Cuisine", [[7, "1"]], [[9, "16"]]), row(2, "Flour", "Grinding", [[7, "2"]], [[8, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes).toHaveLength(1);
		expect(res.skipped["other-method"]).toBe(1);
		expect(res.otherMethods).toEqual({ "Imperial Cuisine": 1 });
	});

	it("skips rows with no inputs", () => {
		const res = buildProcessing({ rows: [row(1, "Flour", "Grinding", [], [[8, "1"]])], itemNames: NAMES });
		expect(res.recipes).toHaveLength(0);
		expect(res.skipped["no-inputs"]).toBe(1);
	});

	it("skips rows with an enchanted equipment input", () => {
		const res = buildProcessing({
			rows: [row(1, "Melted Iron Shard", "Heating", [[6, undefined, "1"]], [[2, "1~4"]])],
			itemNames: NAMES,
		});
		expect(res.recipes).toHaveLength(0);
		expect(res.skipped["enchanted-input"]).toBe(1);
	});

	it("skips rows with an abbreviated amount (20k): the source does not state the number", () => {
		const res = buildProcessing({
			rows: [row(1, "Sunset Glow Crystal", "Heating", [[7, "20"], [12, "20k"]], [[13, "1"]])],
			itemNames: NAMES,
		});
		expect(res.recipes).toHaveLength(0);
		expect(res.skipped["amount-unreadable"]).toBe(1);
	});

	it("skips a row naming an item the list does not know", () => {
		const res = buildProcessing({ rows: [row(1, "Flour", "Grinding", [[777, "2"]], [[8, "1"]])], itemNames: NAMES });
		expect(res.skipped["unknown-item"]).toBe(1);
	});

	it("stops on an unknown layout instead of writing half a file", () => {
		expect(() => buildProcessing({ rows: [[1, 2, 3]], itemNames: NAMES })).toThrow(/expected 13 cells/);
		const bad = row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]);
		bad[11] = 99;
		expect(() => buildProcessing({ rows: [bad], itemNames: NAMES })).toThrow(/unknown method code/);
		const moved = row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]);
		moved[3] = "Heating";
		expect(() => buildProcessing({ rows: [moved], itemNames: NAMES })).toThrow(/cell 3 says/);
	});

	describe("primary recipe", () => {
		const rows = () => [
			row(1, "Black Stone Powder", "Grinding", [[4, "1"]], [[5, "1"]]),
			row(2, "Black Stone Powder", "Grinding", [[10, "1"]], [[5, "1"]]),
		];

		it("is the first in source order", () => {
			const res = buildProcessing({ rows: rows(), itemNames: NAMES });
			expect(res.primaryByName.get("black stone powder")).toBe("grinding_black_stone_powder");
			expect(res.recipes.some((r) => r.primary)).toBe(false);
			expect(res.multiRecipeNames).toEqual([{ name: "Black Stone Powder", count: 2 }]);
		});

		it("the override file wins: it names another id and the recipe is flagged primary", () => {
			const res = buildProcessing({
				rows: rows(),
				itemNames: NAMES,
				primaryOverrides: { _comment: "x", "black stone powder": "grinding_black_stone_powder__sharp_black_crystal_shard" },
			});
			expect(res.primaryByName.get("black stone powder")).toBe("grinding_black_stone_powder__sharp_black_crystal_shard");
			expect(res.recipes.filter((r) => r.primary).map((r) => r.id)).toEqual(["grinding_black_stone_powder__sharp_black_crystal_shard"]);
		});

		it("an override that names the first recipe flags nothing", () => {
			const res = buildProcessing({ rows: rows(), itemNames: NAMES, primaryOverrides: { "black stone powder": "grinding_black_stone_powder" } });
			expect(res.recipes.some((r) => r.primary)).toBe(false);
		});

		describe("recipes that melt gear", () => {
			const EQUIP = new Set(["ain longbow"]);
			const gearRows = () => [
				row(1, "Black Stone Powder", "Grinding", [[6, "1"]], [[5, "1"]]),
				row(2, "Black Stone Powder", "Grinding", [[4, "1"]], [[5, "1"]]),
				row(3, "Weapon Trace", "Grinding", [[6, "1"]], [[14, "1"]]),
			];

			it("flags a recipe with an equipment input", () => {
				const res = buildProcessing({ rows: gearRows(), itemNames: NAMES, equipmentNames: EQUIP });
				expect(res.recipes.filter((r) => r.meltsGear).map((r) => r.sourceId)).toEqual([1, 3]);
			});

			it("flags nothing when no equipment list is given", () => {
				const res = buildProcessing({ rows: gearRows(), itemNames: NAMES });
				expect(res.recipes.some((r) => r.meltsGear)).toBe(false);
			});

			it("the primary is the first recipe that melts no gear, not the first in the file", () => {
				const res = buildProcessing({ rows: gearRows(), itemNames: NAMES, equipmentNames: EQUIP });
				const id = res.primaryByName.get("black stone powder")!;
				expect(res.recipes.find((r) => r.id === id)?.sourceId).toBe(2);
				expect(res.recipes.some((r) => r.primary)).toBe(false);
			});

			it("a name made only by melting gear has no primary and is listed as a plain material", () => {
				const res = buildProcessing({ rows: gearRows(), itemNames: NAMES, equipmentNames: EQUIP });
				expect(res.primaryByName.has("weapon trace")).toBe(false);
				expect(res.gearOnlyNames).toEqual(["Weapon Trace"]);
			});

			it("an override pin on a gear recipe still wins and is flagged primary", () => {
				const res = buildProcessing({
					rows: gearRows(),
					itemNames: NAMES,
					equipmentNames: EQUIP,
					primaryOverrides: { "black stone powder": "grinding_black_stone_powder", "weapon trace": "grinding_weapon_trace" },
				});
				expect(res.primaryByName.get("black stone powder")).toBe("grinding_black_stone_powder");
				expect(res.primaryByName.get("weapon trace")).toBe("grinding_weapon_trace");
				expect(res.recipes.filter((r) => r.primary).map((r) => r.sourceId)).toEqual([1, 3]);
				expect(res.gearOnlyNames).toEqual([]);
			});
		});

		it("an override for an unknown id stops the import", () => {
			expect(() => buildProcessing({ rows: rows(), itemNames: NAMES, primaryOverrides: { "black stone powder": "nope" } })).toThrow(/no imported processing recipe/);
		});
	});
});

describe("report helpers", () => {
	const build = (rows: unknown[]) => buildProcessing({ rows, itemNames: NAMES });

	it("finds overlaps with existing recipes by lowercased name", () => {
		const res = build([row(1, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]), row(2, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]])]);
		const overlaps = findOverlaps(res.recipes, [
			{ category: "cooking", name: "flour" },
			{ category: "alchemy", name: "Flour" },
		]);
		expect(overlaps).toEqual([{ name: "Flour", categories: ["alchemy", "cooking"], processing: 1 }]);
	});

	it("finds a two-recipe cycle and a self loop, and leaves a chain alone", () => {
		// Wheat <- Flour, Flour <- Wheat (cycle); Iron Ingot <- Iron Ore (chain); Steak <- Steak (self)
		const res = build([
			row(1, "Wheat", "Grinding", [[8, "1"]], [[7, "1"]]),
			row(2, "Flour", "Grinding", [[7, "2"]], [[8, "1"]]),
			row(3, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]]),
			row(4, "Steak", "Heating", [[9, "1"]], [[9, "1"]]),
		]);
		const cycles = findCycles(res.recipes, res.primaryByName);
		expect(cycles).toEqual([["Flour", "Wheat"], ["Steak"]]);
	});

	it("ignores names an existing recipe wins when looking for cycles", () => {
		const res = build([row(1, "Wheat", "Grinding", [[8, "1"]], [[7, "1"]]), row(2, "Flour", "Grinding", [[7, "2"]], [[8, "1"]])]);
		expect(findCycles(res.recipes, res.primaryByName, new Set(["flour"]))).toEqual([]);
	});
});

describe("buildProcessing with patch overrides", () => {
	const rows = () => [
		row(1, "Iron Ingot", "Heating", [[1, "3"]], [[3, "1"]]),
		row(2, "Melted Iron Shard", "Heating", [[1, "5"]], [[2, "1"]]),
	];

	it("applies removal, yield and additions after ids are assigned, so the other ids do not move", () => {
		const plain = buildProcessing({ rows: rows(), itemNames: NAMES });
		const ids = plain.recipes.map((r) => r.id);
		const extra = { id: "heating_extra", name: "Extra", category: "processing" as const, method: "heating" as const, ingredients: [{ itemId: "Iron Ore", amount: 2, gameId: 1 }] };
		const res = buildProcessing({
			rows: rows(),
			itemNames: NAMES,
			patch: { remove: [ids[0]], outputAmount: { [ids[1]]: 5 }, add: [extra] },
		});
		expect(res.recipes.map((r) => r.id)).toEqual([ids[1], "heating_extra"]);
		expect(res.recipes[0].outputAmount).toBe(5);
		expect(res.byMethod.heating).toBe(2);
		expect(res.patch?.removed).toEqual([ids[0]]);
		expect(res.primaryByName.get("extra")).toBe("heating_extra");
		expect(res.primaryByName.has(plain.recipes[0].name.toLowerCase())).toBe(false);
	});
});
