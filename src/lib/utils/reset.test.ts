import { describe, expect, it } from "vitest";
import { formatResetCountdown, getNextDailyReset, getNextWeeklyReset, getNextWidgetReset } from "./reset";

describe("reset countdown at the Sunday boundary", () => {
	it("shows a minute remaining until both resets actually arrive", () => {
		const reset = Date.parse("2026-12-13T00:00:00Z");
		for (const remaining of [60_000, 59_999, 1]) {
			const now = new Date(reset - remaining);
			for (const next of [getNextDailyReset(now), getNextWeeklyReset(now)]) {
				expect(formatResetCountdown(next.getTime() - now.getTime())).toBe("1m");
			}
		}
		expect(formatResetCountdown(0)).toBe("0m");
	});
});

describe("the Medium widget's next reset", () => {
	it.each([
		["NA", "2026-01-03T01:00:00Z", "2026-01-03T02:00:00Z"],
		["NA", "2026-07-04T00:30:00Z", "2026-07-04T01:00:00Z"],
		["EU", "2026-03-29T00:30:00Z", "2026-03-29T18:00:00Z"],
		["EU", "2026-10-25T00:30:00Z", "2026-10-25T19:00:00Z"],
	] as const)("shows the %s node war when it falls before daily reset (%s)", (region, now, at) => {
		expect(getNextWidgetReset(new Date(now), region)).toEqual({ kind: "nodeWar", at: Date.parse(at) });
	});

	it.each([
		["NA", "2026-01-04T01:30:00Z", "daily", "2026-01-05T00:00:00Z"], // Saturday in NA
		["SA", "2026-07-02T23:59:00Z", "daily", "2026-07-03T00:00:00Z"], // war at reset
		["SA", "2026-07-04T23:59:00Z", "weekly", "2026-07-05T00:00:00Z"],
		["NA", "2026-07-04T01:00:00Z", "weekly", "2026-07-05T00:00:00Z"], // war just started
	] as const)("shows the %s reset on %s", (region, now, kind, at) => {
		expect(getNextWidgetReset(new Date(now), region)).toEqual({ kind, at: Date.parse(at) });
	});

	it.each([
		["Sunday", "2026-06-28"],
		["Monday", "2026-06-29"],
		["Tuesday", "2026-06-30"],
		["Wednesday", "2026-07-01"],
		["Thursday", "2026-07-02"],
		["Friday", "2026-07-03"],
		["winter Wednesday", "2026-12-23"],
	])("shows the MENA Node War on %s at 21:00 UTC+3", (_day, date) => {
		const now = new Date(`${date}T20:59:59.999+03:00`);
		expect(getNextWidgetReset(now, "MENA")).toEqual({
			kind: "nodeWar",
			at: Date.parse(`${date}T18:00:00Z`),
		});
	});

	it.each([
		["the exact start", "2026-07-03T18:00:00Z", "daily", "2026-07-04T00:00:00Z"],
		["after the start", "2026-07-03T18:00:00.001Z", "daily", "2026-07-04T00:00:00Z"],
		["Saturday before 21:00 local", "2026-07-04T17:59:59.999Z", "weekly", "2026-07-05T00:00:00Z"],
	])("shows the MENA reset at %s", (_case, now, kind, at) => {
		expect(getNextWidgetReset(new Date(now), "MENA")).toEqual({ kind, at: Date.parse(at) });
	});
});
