import { describe, it, expect } from "vitest";
import { parseGameDescription, cleanGameText, isEmptyText, itemMeta, gameTextFor, splitIngredientLines, splitInlineLists } from "./item-text";

describe("parseGameDescription", () => {
	it("keeps an undashed opening effect with its cooldown", () => {
		expect(parseGameDescription("Effect: Boost damage\n- Cooldown: 10 sec").text).toEqual({
			effect: ["Boost damage", "Cooldown: 10 sec"],
		});
	});

	it("keeps a plain sentence as the description", () => {
		const r = parseGameDescription("Silver is used as the common currency.");
		expect(r.text).toEqual({ description: "Silver is used as the common currency." });
	});

	it("splits usage, effects, duration, obtain and drops the ingredient list", () => {
		const raw =
			"An ordinary HP potion.\n- Usage: Recover HP or craft HP Potion (Medium)\n- Effects:\nRecover 150 HP\n- Duration: Instant\n- Cooldown: 3 sec\n- Crafting Method: Processing ({KeyBind:Manufacture}) - Simple Alchemy\n- Ingredients:\nHP Potion (Small) x3\n- How to Obtain: Purchase from a General Goods Vendor";
		const r = parseGameDescription(raw);
		expect(r.text.description).toBe("An ordinary HP potion.");
		expect(r.text.effect).toEqual([
			"Recover HP or craft HP Potion (Medium)",
			"Recover 150 HP",
			"Duration: Instant",
			"Cooldown: 3 sec",
		]);
		expect(r.text.obtain).toBe("Purchase from a General Goods Vendor");
		expect(r.text.notes).toEqual(["Crafting Method: Processing ([Manufacture]) - Simple Alchemy"]);
		expect(r.skipped).toBe(1);
		expect(r.unknownLabels).toEqual([]);
	});

	it("puts ※ lines into notes, joined with their continuation", () => {
		const r = parseGameDescription("Meat.\n※ Consuming this item without Cooking will grant a buff,\nbut you may be poisoned!");
		expect(r.text.notes).toEqual(["Consuming this item without Cooking will grant a buff, but you may be poisoned!"]);
	});

	it("numbers several usage lines into separate effect entries", () => {
		const r = parseGameDescription("Crystal.\n- Usage #1: First use\n- Usage #2: Second use");
		expect(r.text.effect).toEqual(["First use", "Second use"]);
	});

	it("keeps an unknown labelled line verbatim in notes and reports the label", () => {
		const r = parseGameDescription("Thing.\n- Exchange 5: Some exchange rule");
		expect(r.text.notes).toEqual(["Exchange 5: Some exchange rule"]);
		expect(r.unknownLabels).toEqual(["Exchange 5"]);
	});

	it("drops a shared exchange-rate table, keeping the item's own lines", () => {
		const r = parseGameDescription(
			"Thing.\n- Usage #1: Do a thing\n- Usage #2: Swap it with Vendor\n※ A rule.\n- Widget Bits Exchange Rates:\nx2 per Small thing\nx9 per Big thing",
		);
		expect(r.text.effect).toEqual(["Do a thing", "Swap it with Vendor"]);
		expect(r.text.notes).toEqual(["A rule."]);
		expect(r.unknownLabels).toEqual([]);
	});

	it("keeps a dashed sentence without a label as a note", () => {
		const r = parseGameDescription("Thing.\n- You will gain a little bit of Strength EXP when using this item.");
		expect(r.text.notes).toEqual(["You will gain a little bit of Strength EXP when using this item."]);
	});

	it("omits fields that are empty", () => {
		const r = parseGameDescription("- How to Obtain:\n");
		expect(r.text).toEqual({});
		expect(isEmptyText(r.text)).toBe(true);
	});

	it("keeps a multi-paragraph lead together", () => {
		const r = parseGameDescription("It is worth 1,000,000 Silver.\nBring it to a Storage Keeper.");
		expect(r.text.description).toBe("It is worth 1,000,000 Silver.\nBring it to a Storage Keeper.");
	});
});

describe("gameTextFor", () => {
	const partialSpanish = { "1": { description: "Uno" }, "3": {} };

	it("returns the entry the language file holds", () => {
		expect(gameTextFor(partialSpanish, 1)).toEqual({ description: "Uno" });
	});

	it("returns null for an id a partial file lacks, an empty entry, or no id: the panel shows its empty box", () => {
		expect(gameTextFor(partialSpanish, 2)).toBeNull();
		expect(gameTextFor(partialSpanish, 3)).toBeNull();
		expect(gameTextFor(partialSpanish, undefined)).toBeNull();
		expect(gameTextFor({}, 1)).toBeNull();
	});
});

describe("itemMeta", () => {
	const beer = { id: 9213, name: "Beer", grade: 1, type: "Special Items", weight: 0.1, tradeable: true, fetched: "2026-12-15" };

	it("gives type, weight and tradeable in English", () => {
		expect(itemMeta(beer, "en")).toEqual({ type: "Special items", weight: "0.10", tradeable: true });
	});

	it("leaves the English type out of the Spanish build and formats the weight for the locale", () => {
		expect(itemMeta(beer, "es")).toEqual({ weight: "0,10", tradeable: true });
	});

	it("says nothing it does not know: no weight when zero, no tradeable when unstated", () => {
		expect(itemMeta({ id: 1, name: "Silver", grade: 0, weight: 0, fetched: "2026-12-15" }, "en")).toEqual({});
		expect(itemMeta(undefined, "en")).toEqual({});
		expect(itemMeta({ ...beer, tradeable: false }, "en").tradeable).toBe(false);
	});
});

describe("cleanGameText", () => {
	it("rewrites key placeholders", () => {
		expect(cleanGameText("Press {KeyBind:PetAction} now")).toBe("Press [PetAction] now");
	});
});

describe("splitIngredientLines", () => {
	const squeeze = (s: string): string => s.replace(/[\s,]+/g, "");

	it("puts one ingredient on each line after the list head", () => {
		const before = "Craft via a Tool with the following materials if at least Alchemy Apprentice 1 Fruit x1 Magic Crystal - Precision x2 Green Crystal x3";
		expect(splitIngredientLines(before)).toBe(
			"Craft via a Tool with the following materials if at least Alchemy Apprentice 1\nFruit x1\nMagic Crystal - Precision x2\nGreen Crystal x3",
		);
	});

	it("keeps names with brackets and drops only the comma between items", () => {
		const before = "Use Heating with the ingredients below Stone (I): Green x1, [Event] Box (Weapon) x10, Shard x20 Stone (II): Blue x1, Shard x30";
		expect(splitIngredientLines(before)).toBe(
			"Use Heating with the ingredients below\nStone (I):\nGreen x1\n[Event] Box (Weapon) x10\nShard x20\nStone (II):\nBlue x1\nShard x30",
		);
	});

	it("does not split a thousands amount", () => {
		const before = "Processing with the following materials Silver x1,000 Gold x2,500 Copper x3";
		expect(splitIngredientLines(before)).toBe("Processing with the following materials\nSilver x1,000\nGold x2,500\nCopper x3");
	});

	it("keeps an 'A xN OR B xM' line on one line", () => {
		const before = "Craft with the following materials Hide x5 OR Skin x5 Salt x2 or Sugar x1";
		expect(splitIngredientLines(before)).toBe("Craft with the following materials\nHide x5 OR Skin x5\nSalt x2 or Sugar x1");
	});

	it("keeps an aside in brackets on the item's line", () => {
		expect(splitIngredientLines("Grind with the following materials Blood x3 (must be the same) Salt x1")).toBe(
			"Grind with the following materials\nBlood x3 (must be the same)\nSalt x1",
		);
	});

	it("leaves prose and heads without a list alone", () => {
		const prose = "Exchange Trophy x3, Medal x7, or Badge x25 for it through Gula, in Ranch.";
		expect(splitIngredientLines(prose)).toBe(prose);
		const noList = "Craft with the following materials at a tool. Costs x1 silver.";
		expect(splitIngredientLines(noList)).toBe(noList);
		expect(splitIngredientLines("")).toBe("");
	});

	it("handles the Spanish head", () => {
		expect(splitIngredientLines("Se hace con los siguientes materiales Hierro x2 Cristal verde x1")).toBe(
			"Se hace con los siguientes materiales\nHierro x2\nCristal verde x1",
		);
	});

	it("splits the Spanish stone list with roman-numeral labels", () => {
		expect(splitIngredientLines("Cómo fabricar Piedra: Fundir los materiales necesarios Piedra I: Cristal verde x1, Fragmento x20 Piedra II: Cristal azul x1, Fragmento x30")).toBe(
			"Cómo fabricar Piedra: Fundir los materiales necesarios\nPiedra I:\nCristal verde x1\nFragmento x20\nPiedra II:\nCristal azul x1\nFragmento x30",
		);
	});

	it("never loses or reorders text, and is idempotent", () => {
		const samples = [
			"Craft with the following ingredients [Event] Play x1 [Event] Black x1, Rock x10 and then rest",
			"Processing (L) - Heating with the following materials Lightstone of Fire: Rage x1 Magical Shard x300",
			"A, B x1 and C, D x2",
			"Reform Stones: Use Heating with the ingredients below Stone (I): A x1, B x10, C x20 Stone (II): D x1",
		];
		for (const s of samples) {
			const once = splitIngredientLines(s);
			expect(squeeze(once)).toBe(squeeze(s));
			expect(splitIngredientLines(once)).toBe(once);
		}
	});
});

describe("splitInlineLists", () => {
	it("splits obtain and notes, leaves the other fields", () => {
		const out = splitInlineLists({
			description: "Keep with the following materials A x1 B x1",
			obtain: "Craft with the following materials A x1 B x1",
			notes: ["Note: Crafting Ingredients: A x1 B x2", "plain"],
		});
		expect(out.description).toBe("Keep with the following materials A x1 B x1");
		expect(splitInlineLists({ description: "Known as &lsquo;the weed&lsquo; <Spirit> &amp; co" }).description).toBe("Known as 'the weed' <Spirit> & co");
		expect(out.obtain).toBe("Craft with the following materials\nA x1\nB x1");
		expect(out.notes).toEqual(["Note: Crafting Ingredients:\nA x1\nB x2", "plain"]);
	});
});
