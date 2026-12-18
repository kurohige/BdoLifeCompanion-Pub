import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseGameDescription } from "./item-text";
import { parseTooltip, parseSubstitutionLine, htmlToBlocks, cardOf, type TooltipLang } from "./item-tooltip";

/**
 * Misfilings found by scripts/scan_item_tooltips.mjs against the full cache (2026-12-15). Real pages
 * are in scripts/fixtures/item-tooltip/ (this file is public and holds no game prose; it compares
 * the parse with the fixture's own text at runtime):
 *   930611 (us) and 10081 (es): equipment with an enhancement-slot block above the labelled one
 *   575 (us) and 16001 (es): an item exchange list ("arrow, badge, - Name x1")
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../scripts/fixtures/item-tooltip");
const parse = (html: string, lang: TooltipLang) => parseTooltip(html, lang, parseGameDescription);
const fixture = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
const page = (id: number, lang: TooltipLang) => {
	const html = fixture(`${id}-${lang}.html`);
	return { html, r: parse(html, lang) };
};

describe("an equipment page", () => {
	for (const { id, lang } of [
		{ id: 930611, lang: "us" as const },
		{ id: 10081, lang: "es" as const },
	]) {
		it(`${id} (${lang}) takes the description from the labelled block, not the enhancement slots`, () => {
			const { html, r } = page(id, lang);
			const blocks = htmlToBlocks(cardOf(html));
			const labelled = blocks.find((b) => /^-\s*(?:Description|Descripci[oó]n):$/.test(b[0]))!;
			const expected = labelled[1].replace(/\[([^\]]+)\]/g, "$1");
			// The slot block: a title over lines that all start with a dash.
			const slots = blocks.find((b) => b.length > 1 && !b[0].startsWith("-") && b.slice(1).every((l) => /^-\s/.test(l)) && !b.some((l) => /:/.test(l)))!;
			expect(slots).toBeTruthy();
			expect(r.text.description).toBe(expected);
			for (const line of slots) {
				expect(r.text.description ?? "").not.toContain(line);
				expect((r.text.notes ?? []).join("\n")).not.toContain(line);
				expect(r.text.lore ?? "").not.toContain(line);
			}
			expect(r.text.lore ?? "").not.toMatch(/-\s*(?:Description|Descripci[oó]n):/);
			expect(r.text.lore ?? "").not.toMatch(/\bx\s*0\b/);
		});
	}

	it("keeps the first labelled-looking block when no label is known", () => {
		const html = fixture("930611-us.html")
			.replace(/- Description:/g, "- Zzz:")
			.replace(/- Usage :/g, "- Yyy :")
			.replace(/- How to Obtain :/g, "- Xxx :");
		const r = parse(html, "us");
		expect(r.ok).toBe(true);
		expect(r.unknownLabels).toContain("Zzz");
	});
});

describe("an exchange list", () => {
	for (const { id, lang } of [
		{ id: 575, lang: "us" as const },
		{ id: 16001, lang: "es" as const },
	]) {
		it(`${id} (${lang}) leaves no marker and no list in any field`, () => {
			const { html, r } = page(id, lang);
			expect(html).toContain("&#8594;");
			const all = JSON.stringify(r.text);
			expect(all).not.toMatch(/\\u000[12]/);
			expect(all).not.toContain("→");
			expect(r.facts.onMarket).toBe(true);
		});
	}

	it("htmlToBlocks reads the quantity marker after an arrow", () => {
		const html =
			'<div>→ <div class="iconset_wrapper_small"><a href="/x"><div class="icon_wrapper"><img></div><div class="quantity_small">3</div></a></div> - Some Item x1</div>';
		expect(htmlToBlocks(html).flat().join("\n")).not.toMatch(/[\u0001\u0002]/);
	});
});

describe("the confirm dialog block", () => {
	it("is not lore (English)", () => {
		const html = fixture("9213-us.html").replace('<hr class="tooltiphr">In-game', '<hr class="tooltiphr">Using the item will apply its effects.<br>Continue?<hr class="tooltiphr">In-game');
		expect(html).toContain("Continue?");
		expect(parse(html, "us").text.lore ?? "").not.toContain("Continue?");
	});
	it("is not lore (Spanish)", () => {
		const html = fixture("9213-es.html").replace('<hr class="tooltiphr">Precio de mercado', '<hr class="tooltiphr">El efecto se activa al usarlo.<br>¿Seguro que quieres continuar?<hr class="tooltiphr">Precio de mercado');
		expect(html).toContain("continuar?");
		expect(parse(html, "es").text.lore ?? "").not.toContain("continuar?");
	});
});

describe("parseSubstitutionLine: thousands separators and a lower-case or", () => {
	it("reads x1,000 and strips the comma", () => {
		expect(parseSubstitutionLine("Item A x100 OR Item B x1,000")).toEqual([
			{ name: "Item A", amount: 100 },
			{ name: "Item B", amount: 1000 },
		]);
	});
	it("splits an English lower-case or after an amount", () => {
		expect(parseSubstitutionLine("Alpha x5 or Beta Alpha x2 or Gamma x1")).toEqual([
			{ name: "Alpha", amount: 5 },
			{ name: "Beta Alpha", amount: 2 },
			{ name: "Gamma", amount: 1 },
		]);
	});
	it("does not split a name that holds or", () => {
		expect(parseSubstitutionLine("Floor or Door x2")).toBeNull();
		expect(parseSubstitutionLine("Corn x5")).toBeNull();
	});
});

/** Puts a line at the start of the block that holds the lore, as the real pages do. */
const withLeadingLine = (html: string, lore: string, line: string): string => {
	const at = html.lastIndexOf('<hr class="tooltiphr">', html.indexOf(lore.slice(0, 12))) + '<hr class="tooltiphr">'.length;
	return `${html.slice(0, at)}${line}<br>${html.slice(at)}`;
};

describe("lore that repeats the page", () => {
	it("drops a lore equal to the description", () => {
		const html = fixture("9213-us.html");
		const base = parse(html, "us");
		const lore = base.text.lore!.split("\n")[0];
		const same = parse(html.replace(lore, base.text.description!.split("\n")[0]), "us");
		expect(same.text.lore === undefined || same.text.lore !== same.text.description).toBe(true);
	});
	it("drops a leading method line whose value the page already states elsewhere", () => {
		const html = fixture("9213-us.html");
		const base = parse(html, "us");
		const lore = base.text.lore!.split("\n")[0];
		// The value is a phrase the description already holds.
		const value = base.text.description!.split("\n")[0];
		const r = parse(withLeadingLine(html, lore, `Crafting Method: ${value}`), "us");
		expect(r.text.lore).not.toContain("Crafting Method");
		expect(r.text.lore!.split("\n")[0]).toBe(lore);
	});
	it("keeps a leading method line whose value is stated nowhere else (Spanish too)", () => {
		for (const [file, lang, label] of [
			["9213-us.html", "us", "Crafting Method"],
			["9213-es.html", "es", "C\u00f3mo obtener"],
		] as const) {
			const html = fixture(file);
			const lore = parse(html, lang).text.lore!.split("\n")[0];
			const r = parse(withLeadingLine(html, lore, `${label}: Zorblax Quuxing`), lang);
			expect(r.text.lore!.split("\n")[0]).toBe(`${label}: Zorblax Quuxing`);
			expect(r.text.lore).toContain(lore);
		}
	});
});
