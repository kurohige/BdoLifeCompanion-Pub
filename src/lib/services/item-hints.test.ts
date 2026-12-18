import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXCHANGED_FOR_FRUIT_OF_NATURE, exchangesForFruitOfNature } from "./item-hints";
import { getMaterialExplanation } from "$lib/constants/materials";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data/items");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const ids = read("item-ids.json").ids as Record<string, number>;
const text = read("text.en.json") as Record<string, { effect?: string[] }>;

describe("the old fruits hint", () => {
	it("is on exactly the items whose stored text names the exchange", () => {
		const said = Object.keys(ids).filter((name) =>
			text[String(ids[name])]?.effect?.some((line) => /^exchange\b.*black spirit.*\bfruit of nature\b/i.test(line)),
		);
		expect(said).toHaveLength(8);
		expect([...EXCHANGED_FOR_FRUIT_OF_NATURE].sort()).toEqual(said.sort());
	});

	it("shows for those names in any case, and for nothing else", () => {
		const shown = Object.keys(ids).filter(exchangesForFruitOfNature);
		expect(shown.sort()).toEqual([...EXCHANGED_FOR_FRUIT_OF_NATURE].sort());
		expect(exchangesForFruitOfNature("Fruit of Abundance")).toBe(true);
		for (const name of ["Fruit of Nature", "Trace of Nature", "Trace of Battle", "Trace of Memory", "Essence of Abundance"]) {
			expect(exchangesForFruitOfNature(name), name).toBe(false);
		}
	});

	it("no material tooltip says any fruit or any trace will do", () => {
		expect(getMaterialExplanation("Fruit of Nature")).toBeNull();
		expect(getMaterialExplanation("Fruits of Nature")).toBeNull();
		expect(getMaterialExplanation("Trace of Nature")).not.toMatch(/any trace/i);
	});
});
