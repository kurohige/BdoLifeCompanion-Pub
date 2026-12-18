import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseGameDescription } from "./item-text";
import { parseTooltip, htmlToBlocks, type TooltipLang } from "./item-tooltip";

/**
 * Leftovers measured on the real cache (scan 2026-12-15). Real pages are in scripts/fixtures/item-tooltip/;
 * this file holds no game prose beyond what the fixtures print and compares with their own text.
 *   10006 (es): Caphras panel + enhancement type/chance block + the fairy-food line
 *   1389 (us, es): "※" / "•" note lines under the ingredient summary
 *   16242 (es): a box contents list; a bracket missing in the description's list
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../scripts/fixtures/item-tooltip");
const read = (id: number, lang: TooltipLang) => fs.readFileSync(path.join(dir, `${id}-${lang}.html`), "utf8");
const parse = (html: string, lang: TooltipLang) => parseTooltip(html, lang, parseGameDescription);

describe("the Caphras / enhancement panel", () => {
	it("is UI state: nothing of it reaches the description (es)", () => {
		const r = parse(read(10006, "es"), "es");
		const d = r.text.description ?? "";
		for (const word of ["Caphras", "Caphranita", "Requisitos", "Siguiente nivel", "Tipo de Refuerzo", "Oportunidad de mejora"]) expect(d).not.toContain(word);
		expect(r.unknownLabels).not.toContain("Tipo de Refuerzo");
	});
	it("a real description that merely mentions Caphras stays", () => {
		const html = read(10006, "es").replace(/(- Descripci[oó]n:\s*(?:<br>)?)/, "$1Hecho por Caphras. ");
		expect(parse(html, "es").text.description ?? "").toContain("Hecho por Caphras.");
	});
});

describe("the fairy-food line", () => {
	it("is dropped: not in the lore, not in the notes (es)", () => {
		const r = parse(read(10006, "es"), "es");
		expect(r.text.lore ?? "").not.toContain("Fairy");
		expect((r.text.notes ?? []).join("\n")).not.toContain("Fairy");
	});
});

describe("note lines outside the labelled block", () => {
	for (const lang of ["us", "es"] as const) {
		it(`move to the notes without their marker (${lang}) and are not said twice`, () => {
			const r = parse(read(1389, lang), lang);
			expect(r.text.lore ?? "").not.toMatch(/^[※•]/m);
			const notes = r.text.notes ?? [];
			expect(notes.some((n) => /^[※•]/.test(n))).toBe(false);
			expect(new Set(notes).size).toBe(notes.length);
			// the loose lines are the page's own: each one is a block line starting with the marker
			const marked = htmlToBlocks(read(1389, lang)).flat().filter((l) => /^[※•]/.test(l)).map((l) => l.replace(/^[※•]\s*/, ""));
			for (const m of marked) expect(notes.join("\n")).toContain(m.replace(/\s+/g, " ").slice(0, 30));
		});
	}
});

describe("a box contents list", () => {
	it("stays in the lore: its quantities are not in the description's list (es)", () => {
		const r = parse(read(16242, "es"), "es");
		expect(r.text.lore ?? "").toContain("Obtendrás uno de los siguientes");
	});
	it("a bracket the page lost is put back (es)", () => {
		const html = read(16242, "es");
		expect(htmlToBlocks(html).flat().some((l) => l === "Pendiente de ballena]")).toBe(true);
		const r = parse(html, "es");
		expect(r.text.description ?? "").toContain("Pendiente de ballena");
		expect(r.text.description ?? "").not.toMatch(/[\[\]]/);
	});
});

describe("an HTML entity without its semicolon", () => {
	it("decodes a decimal one", () => {
		const blocks = htmlToBlocks("<div>AP doesn&#39t decrease and it&#39;s fine</div>");
		expect(blocks[0][0]).toBe("AP doesn't decrease and it's fine");
	});
});
