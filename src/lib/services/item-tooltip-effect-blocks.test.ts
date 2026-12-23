import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseGameDescription } from "./item-text";
import { parseTooltip, htmlToBlocks, cardOf, type TooltipLang } from "./item-tooltip";

/**
 * The "NPC:" and effect blocks that opened the lore (scan 2026-12-15). Real pages are in
 * scripts/fixtures/item-tooltip/; this file holds no game prose and compares with the fixture's own text.
 *   1201 (us, es): "NPC:" over the item's own name
 *   930611 (us): "Item Effect"; 10006 (es): "Efecto de objeto" + "- Efecto de mejora"; 10815 (es): "Efecto de conjunto (2 piezas)"
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../scripts/fixtures/item-tooltip");
const read = (id: number, lang: TooltipLang) => fs.readFileSync(path.join(dir, `${id}-${lang}.html`), "utf8");
const parse = (html: string, lang: TooltipLang) => parseTooltip(html, lang, parseGameDescription);
const blockStarting = (html: string, re: RegExp) => htmlToBlocks(cardOf(html)).find((b, i) => i > 0 && re.test(b[0]))!;

describe("an NPC title over the item's own name", () => {
	for (const lang of ["us", "es"] as const) {
		it(`is dropped (${lang}): the name is the page's own`, () => {
			const html = read(1201, lang);
			const npc = blockStarting(html, /^NPC:/);
			expect(npc).toHaveLength(2);
			const r = parse(html, lang);
			expect(r.text.lore ?? "").not.toContain("NPC");
			expect((r.text.notes ?? []).join("\n")).not.toContain("NPC");
		});
	}
	it("keeps a different name as a note", () => {
		const html = read(1201, "us");
		const npc = blockStarting(html, /^NPC:/);
		const other = html.replace(new RegExp(`(NPC:[\\s\\S]*?)${npc[1].replace(/^-\s*/, "")}`), "$1Zorblax Placed Thing");
		const r = parse(other, "us");
		expect(r.text.notes).toContain("NPC: Zorblax Placed Thing");
		expect(r.text.lore ?? "").not.toContain("NPC");
	});
});

describe("effect blocks", () => {
	it("Item Effect (us) goes to the effect list, without its title", () => {
		const html = read(930611, "us");
		const block = blockStarting(html, /^Item Effect/);
		const r = parse(html, "us");
		expect(r.text.effect).toEqual(expect.arrayContaining(block.slice(1)));
		expect(r.text.effect).not.toContain(block[0]);
		expect(r.text.lore ?? "").not.toContain(block[1]);
	});
	it("Efecto de objeto and Efecto de mejora (es) go to the effect list", () => {
		const html = read(10006, "es");
		const block = blockStarting(html, /^Efecto de objeto/);
		const r = parse(html, "es");
		const bare = (s: string) => s.replace(/^-\s*/, "").replace(/\[([^\]]+)\]/g, "$1");
		for (const l of block.slice(1)) expect(r.text.effect).toContain(bare(l));
		expect(r.text.effect).not.toContain(block[0]);
		expect(r.text.lore ?? "").not.toContain(block[1]);
	});
	it("a set bonus keeps its title, which says how many pieces (es)", () => {
		const html = read(10815, "es");
		const block = blockStarting(html, /^Efecto de conjunto/);
		const r = parse(html, "es");
		expect(r.text.effect).toContain(block[0]);
		expect(r.text.lore ?? "").not.toContain(block[0]);
	});
	it.each(["2-Set Effect", "Set Effect", "Sample Accessory 3-Set Effect"])("keeps %s in effects (us)", (heading) => {
		const html = read(930611, "us").replace("Item Effect", heading);
		const block = blockStarting(html, new RegExp(`^${heading}$`));
		const r = parse(html, "us");
		expect(r.text.effect).toEqual(expect.arrayContaining(block));
		expect(r.text.lore ?? "").not.toContain(heading);
	});
	it("separates a set bonus printed on one line inside the description (es)", () => {
		const bonus = "Efecto de conjunto (9 piezas): Puntos +5";
		const html = `<div>ID: 1</div><div id="item_name">Mueble de prueba</div><hr>- Descripción:<br>Un mueble.<br>${bonus}<hr>`;
		const r = parse(html, "es");
		expect(r.text.description).toBe("Un mueble.");
		expect(r.text.effect).toEqual([bonus]);
	});
});
