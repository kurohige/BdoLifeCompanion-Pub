import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Guards the item text imported in Phase C1 (scripts/import_item_text.mjs): every id in
 * items.json and text.en.json is a game id the app uses, and no entry is empty.
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/items");
const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

const ids = readJson("item-ids.json") as { ids: Record<string, number> };
const used = new Set(Object.values(ids.ids).map(String));
const facts = readJson("items.json") as { items: Record<string, { id: number; name: string; grade: number; fetched: string }> };
const text = readJson("text.en.json") as Record<string, { description?: string; effect?: string[]; obtain?: string; notes?: string[] }>;

describe("imported item text", () => {
	it("holds only ids the app uses", () => {
		expect(Object.keys(facts.items).filter((id) => !used.has(id))).toEqual([]);
		expect(Object.keys(text).filter((id) => !used.has(id))).toEqual([]);
	});

	it("keys each fact by its own id and names it", () => {
		for (const [key, f] of Object.entries(facts.items)) {
			expect(String(f.id)).toBe(key);
			expect(f.name.length).toBeGreaterThan(0);
			expect(f.fetched).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		}
	});

	it("has a fact for every text entry and no empty entry", () => {
		for (const [id, t] of Object.entries(text)) {
			expect(facts.items[id], `facts for ${id}`).toBeDefined();
			expect(Object.keys(t).length, `text for ${id}`).toBeGreaterThan(0);
		}
	});

	it("leaves no game placeholder or ingredient label in the text", () => {
		const all = JSON.stringify(text);
		expect(all).not.toContain("{KeyBind");
		expect(all).not.toContain("- Ingredients");
	});

	it("has one thing per effect line: no label or sentence after a duration or cooldown", () => {
		const es = readJson("text.es.json") as typeof text;
		const label = /[\p{L}\d].* (?:How to Obtain|Cooldown|Duration|Cómo obtener|Tiempo de reutilización)\s*:/u;
		const afterTime = /^(?:Duration|Cooldown|Duración|Tiempo de reutilización): \d+ (?:min|sec|s|h)\.? \p{Lu}/u;
		const bad = [...Object.entries(text), ...Object.entries(es)].flatMap(([id, t]) =>
			(t.effect ?? []).filter((l) => label.test(l) || afterTime.test(l)).map((l) => `${id}: ${l}`),
		);
		expect(bad).toEqual([]);
	});
});
