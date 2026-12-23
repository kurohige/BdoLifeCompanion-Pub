import { describe, it, expect } from "vitest";
import { parseGameDescription } from "./item-text";
import { parseTooltip, type TooltipLang } from "./item-tooltip";

/** Numbered and variant labels, on synthetic pages: labels only, no game prose. */
const parse = (html: string, lang: TooltipLang) => parseTooltip(html, lang, parseGameDescription);
const card = (lines: string[]) =>
	'<div class="card item_info"><div class="card-header">ID: 7<div class="item_title item_grade_2" id="item_name"><b>X</b></div></div><div class="card-body"><table><tr><td class="icon_cell"></td><td class="titles_cell">\nType<br>Weight: 1.50 LT\n</td></tr><tr><td colspan="2"><hr class="tooltiphr">' +
	lines.join("<br>") +
	'<hr class="tooltiphr"></td></tr></table></div></div>';
const known = (label: string, lang: TooltipLang) => parse(card([`- ${label}: sample`]), lang).unknownLabels.length === 0;

describe("parseTooltip: numbered and variant labels", () => {
	it("knows the numbered English variants of a section the parser has", () => {
		for (const l of [
			"Materials", "Material", "Materials #1", "Materials #3", "Ingredients #2", "How to Obtain #1", "How to Obtain #3", "Usage #4",
			"Materials for 10 Scrolls", "Materials for 100", "Beast's Draught Ingredients", "Exchange NPC",
		]) {
			expect(known(l, "us"), l).toBe(true);
		}
	});

	it("knows the numbered and variant Spanish labels", () => {
		const labels = [
			"Cómo fabricar", "Cómo fabricar 1", "Cómo fabricar I", "Cómo fabricar (común)", "Cómo fabricar (armas)", "Cómo fabrica",
			"Uso 1", "Uso 5", "Uso #1", "Cómo capturar", "Material sustituible", "Componentes 1", "Componentes I", "Componentes II", "Componentes 2-1",
			"Componente 1", "Componente I", "Componete", "Cómo obtener 1", "Cómo obtener #1", "Cómo obtener III", "Cómo usar", "Método de uso",
			"Intercambiar 100", "Intercambiar 5", "PNJ de intercambio", "Trueques disponibles", "Componentes de producción en masa",
			"Componentes para 10 unidades", "Material para fabricar 100 pergaminos", "Reutilización", "Efecto especial",
		];
		for (const l of labels) expect(known(l, "es"), l).toBe(true);
	});

	it("still reports a label that has no section", () => {
		for (const l of ["Velocidad", "Santo Manzi", "Requisito"]) expect(known(l, "es"), l).toBe(false);
		for (const l of ["Fury Draught", "Heatable Accessories"]) expect(known(l, "us"), l).toBe(false);
	});

	it("knows the set-effect and bare quantity labels", () => {
		for (const l of ["4-Set Effect", "9-Set Effect", "x2", "x4"]) expect(known(l, "us"), l).toBe(true);
		for (const l of ["Efecto de conjunto (9 piezas)", "Efecto del conjunto (4 piezas)", "Efecto de conjunto", "x2"]) expect(known(l, "es"), l).toBe(true);
	});

	it("files a set effect and a quantity line under the effect with their own label", () => {
		const r = parse(card(["- Description:", "Plain.", "- 4-Set Effect: Sample +1", "- Usage: first", "- x2: Sample item"]), "us");
		expect(r.text.effect).toEqual(["4-Set Effect: Sample +1", "first", "x2: Sample item"]);
		expect(r.unknownLabels).toEqual([]);
	});

	it("puts numbered uses under effect and numbered obtain lines under obtain", () => {
		const r = parse(card(["- Description:", "Plain.", "- Usage #1: first use", "- Usage #2: second use", "- How to Obtain #1: shop line", "- How to Obtain #2: drop line"]), "us");
		expect(r.text.effect).toEqual(["first use", "second use"]);
		expect(r.text.obtain).toContain("shop line");
		expect(r.text.obtain).toContain("drop line");
		expect(r.text.notes).toBeUndefined();
	});

	it("keeps ingredient-style sections out of the text", () => {
		const r = parse(card(["- Description:", "Plain.", "- Materials #1:", "Item A x1", "- Materials #2:", "Item B x2", "- Material: Item C x3"]), "us");
		expect(r.text.notes).toBeUndefined();
		expect(JSON.stringify(r.text)).not.toMatch(/Item [ABC]/);
	});

	it("keeps the Spanish crafting and capture labels in their notes", () => {
		const r = parse(card(["- Descripción:", "Plain.", "- Cómo fabricar (común): step one", "- Cómo capturar: step two"]), "es");
		expect(r.text.notes).toEqual(["Cómo fabricar (común): step one", "Cómo capturar: step two"]);
	});

	it("files an exchange line under the effect with its own label", () => {
		const r = parse(card(["- Descripción:", "Plain.", "- Uso 3: swap", "- Intercambiar 100: [Thing]", "- PNJ de intercambio: someone"]), "es");
		expect(r.text.effect).toEqual(["swap", "Intercambiar 100: Thing", "PNJ de intercambio: someone"]);
		expect(r.unknownLabels).toEqual([]);
	});

	it("keeps the Spanish cooldown label for 'Reutilización'", () => {
		const r = parse(card(["- Descripción:", "Plain.", "- Efecto: something", "- Reutilización: 10 s"]), "es");
		expect(r.text.effect).toContain("Reutilización: 10 s");
	});
});

describe("parseTooltip: a label printed without its dash", () => {
	it("keeps both acquisition paragraphs when the heading starts its own section", () => {
		const r = parse(card(["- Description:", "Plain.", "", "How to Obtain:", "Buy from a vendor.", "", "Also drops from monsters."]), "us");
		expect(r.text).toEqual({ description: "Plain.", obtain: "Buy from a vendor. Also drops from monsters." });
	});

	it("keeps the upgrade paragraph separate from a one-line acquisition section", () => {
		const r = parse(card(["- Description:", "A bow.", "How to Obtain:", "Quest reward", "", "Upgrade instructions."]), "us");
		expect(r.text).toEqual({ description: "A bow.\nUpgrade instructions.", obtain: "Quest reward" });
	});

	it("opens its own section after a one-line one (Smooth Milk Tea)", () => {
		const en = parse(card(["- Description:", "Plain.", "- Duration: 120 min", "- Cooldown: 30 min", "How to Obtain: a sample line"]), "us");
		expect(en.text.effect).toEqual(["Duration: 120 min", "Cooldown: 30 min"]);
		expect(en.text.obtain).toBe("a sample line");
		const es = parse(card(["- Descripción:", "Texto.", "- Duración: 120 min", "Tiempo de reutilización: 30 min", "Cómo obtener: una línea"]), "es");
		expect(es.text.effect).toEqual(["Duración: 120 min", "Tiempo de reutilización: 30 min"]);
		expect(es.text.obtain).toBe("una línea");
	});

	it("keeps a sentence after the value on its own line (Clovers, Bonfire Tool)", () => {
		const r = parse(card(["- Description:", "Plain.", "- Cooldown: 30 min", "Sample items share a cooldown."]), "us");
		expect(r.text.effect).toEqual(["Cooldown: 30 min", "Sample items share a cooldown."]);
	});

	it("leaves the description's own lines and unknown words before a colon alone", () => {
		const r = parse(card(["- Description:", "Plain.", "Usage: part of the story", "- How to Obtain: first", "Second part: still the same text"]), "us");
		expect(r.text.description).toBe("Plain.\nUsage: part of the story");
		expect(r.text.obtain).toBe("first Second part: still the same text");
		expect(r.text.effect).toBeUndefined();
	});

	it("starts new sections inside a description at HTML paragraph breaks", () => {
		const en = parse(card([
			"- Description:",
			"Plain.",
			"",
			'<span style="color: #96d4fc">Usage</span>: Craft a sample item',
			"",
			'<span style="color: #f3d900">How to Obtain:</span>',
			"Complete a quest.",
		]), "us");
		expect(en.text).toEqual({ description: "Plain.", effect: ["Craft a sample item"], obtain: "Complete a quest." });

		const es = parse(card(["- Descripción:", "Texto.", "", "Efecto:", "Crítico +1", "", "Duración: 60 min"]), "es");
		expect(es.text).toEqual({ description: "Texto.", effect: ["Crítico +1", "Duración: 60 min"] });
	});
});
