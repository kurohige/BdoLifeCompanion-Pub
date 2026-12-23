/**
 * Locale parity — reads the shipped message catalogues directly.
 *
 * Spanish drifts silently: a new English key renders as the raw key name (or
 * falls back to English) with no build error, so the gap only shows up when
 * someone switches language. These tests are the tripwire.
 */

import { readFileSync } from "node:fs";
import { isObjectLiteralExpression, isStringLiteral, parseJsonText } from "typescript";
import { describe, expect, it } from "vitest";

type Catalogue = Record<string, string>;

const sources = {
	en: readFileSync(new URL("../../../messages/en.json", import.meta.url), "utf8"),
	es: readFileSync(new URL("../../../messages/es.json", import.meta.url), "utf8"),
};

/** `$schema` is tooling metadata, not a message. */
function messages(raw: unknown): Catalogue {
	const out: Catalogue = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (key === "$schema") continue;
		out[key] = value as string;
	}
	return out;
}

const EN = messages(JSON.parse(sources.en));
const ES = messages(JSON.parse(sources.es));

/** JSON.parse keeps only the last value, so count keys in the syntax tree. */
function duplicateKeys(source: string): string[] {
	const root = parseJsonText("messages.json", source).statements[0]?.expression;
	if (!root || !isObjectLiteralExpression(root)) throw new Error("Expected a message catalogue object");

	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const { name } of root.properties) {
		if (!name || !isStringLiteral(name)) continue;
		if (seen.has(name.text)) duplicates.add(name.text);
		seen.add(name.text);
	}
	return [...duplicates];
}

/** `{ship}`, `{count}`, ... — a dropped placeholder renders as a literal brace. */
function placeholders(text: string): string[] {
	return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

describe("locale parity", () => {
	it.each(Object.entries(sources))("defines each %s key only once", (locale, source) => {
		expect(duplicateKeys(source), `duplicate keys in ${locale}.json`).toEqual([]);
	});

	it("detects repeated keys on one line and decodes escaped key names", () => {
		const source = String.raw`{"name":"\"name\":", "nested":{"name":"inner"}, "n\u0061me":"repeat"}`;
		expect(duplicateKeys(source)).toEqual(["name"]);
	});

	it("translates every English key", () => {
		const missing = Object.keys(EN).filter((k) => !(k in ES));
		expect(missing, `untranslated keys: ${missing.join(", ")}`).toEqual([]);
	});

	it("carries no Spanish key the English catalogue has dropped", () => {
		const orphans = Object.keys(ES).filter((k) => !(k in EN));
		expect(orphans, `orphaned keys: ${orphans.join(", ")}`).toEqual([]);
	});

	it("keeps the same placeholders in both languages", () => {
		const broken: string[] = [];
		for (const [key, text] of Object.entries(EN)) {
			const spanish = ES[key];
			if (spanish === undefined) continue;
			const a = placeholders(text);
			const b = placeholders(spanish);
			if (a.join(",") !== b.join(",")) {
				broken.push(`${key}: en(${a.join(",")}) vs es(${b.join(",")})`);
			}
		}
		expect(broken, broken.join("\n")).toEqual([]);
	});

	it("leaves no message empty", () => {
		for (const [key, text] of Object.entries(ES)) {
			expect(text.trim(), `empty Spanish message: ${key}`).not.toBe("");
		}
	});
});
