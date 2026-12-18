import { describe, it, expect, vi } from "vitest";

let locale: "en" | "es" = "en";
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => locale }));

import { formatSilverShort } from "./chart-theme";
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
