import { describe, it, expect, vi } from "vitest";

let locale: "en" | "es" = "en";
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => locale }));

import { ACTIVITY_DASH, chartPalette, dateTicks, formatSilverShort } from "./chart-theme";
import { formatNumber } from "$lib/utils/format";
import { m } from "$lib/paraglide/messages";

describe("formatSilverShort with huge values", () => {
	it("keeps the abbreviation and adds separators to a large billions figure (en)", () => {
		locale = "en";
		expect(formatSilverShort(100_000_000_000_000)).toBe("100,000B");
		expect(formatSilverShort(1_200_000_000)).toBe("1.2B");
		expect(formatSilverShort(100_000_000)).toBe("100M");
	});
	it("uses the Spanish separator (es)", () => {
		locale = "es";
		expect(formatSilverShort(100_000_000_000_000)).toBe("100.000B");
		expect(formatSilverShort(2_500_000_000)).toBe("2,5B");
		expect(formatSilverShort(202_600_000)).toBe("202,6M");
	});
});

describe("Trade goods tier count", () => {
	it("is formatted with separators in the header text", () => {
		locale = "en";
		expect(m.bartering_inv_items_count({ count: formatNumber(1_000_000) }, { locale: "en" })).toBe("1,000,000 items");
	});
});

function contrast(a: string, b: string) {
	function luminance(hex: string) {
		const [r, g, blue] = [1, 3, 5].map((i) => {
			const c = parseInt(hex.slice(i, i + 2), 16) / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
	}
	const x = luminance(a), y = luminance(b);
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("dashboard chart palettes", () => {
	it.each(["parchment", "dark"] as const)("keeps %s axis, tooltip and series readable", (theme) => {
		const palette = chartPalette(theme);
		const card = theme === "dark" ? "#282522" : "#ffffff";
		const track = theme === "dark" ? "#37332e" : "#e9e5dc";
		expect(contrast(dateTicks(palette).color, card)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(palette.tooltipText, palette.tooltipBg)).toBeGreaterThanOrEqual(4.5);
		expect(Object.keys(palette.activities)).toEqual(Object.keys(ACTIVITY_DASH));
		expect(new Set(Object.values(palette.activities)).size).toBe(4);
		for (const color of [...Object.values(palette.activities), palette.itemBar]) {
			expect(contrast(color, track)).toBeGreaterThanOrEqual(3);
			expect(contrast(color, card)).toBeGreaterThanOrEqual(3);
		}
	});

	it("switches colors without changing line patterns or mutating the old palette", () => {
		const light = chartPalette("parchment");
		const dark = chartPalette("dark");
		expect(light.activities).not.toEqual(dark.activities);
		expect(light.gridLines).not.toBe(dark.gridLines);
		expect(light.tooltipBg).not.toBe(dark.tooltipBg);
		expect(chartPalette("parchment")).toBe(light);
		expect(ACTIVITY_DASH).toEqual({ grinding: [], hunting: [], bartering: [2, 4], crafting: [7, 4] });
	});
});
