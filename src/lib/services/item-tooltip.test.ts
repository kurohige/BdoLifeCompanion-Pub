import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseGameDescription } from "./item-text";
import { parseTooltip, parseSubstitutionLine, htmlToBlocks, cardOf, type TooltipLang } from "./item-tooltip";

/**
 * The fixtures in scripts/fixtures/item-tooltip/ are real bdocodex pages (saved 2026-12-15, trimmed
 * to the tooltip card). This file is exported to the public repository, so it holds no game prose:
 * it asserts structure and checks the parsed text against the fixture's own text at runtime.
 *   9213 Beer (market, substitution group, OR line, notes, lore)      9205 Aloe Cookie (duration, cooldown)
 *   708 Elixir of Life (party effect, materials under obtain)         9059 Mineral Water (not tradeable, group, no market)
 *   5194 a Design (type shows a dash, usage + obtain only)
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../scripts/fixtures/item-tooltip");
const parse = (html: string, lang: TooltipLang) => parseTooltip(html, lang, parseGameDescription);
const fixture = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
const page = (id: number, lang: TooltipLang) => {
	const html = fixture(`${id}-${lang}.html`);
	return { html, r: parse(html, lang), plain: htmlToBlocks(cardOf(html)).flat().join("\n").replace(/\[([^\]]+)\]/g, "$1") };
};
const LANGS: TooltipLang[] = ["us", "es"];

describe("parseTooltip: the facts", () => {
	const expected: Array<{ id: number; grade: number; weight: number; tradeable: boolean; onMarket?: true; group?: number }> = [
		{ id: 9213, grade: 1, weight: 0.1, tradeable: true, onMarket: true, group: 6507 },
		{ id: 9205, grade: 1, weight: 0.1, tradeable: true, onMarket: true, group: 6505 },
		{ id: 708, grade: 1, weight: 0.2, tradeable: true, onMarket: true },
		{ id: 9059, grade: 0, weight: 0.01, tradeable: false, group: 1001 },
		{ id: 5194, grade: 1, weight: 0.1, tradeable: false },
	];
	for (const lang of LANGS) {
		for (const e of expected) {
			it(`${e.id} (${lang})`, () => {
				const { r } = page(e.id, lang);
				expect(r.ok).toBe(true);
				expect(r.id).toBe(e.id);
				expect(r.grade).toBe(e.grade);
				expect(r.name).toBeTruthy();
				expect(r.facts.weight).toBe(e.weight);
				expect(r.facts.tradeable).toBe(e.tradeable);
				expect(r.facts.onMarket).toBe(e.onMarket);
				expect(r.facts.substitutionGroup).toBe(e.group);
				expect(r.facts.type).toBeTruthy();
			});
		}
	}

	it("reads the type from the cell beside the icon and drops a design's leading dash", () => {
		expect(page(5194, "us").r.facts.type).not.toMatch(/^-/);
		expect(page(9213, "us").r.facts.type).toBe("Special Items");
	});

	it("reads the market from the filled price data, not from the empty real_price template", () => {
		const { html } = page(9213, "us");
		// The same page with the price data cut: the div stays, the item is not on the market.
		const emptied = html.replace(/<script>var real_item_prices[\s\S]*?<\/script>/, "");
		expect(emptied).toContain('id="real_price"');
		expect(parse(emptied, "us").facts.onMarket).toBeUndefined();
		expect(parse(html.replace('id="real_price"', 'id="other"'), "us").facts.onMarket).toBe(true);
	});
});

describe("parseTooltip: the text", () => {
	for (const lang of LANGS) {
		for (const id of [9213, 9205, 708, 9059, 5194]) {
			it(`${id} (${lang}) quotes the page and carries no ingredient list, summary line or price`, () => {
				const { r, plain } = page(id, lang);
				const all = [r.text.description, ...(r.text.effect ?? []), r.text.obtain, ...(r.text.notes ?? []), r.text.lore].filter((x): x is string => !!x);
				expect(r.text.description).toBeTruthy();
				for (const piece of all) for (const line of piece.split("\n")) expect(plain).toContain(line.replace(/^(Duration|Duración|Cooldown|Tiempo de reutilización): /, ""));
				expect(r.unknownLabels).toEqual([]);
				// No "Name xN" line anywhere: the recipe files hold ingredients.
				for (const piece of all) expect(piece).not.toMatch(/\bx\d+\b/);
				// The one-line summary and the price block never reach the text.
				expect(JSON.stringify(r.text)).not.toMatch(/\d,\d{3}/);
			});
		}
	}

	it("keeps duration and cooldown with their own language's label", () => {
		const us = page(9205, "us").r.text.effect ?? [];
		const es = page(9205, "es").r.text.effect ?? [];
		expect(us.filter((l) => /^(Duration|Cooldown): /.test(l))).toHaveLength(2);
		expect(es.filter((l) => /^(Duration|Cooldown): /.test(l))).toHaveLength(0);
		expect(es).toHaveLength(us.length);
	});

	it("puts the lore in lore, only where the page has one", () => {
		for (const lang of LANGS) {
			expect(page(9213, lang).r.text.lore).toBeTruthy();
			expect(page(708, lang).r.text.lore).toBeTruthy();
			expect(page(9059, lang).r.text.lore).toBeUndefined();
			expect(page(5194, lang).r.text.lore).toBeUndefined();
		}
	});

	it("turns a note marker (※ in English, • in Spanish) into notes, not description", () => {
		for (const lang of LANGS) {
			const r = page(9059, lang).r;
			expect(r.text.notes).toHaveLength(1);
			expect(r.text.description).not.toContain("\n");
		}
		expect(page(708, "es").r.text.notes).toHaveLength(2);
	});

	it("keeps materials listed under How to Obtain out of obtain (Alchemy)", () => {
		for (const lang of LANGS) expect(page(708, lang).r.text.obtain).not.toMatch(/x\d/);
	});

	it("reads a Spanish label that has no colon ('- Efecto')", () => {
		const r = page(708, "es").r;
		expect(r.text.effect?.length).toBeGreaterThanOrEqual(3);
	});

	it("appends the 'Usage effect' block to effect, after the main lines, and drops the buff-name line", () => {
		for (const lang of LANGS) {
			const { r } = page(9205, lang);
			expect(r.usageEffect).toHaveLength(2);
			expect(r.text.effect).toContain(r.usageEffect[1]);
			expect(r.text.effect).not.toContain(r.usageEffect[0]);
			expect(r.text.effect?.at(-1)).toBe(r.usageEffect[1]);
			// An item whose only effect is the usage block still gets an effect line.
			expect(page(9059, lang).r.text.effect).toHaveLength(1);
			// A block that only repeats the item's name adds nothing; a page without the block adds nothing.
			expect(page(9213, lang).r.text.effect).toHaveLength(2);
			expect(page(5194, lang).r.usageEffect).toEqual([]);
		}
	});

	it("strips the game's square brackets from Spanish text only", () => {
		for (const id of [9213, 9205, 708, 9059, 5194]) {
			const es = page(id, "es").r.text;
			expect(Object.values(es).flat().join("\n")).not.toMatch(/[[\]]/);
		}
		const raw = fixture("5194-es.html");
		expect(raw).toMatch(/\[[^\]]+\]/);
		const en = fixture("5194-us.html").replace(/\[Name\]/g, "");
		expect(parse(en.replace("A design", "A [Bracketed] design"), "us").text.description).toContain("[Bracketed]");
	});

	it("takes the page's own Description label, not the first loose line", () => {
		for (const lang of LANGS) expect(page(5194, lang).r.text.description).not.toContain("\n");
	});
});

describe("parseTooltip: the OR lines", () => {
	it("finds the OR line in each language, with the amounts", () => {
		for (const lang of LANGS) {
			expect(page(9213, lang).r.substitutions).toHaveLength(1);
			expect(page(9213, lang).r.substitutions[0].map((o) => o.amount)).toEqual([6, 3]);
			expect(page(9205, lang).r.substitutions[0].map((o) => o.amount)).toEqual([4, 2]);
			expect(page(708, lang).r.substitutions).toEqual([]);
		}
	});

	it("strips the game's square brackets from Spanish names", () => {
		for (const o of page(9213, "es").r.substitutions[0]) expect(o.name).not.toMatch(/[[\]]/);
	});
});

describe("parseTooltip: other shapes", () => {
	const card = (body: string) =>
		'<div class="card item_info"><div class="card-header">ID: 7<div class="item_title item_grade_2" id="item_name"><b>X</b></div></div><div class="card-body"><table><tr><td class="icon_cell"></td><td class="titles_cell">\nType<br>Weight: 1.50 LT\n</td></tr><tr><td colspan="2"><hr class="tooltiphr">' +
		body +
		"</td></tr></table></div></div>";

	it.each([
		["us", "How to Obtain #", "Materials", "Use the processing menu"],
		["es", "Cómo obtener ", "Componentes", "Usa el menú de elaboración"],
	] as const)("shows Jar of Plenty's repeated processing method once in %s", (lang, label, materials, method) => {
		const variant = (number: number, ingredient: string, instruction: string = method) =>
			`- ${label}${number}: ${instruction}<br><br>- ${materials}:<br>${ingredient}<br><br>`;
		const body = variant(1, "A x2") + variant(2, "B x3");
		expect(parse(card(body).replace("ID: 7", "ID: 821474"), lang).text.obtain).toBe(method);
		expect(parse(card(body), lang).text.obtain).toBe(`${method} ${method}`);
		const distinct = variant(1, "A x2") + variant(2, "B x3", "Other method");
		expect(parse(card(distinct).replace("ID: 7", "ID: 821474"), lang).text.obtain).toBe(`${method} Other method`);
	});

	it("keeps an unknown labelled line verbatim in notes and counts its label", () => {
		const r = parse(card("- Description:<br>Plain.<br><br>- Zork: sample line<hr class=\"tooltiphr\">"), "us");
		expect(r.text.notes).toEqual(["Zork: sample line"]);
		expect(r.unknownLabels).toEqual(["Zork"]);
		expect(r.text.description).toBe("Plain.");
		expect(r.facts.weight).toBe(1.5);
	});

	it("keeps an unknown Spanish label in notes", () => {
		const r = parse(card("- Descripción:<br>Texto.<br><br>- Zork: línea<hr class=\"tooltiphr\">"), "es");
		expect(r.text.notes).toEqual(["Zork: línea"]);
		expect(r.unknownLabels).toEqual(["Zork"]);
	});

	it("drops Spanish ingredient summaries from the lore block and preserves nearby text", () => {
		const lore = [
			"Aprendí a fabricar esta herramienta.",
			"Sirve para fabricar Evento - Ingrediente condimentado.",
			"- Componentes: Consulta el manual para usar [Polvo] x2",
		];
		const body = [
			"- Descripción:<br>Una herramienta.<hr class=\"tooltiphr\">",
			lore[0],
			"- Componentes: [Fragmento] x10 + [Hierro] x100",
			lore[1],
			"- Componentes: [Fragmento] x100 + [Hierro] x1000 + [Polvo] x1",
			lore[2],
			"• Consulta el manual.",
		].join("<br>");
		const r = parse(card(body), "es");
		expect(r.text).toEqual({
			description: "Una herramienta.",
			lore: lore.join("\n").replace("[Polvo]", "Polvo"),
			notes: ["Consulta el manual."],
		});
	});

	it("falls back to the first loose text block as the description when there is no label (not seen on a real page yet)", () => {
		const r = parse(card("Just a sentence.<hr class=\"tooltiphr\">A second block."), "us");
		expect(r.text).toEqual({ description: "Just a sentence.", lore: "A second block." });
	});

	it("cuts the page at addon_info: comments are never read", () => {
		const html = card("- Description:<br>Plain.") + '<div class="addon_info"><hr class="tooltiphr">- Description:<br>Comment text';
		expect(parse(html, "us").text.description).toBe("Plain.");
	});

	it("reports a page that is not a tooltip instead of guessing", () => {
		const r = parse(fixture("error-us.html"), "us");
		expect(r.ok).toBe(false);
		expect(r.reason).toMatch(/not a tooltip/);
		expect(r.text).toEqual({});
	});

	it("reports an empty answer", () => {
		expect(parse("", "us").reason).toBe("empty answer");
	});
});

describe("htmlToBlocks", () => {
	it("turns the recipe tooltip's icon and quantity markup into 'Name xN' (real markup, 2026-12-14)", () => {
		const html =
			'<tr><td colspan="2"><hr class="tooltiphr"><span class="yellow_text">- Crafting Materials</span><br>' +
			'<div class="iconset_wrapper_medium inlinediv"><a href="/us/item/9815/" class="qtooltip" data-id="item--9815" data-enchant=""><div class="icon_wrapper"><img src="/x.webp" alt="icon" class="list_icon_medium grade_frame_1"></div><div class="quantity_small nowrap">3</div></a></div> - <a href="/us/item/9815/" class="qtooltip item_grade_1">Professional&#39;s Steak Cooking Box</a>' +
			"</td></tr>";
		expect(htmlToBlocks(html)).toEqual([["- Crafting Materials", "Professional's Steak Cooking Box x3"]]);
	});

	it("does not swallow text between an icon without a quantity and a later icon with one", () => {
		const icon = (q: string) =>
			`<div class="iconset_wrapper_medium"><a href="/x/"><div class="icon_wrapper"><img alt="icon"></div>${q}</a></div>`;
		const html = `<tr><td>${icon("")} - Knowledge name<br>Middle line<br>${icon('<div class="quantity_small">2</div>')} - Other</td></tr>`;
		expect(htmlToBlocks(html)).toEqual([["- Knowledge name", "Middle line", "Other x2"]]);
	});

	it("drops comments, scripts and colour spans", () => {
		expect(htmlToBlocks('<!-- c --><span class="yellow_text">Hi</span><script>var a=1;</script>')).toEqual([["Hi"]]);
	});
});

describe("parseSubstitutionLine", () => {
	it("splits options on OR", () => {
		expect(parseSubstitutionLine("Potato x5 OR Corn x5 OR Barley x5")).toEqual([
			{ name: "Potato", amount: 5 },
			{ name: "Corn", amount: 5 },
			{ name: "Barley", amount: 5 },
		]);
	});

	it("splits Spanish options on a lower-case o after an amount, and drops the brackets", () => {
		expect(parseSubstitutionLine("[Agua mineral] x6 o [Agua potabilizada] x3")).toEqual([
			{ name: "Agua mineral", amount: 6 },
			{ name: "Agua potabilizada", amount: 3 },
		]);
	});

	it("ignores a leading label and a leading dash", () => {
		expect(parseSubstitutionLine("- Ingredients: Mineral Water x6 OR Purified Water x3")).toHaveLength(2);
	});

	it("is not fooled by a lower-case Spanish 'o' inside a name", () => {
		expect(parseSubstitutionLine("Pan o queso x2")).toBeNull();
	});

	it("returns null for a plain ingredient or a line it cannot read whole", () => {
		expect(parseSubstitutionLine("Starch x5")).toBeNull();
		expect(parseSubstitutionLine("Potato x5 OR something odd")).toBeNull();
	});
});
