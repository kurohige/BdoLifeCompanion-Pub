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
		expect(inWeightFault("2026-12-16T00:00:00Z")).toBe(true);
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

describe("the 2026-12-22 x256 fault", () => {
	const first = "2026-12-22T09:29:49.694Z";
	const last = "2026-12-22T09:30:13.153Z";
	const before = "2026-12-22T09:29:49.693Z";
	const after = "2026-12-22T09:30:13.154Z";

	it("corrects the verified batch from the first through the last millisecond", () => {
		expect(correctWeight(128.01, first)).toBe(0.5);
		expect(correctWeight(25.61, first)).toBe(0.1);
		expect(correctWeight(76.8, last)).toBe(0.3);
		expect(correctWeight(76.81, last)).toBe(0.3);
		expect(correctWeight(128.01, before)).toBe(128.01);
		expect(correctWeight(76.8, after)).toBe(76.8);
	});

	it("prefers unaffected weights and keeps English first among corrected weights", () => {
		const faulty = { weight: 128.01, fetchedAt: first };
		const unaffected = { weight: 0.6, fetchedAt: after };
		expect(resolveWeight(faulty, unaffected)).toEqual({ weight: 0.6, source: "es" });
		expect(resolveWeight(unaffected, faulty)).toEqual({ weight: 0.6, source: "us" });
		expect(resolveWeight(undefined, faulty)).toEqual({ weight: 0.5, source: "es-corrected" });
		expect(resolveWeight(faulty, { weight: 25.61, fetchedAt: "2026-12-17T18:18:51.963Z" })).toEqual({ weight: 0.5, source: "us-corrected" });
		expect(weightsDisagree(faulty, { weight: 0.5, fetchedAt: after })).toBe(false);
	});
});

describe("the verified English barter batch", () => {
	const first = "2026-12-22T10:46:48.126Z";
	const last = "2026-12-22T10:56:26.977Z";
	const before = "2026-12-22T10:46:48.125Z";
	const after = "2026-12-22T10:56:26.978Z";

	it("corrects the wrapped weight only for the matching items and fetch window", () => {
		expect(correctWeight(82503.27, first, 800201, "us")).toBe(2000);
		expect(correctWeight(82503.27, last, 800248, "us")).toBe(2000);
		expect(correctWeight(82503.27, before, 800201, "us")).toBe(82503.27);
		expect(correctWeight(82503.27, after, 800248, "us")).toBe(82503.27);
		expect(correctWeight(82503.27, first, 800201, "es")).toBe(82503.27);
		expect(correctWeight(82503.27, first, 800200, "us")).toBe(322.28);
		expect(correctWeight(82503.27, first, 800249, "us")).toBe(322.28);
		expect(correctWeight(82503.28, first, 800201, "us")).toBe(322.28);
		expect(correctWeight(25600, first, 800001, "us")).toBe(100);
	});

	it("prefers an unaffected page and uses the same correction in diagnostics", () => {
		const faulty = { weight: 82503.27, fetchedAt: first };
		const clean = { weight: 2000, fetchedAt: after };
		expect(resolveWeight(faulty, undefined, 800201)).toEqual({ weight: 2000, source: "us-corrected" });
		expect(resolveWeight(faulty, clean, 800201)).toEqual({ weight: 2000, source: "es" });
		expect(weightsDisagree(faulty, clean, 800201)).toBe(false);
		expect(weightsDisagree(faulty, clean, 800200)).toBe(true);
	});
});

describe("the verified Spanish barter batch", () => {
	const first = "2026-12-22T10:56:30.001Z";
	const last = "2026-12-22T11:07:10.724Z";
	const before = "2026-12-22T10:56:30.000Z";
	const after = "2026-12-22T11:07:10.725Z";

	it("corrects the verified Spanish interval and respects language and time boundaries", () => {
		expect(correctWeight(82503.27, first, 800201, "es")).toBe(2000);
		expect(correctWeight(82503.27, last, 800248, "es")).toBe(2000);
		expect(correctWeight(82503.27, before, 800201, "es")).toBe(82503.27);
		expect(correctWeight(82503.27, after, 800248, "es")).toBe(82503.27);
		expect(correctWeight(82503.27, first, 800201, "us")).toBe(82503.27);
		expect(correctWeight(25600, first, 800001, "es")).toBe(100);
	});

	it("agrees with corrected English weights and prefers clean English pages", () => {
		const us = { weight: 82503.27, fetchedAt: "2026-12-22T10:46:48.126Z" };
		const es = { weight: 82503.27, fetchedAt: first };
		expect(resolveWeight(undefined, es, 800201)).toEqual({ weight: 2000, source: "es-corrected" });
		expect(resolveWeight(us, es, 800201)).toEqual({ weight: 2000, source: "us-corrected" });
		expect(resolveWeight({ weight: 2000, fetchedAt: after }, es, 800201)).toEqual({ weight: 2000, source: "us" });
		expect(weightsDisagree(us, es, 800201)).toBe(false);
	});
});

describe("the verified treasure batches", () => {
	it.each([
		["us", "es", "11:17:04.232", "11:17:04.233", "11:17:16.187", "11:17:16.188"],
		["es", "us", "11:17:19.150", "11:17:19.151", "11:17:37.259", "11:17:37.260"],
	] as const)("corrects only the %s batch within its verified interval", (lang, other, before, first, last, after) => {
		const fetchedAt = (time: string) => `2026-12-22T${time}Z`;
		expect(correctWeight(76.8, fetchedAt(before), 44273, lang)).toBe(76.8);
		expect(correctWeight(76.8, fetchedAt(first), 44273, lang)).toBe(0.3);
		expect(correctWeight(76.8, fetchedAt(last), 44279, lang)).toBe(0.3);
		expect(correctWeight(76.8, fetchedAt(after), 44279, lang)).toBe(76.8);
		expect(correctWeight(76.8, fetchedAt(first), 44273, other)).toBe(76.8);
		expect(correctWeight(82503.27, fetchedAt(first), 800201, lang)).toBe(322.28);
	});
});

describe("the 2026-12-23 tooltip batch", () => {
	it.each([
		["us", "es", "11.319", "11.320", "15.944", "15.945"],
		["es", "us", "16.958", "16.959", "25.199", "25.200"],
		["us", "es", "28.075", "28.076", "33.106", "33.107"],
		["es", "us", "35.108", "35.109", "40.165", "40.166"],
	] as const)("corrects only the %s pages within their verified interval", (lang, other, before, first, last, after) => {
		const fetchedAt = (seconds: string) => `2026-12-23T20:54:${seconds}Z`;
		expect(correctWeight(25.61, fetchedAt(before), undefined, lang)).toBe(25.61);
		expect(correctWeight(25.61, fetchedAt(first), undefined, lang)).toBe(0.1);
		expect(correctWeight(25.61, fetchedAt(last), undefined, lang)).toBe(0.1);
		expect(correctWeight(25.61, fetchedAt(after), undefined, lang)).toBe(25.61);
		expect(correctWeight(25.61, fetchedAt(first), undefined, other)).toBe(25.61);
	});

	it("rounds both 790694 pages to zero at two-decimal precision", () => {
		const us = { weight: 0.03, fetchedAt: "2026-12-23T20:54:28.076Z" };
		const es = { weight: 0.03, fetchedAt: "2026-12-23T20:54:35.109Z" };
		expect(resolveWeight(us, es, 790694)).toEqual({ weight: 0, source: "us-corrected" });
		expect(weightsDisagree(us, es, 790694)).toBe(false);
	});
});

describe("the 2026-12-23 Spanish backfill", () => {
	it("corrects Spanish weights from the first through the last verified fetch", () => {
		const first = "2026-12-23T21:06:57.313Z";
		const last = "2026-12-23T21:14:44.792Z";
		expect(correctWeight(25.61, first, undefined, "es")).toBe(0.1);
		expect(correctWeight(25.61, last, undefined, "es")).toBe(0.1);
		expect(correctWeight(25.61, "2026-12-23T21:06:57.312Z", undefined, "es")).toBe(25.61);
		expect(correctWeight(25.61, "2026-12-23T21:14:44.793Z", undefined, "es")).toBe(25.61);
		expect(correctWeight(25.61, first, undefined, "us")).toBe(25.61);
	});

	it("prefers an unaffected English page and preserves its weight precision", () => {
		const us = { weight: 0.0999, fetchedAt: "2026-12-23T21:06:57.313Z" };
		const es = { weight: 25.61, fetchedAt: "2026-12-23T21:06:57.313Z" };
		expect(resolveWeight(undefined, es)).toEqual({ weight: 0.1, source: "es-corrected" });
		expect(resolveWeight(us, es)).toEqual({ weight: 0.0999, source: "us" });
		expect(weightsDisagree(us, es)).toBe(false);
	});
});
