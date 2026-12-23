import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ItemsFile, ItemText, ItemTextFile } from "../models/item-info";
import { splitIngredientLines } from "./item-text";

/**
 * Guards the item text imported in Phase C1 (scripts/import_item_text.mjs): every id in
 * items.json and each language file is a game id the app uses, and no entry is empty.
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/items");
const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

const ids = readJson("item-ids.json") as { ids: Record<string, number> };
const used = new Set(Object.values(ids.ids).map(String));
const facts = readJson("items.json") as ItemsFile;
const en = readJson("text.en.json") as ItemTextFile;
const es = readJson("text.es.json") as ItemTextFile;
const catalogs = Object.entries({ en, es });

function textFields(text: ItemText) {
	return [text.description, text.obtain, text.lore, ...(text.effect ?? []), ...(text.notes ?? [])];
}

function hasLeakedGameText(value: string | undefined): boolean {
	const ingredientHeading = /(?:^|[ \t])-[ \t]*(?:Ingredients?|Ingredientes?|Componentes?)(?:[ \t]*(?:#[ \t]*)?\d+)?[ \t]*(?::|$)/im;
	return value !== undefined && (/\{KeyBind/i.test(value) || ingredientHeading.test(value));
}

describe("imported item text", () => {
	it("recognizes leaked headings and keybinds without matching item names", () => {
		for (const text of [
			"- Ingredients",
			"- Ingredients: Salt x1",
			"- Ingredientes: Sal x1",
			"- Componente:",
			"Cómo obtener\n- Componentes #2: Sal x1",
			"Cómo obtener - Componentes 2: Sal x1",
			"Press {KeyBind:Manufacture}",
		]) {
			expect(hasLeakedGameText(text), text).toBe(true);
		}
		expect(hasLeakedGameText("fabricar Evento - Ingrediente condimentado")).toBe(false);
	});

	it("keeps the gathering crystal lists on separate lines in both languages", () => {
		for (const id of [15101, 15107, 15108, 15109, 15110, 15111, 15116, 15117, 15123, 15124]) {
			const amounts = (entry: ItemTextFile) => {
				const obtain = entry[id].obtain!;
				expect(splitIngredientLines(obtain)).toBe(obtain);
				const [intro, ...rows] = obtain.split("\n");
				expect(intro).not.toMatch(/\bx\d+/);
				expect(rows, String(id)).toHaveLength(id === 15101 ? 4 : 5);
				return rows.map((row) => {
					expect(row).toMatch(/^[^\[\]]+ x\d+$/);
					expect(row.match(/\bx\d+/g)).toHaveLength(1);
					return row.split(" ").at(-1);
				});
			};
			expect(amounts(es)).toEqual(amounts(en));
		}
	});

	it("holds facts only for ids the app uses", () => {
		expect(Object.keys(facts.items).filter((id) => !used.has(id))).toEqual([]);
	});

	it("keys each fact by its own id and names it", () => {
		for (const [key, f] of Object.entries(facts.items)) {
			expect(String(f.id)).toBe(key);
			expect(f.name.length).toBeGreaterThan(0);
			expect(f.fetched).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		}
	});

	describe.each(catalogs)("%s catalog", (_locale, catalog) => {
		const entries = Object.entries(catalog);

		it("holds text only for ids the app uses", () => {
			expect(Object.keys(catalog).filter((id) => !used.has(id))).toEqual([]);
		});

		it("has a fact and visible text for every entry", () => {
			for (const [id, t] of entries) {
				expect(facts.items[id], `facts for ${id}`).toBeDefined();
				expect(textFields(t).some((value) => Boolean(value?.trim())), `text for ${id}`).toBe(true);
			}
		});

		it("leaves no game placeholder or ingredient label in the text", () => {
			const bad = entries.filter(([, entry]) => textFields(entry).some(hasLeakedGameText)).map(([id]) => id);
			expect(bad).toEqual([]);
		});

		it("has one thing per effect line: no label or sentence after a duration or cooldown", () => {
			const label = /[\p{L}\d].* (?:How to Obtain|Cooldown|Duration|Cómo obtener|Tiempo de reutilización)\s*:/u;
			const afterTime = /^(?:Duration|Cooldown|Duración|Tiempo de reutilización): \d+ (?:min|sec|s|h)\.? \p{Lu}/u;
			const bad = entries.flatMap(([id, t]) =>
				(t.effect ?? []).filter((l) => label.test(l) || afterTime.test(l)).map((l) => `${id}: ${l}`),
			);
			expect(bad).toEqual([]);
		});
	});
});
