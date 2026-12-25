import { describe, expect, it } from "vitest";
import { isLaterOccurrence, nextWeekdayClock, occurrencesAround, repeatOf, repeatStep } from "./note-repeat";

// Local-time construction: independent of the zone the suite runs in. 2026-12-13 is a Sunday.
const at = (d: number, h: number, min = 0, month = 11) => new Date(2026, month, d, h, min).getTime();
const HOUR = 3_600_000;

describe("occurrencesAround", () => {
	it("has no last one while the first is ahead", () => {
		expect(occurrencesAround(at(13, 18), "daily", at(13, 10))).toEqual({ last: null, next: at(13, 18) });
	});
	it("counts the exact minute as come", () => {
		expect(occurrencesAround(at(13, 18), "daily", at(13, 18))).toEqual({ last: at(13, 18), next: at(14, 18) });
	});
	it("skips to the latest after days away", () => {
		expect(occurrencesAround(at(1, 9), "daily", at(13, 10))).toEqual({ last: at(13, 9), next: at(14, 9) });
		expect(occurrencesAround(at(1, 9), "daily", at(13, 8))).toEqual({ last: at(12, 9), next: at(13, 9) });
		expect(occurrencesAround(at(3, 10), "weekly", at(13, 10))).toEqual({ last: at(10, 10), next: at(17, 10) });
	});
	it("keeps the clock time through a whole year, clock changes included", () => {
		const start = new Date(2026, 0, 1, 9, 30).getTime();
		for (let day = 1; day < 365; day += 1) {
			const { next } = occurrencesAround(start, "daily", new Date(2026, 0, day, 12).getTime());
			const d = new Date(next);
			expect([d.getHours(), d.getMinutes()]).toEqual([9, 30]);
			expect(next).toBe(new Date(2026, 0, day + 1, 9, 30).getTime());
		}
	});
});

describe("repeatStep", () => {
	it("rings at its time, stays due for an hour, then moves on", () => {
		const when = at(13, 18);
		expect(repeatStep(when, false, "daily", when - 1)).toBeNull();
		expect(repeatStep(when, false, "daily", when)).toEqual({ kind: "ring", when });
		expect(repeatStep(when, true, "daily", when + HOUR - 1)).toBeNull();
		expect(repeatStep(when, true, "daily", when + HOUR)).toEqual({ kind: "move", when: at(14, 18) });
	});
	it("rings once for the latest missed time, whether or not the first one rang", () => {
		expect(repeatStep(at(10, 9), false, "daily", at(13, 10))).toEqual({ kind: "ring", when: at(13, 9) });
		expect(repeatStep(at(10, 9), true, "daily", at(13, 10))).toEqual({ kind: "ring", when: at(13, 9) });
	});
	it("moves a weekly one by a week", () => {
		expect(repeatStep(at(10, 9), true, "weekly", at(13, 10))).toEqual({ kind: "move", when: at(17, 9) });
	});
});

describe("nextWeekdayClock", () => {
	const now = at(13, 10);
	it.each([
		["later today", 0, 18, at(13, 18)],
		["today but past: next week", 0, 9, at(20, 9)],
		["this very minute: next week", 0, 10, at(20, 10)],
		["Thursday", 4, 9, at(17, 9)],
		["Saturday", 6, 9, at(19, 9)],
	])("%s", (_name, weekday, hour, expected) => {
		expect(nextWeekdayClock(weekday, hour, 0, now)).toBe(expected);
	});
});

it("tells a later occurrence from a time the user picked", () => {
	expect(isLaterOccurrence(at(13, 9), at(15, 9), "daily")).toBe(true);
	expect(isLaterOccurrence(at(13, 9), at(15, 9), "weekly")).toBe(false);
	expect(isLaterOccurrence(at(13, 9), at(20, 9), "weekly")).toBe(true);
	expect(isLaterOccurrence(at(13, 9), at(14, 10), "daily")).toBe(false);
	expect(isLaterOccurrence(at(13, 9), at(13, 9), "daily")).toBe(false);
	expect(isLaterOccurrence(at(13, 9), at(12, 9), "daily")).toBe(false);
});

it("reads an unknown repeat as none", () => {
	expect(repeatOf({ repeat: "daily" })).toBe("daily");
	expect(repeatOf({})).toBeNull();
	expect(repeatOf({ repeat: "monthly" as never })).toBeNull();
});
