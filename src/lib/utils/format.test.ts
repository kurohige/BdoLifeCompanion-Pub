import { describe, expect, it, vi } from "vitest";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

import { formatSilverShort } from "$lib/constants/chart-theme";
import { formatHoursMinutes, formatListDate } from "./format";

describe("formatHoursMinutes", () => {
	it("writes whole hours and minutes, and a few seconds as less than a minute", () => {
		expect([0, 1, 59, 60, 2880, 3600, 3720, 36_000 + 59].map(formatHoursMinutes)).toEqual(["0m", "<1m", "<1m", "1m", "48m", "1h 00m", "1h 02m", "10h 00m"]);
	});
});

describe("formatSilverShort", () => {
	it("shortens a loss like a gain, with its sign", () => {
		for (const [value, text] of [[0, "0"], [999, "999"], [12_400, "12K"], [47_000_000, "47M"], [2_140_000_000, "2.1B"]] as const) {
			expect(formatSilverShort(value)).toBe(text);
			if (value > 0) expect(formatSilverShort(-value)).toBe(`-${text}`);
		}
		expect(formatSilverShort(12.5)).toBe("13");
	});
});

describe("formatListDate", () => {
	const now = new Date(2026, 11, 16, 12, 0, 0);
	it("leaves a date of this year without a year, in both languages", () => {
		expect(formatListDate(new Date(2026, 2, 5, 9, 0).getTime(), "en", now)).toBe("Mar 5");
		expect(formatListDate(new Date(2026, 2, 5, 9, 0).getTime(), "es", now)).toBe("5 mar");
	});
	it("adds the year to a date of another year, past or future", () => {
		expect(formatListDate(new Date(2025, 11, 31, 23, 59).getTime(), "en", now)).toBe("Dec 31, 2025");
		expect(formatListDate(new Date(2025, 2, 5).getTime(), "es", now)).toBe("5 mar 2025");
		expect(formatListDate(new Date(2027, 0, 1).getTime(), "en", now)).toBe("Jan 1, 2027");
	});
	it("decides per date, so one list can hold both", () => {
		const labels = [new Date(2026, 0, 2), new Date(2024, 0, 2)].map((d) => formatListDate(d, "en", now));
		expect(labels).toEqual(["Jan 2", "Jan 2, 2024"]);
	});
	it("takes an ISO string and survives one it cannot read", () => {
		expect(formatListDate("2026-03-05T10:00:00", "en", now)).toBe("Mar 5");
		expect(formatListDate("not a date", "en", now)).toBe("not a date");
	});
});
