import { describe, expect, it } from "vitest";
import { parseTooltip, parseWeightNumber } from "./item-tooltip";
import { parseGameDescription } from "./item-text";
import { correctWeight, inWeightFault, resolveWeight, weightsDisagree } from "./item-crawl";

const page = (header: string) =>
	'<div class="card item_info"><div class="card-header">ID: 7<div class="item_title item_grade_2" id="item_name"><b>X</b></div></div><div class="card-body"><table><tr><td class="icon_cell"></td><td class="titles_cell">\nType<br>' +
	header +
	'\n</td></tr><tr><td colspan="2"><hr class="tooltiphr">- Description:<br>Plain.<hr class="tooltiphr"></td></tr></table></div></div>';

describe("parseWeightNumber", () => {
	it("reads every notation", () => {
		expect(parseWeightNumber("0.10")).toBe(0.1);
		expect(parseWeightNumber("3,225.60")).toBe(3225.6);
		expect(parseWeightNumber("3.225,60")).toBe(3225.6);
		expect(parseWeightNumber("25,5")).toBe(25.5);
		expect(parseWeightNumber("1,234")).toBe(1234);
		expect(parseWeightNumber("12")).toBe(12);
		expect(parseWeightNumber("abc")).toBeUndefined();
	});
});

describe("header weight", () => {
	const w = (h: string, lang: "us" | "es" = "us") => {
		const r = parseTooltip(page(h), lang, parseGameDescription);
		return r.ok ? r.facts.weight : "not ok";
	};
	it("parses a thousands separator and a decimal comma", () => {
		expect(w("Weight: 3,225.60 LT")).toBe(3225.6);
		expect(w("Peso: 12,60 LT", "es")).toBe(12.6);
	});
	it("never reads a Weight Limit effect", () => {
		expect(w("Weight Limit +50 LT")).toBeUndefined();
	});
});

describe("the 2026-12-17 x256 fault", () => {
	const bad = "2026-12-17T18:18:51.963Z";
	const good = "2026-12-15T09:57:06.067Z";
	it("only corrects inside the window", () => {
		expect(inWeightFault(bad)).toBe(true);
		expect(inWeightFault(good)).toBe(false);
		expect(inWeightFault("2026-12-18T00:00:00Z")).toBe(false);
		expect(inWeightFault(undefined)).toBe(false);
		expect(correctWeight(3225.6, bad)).toBe(12.6);
		expect(correctWeight(25.61, bad)).toBe(0.1);
		expect(correctWeight(2.54, bad)).toBe(0.01);
		expect(correctWeight(0.03, bad)).toBe(0);
		expect(correctWeight(25.61, "2026-12-20T00:00:00Z")).toBe(25.61);
	});
	it("prefers a page outside the window, else corrects", () => {
		expect(resolveWeight({ weight: 25.61, fetchedAt: bad }, { weight: 0.1, fetchedAt: good })).toEqual({ weight: 0.1, source: "es" });
		expect(resolveWeight({ weight: 0.1, fetchedAt: good }, { weight: 25.61, fetchedAt: bad })).toEqual({ weight: 0.1, source: "us" });
		expect(resolveWeight({ weight: 25.61, fetchedAt: bad }, { weight: 25.61, fetchedAt: bad })).toEqual({ weight: 0.1, source: "us-corrected" });
		expect(resolveWeight({ weight: 25.61, fetchedAt: bad })).toEqual({ weight: 0.1, source: "us-corrected" });
		expect(resolveWeight({ weight: 25.61, fetchedAt: "2027-01-02T00:00:00Z" })).toEqual({ weight: 25.61, source: "us" });
		expect(resolveWeight().source).toBe("none");
	});
	it("flags a disagreement after correction", () => {
		expect(weightsDisagree({ weight: 25.61, fetchedAt: bad }, { weight: 0.1, fetchedAt: good })).toBe(false);
		expect(weightsDisagree({ weight: 25.61, fetchedAt: good }, { weight: 0.1, fetchedAt: good })).toBe(true);
		expect(weightsDisagree({ weight: 1 }, undefined)).toBe(false);
	});
});
