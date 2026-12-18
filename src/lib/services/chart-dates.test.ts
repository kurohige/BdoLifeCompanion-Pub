import { describe, it, expect } from "vitest";
import { chartShowsYear, chartDateLabel } from "./dashboard-data";

const now = new Date(2026, 11, 16);

describe("chartShowsYear", () => {
	it("is false when every day is in the current year", () => {
		expect(chartShowsYear(["2026-03-05", "2026-12-01"], now)).toBe(false);
	});
	it("is true when the days span two years", () => {
		expect(chartShowsYear(["2025-12-30", "2026-01-02"], now)).toBe(true);
	});
	it("is true when all days are in one past year", () => {
		expect(chartShowsYear(["2025-03-05", "2025-04-01"], now)).toBe(true);
	});
	it("is false for no days", () => {
		expect(chartShowsYear([], now)).toBe(false);
	});
});

describe("chartDateLabel", () => {
	it("keeps the short form without a year", () => {
		expect(chartDateLabel("2026-03-05", "en", false)).toBe("Mar 5");
		expect(chartDateLabel("2026-03-05", "es", false)).toBe("5 mar");
	});
	it("adds the year in the app's language", () => {
		expect(chartDateLabel("2025-03-05", "en", true)).toBe("Mar 5, 2025");
		expect(chartDateLabel("2025-03-05", "es", true)).toBe("5 mar 2025");
	});
	it("returns the input when it is not a date", () => {
		expect(chartDateLabel("x", "en", true)).toBe("x");
	});
});
