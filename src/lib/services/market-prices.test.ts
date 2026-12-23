import { describe, it, expect, vi } from "vitest";
import { formatListDate } from "$lib/utils/format";
import { startOfLocalDay } from "$lib/utils/note-format";
import {
	productGameId,
	idBatches,
	mergeBatch,
	priceOf,
	compareProfit,
	sortByProfit,
	formatMarketPriceTime,
	formatProfitCompact,
	craftSilver,
} from "./market-prices";
import type { MarketPricesFile } from "$lib/models/market-prices";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

const ids = new Map<string, number>([
	["test widget", 111],
	["other gadget", 222],
]);

describe("productGameId", () => {
	it("finds an id by name", () => {
		expect(productGameId("Test Widget", ids)).toBe(111);
	});
	it("gives null for an unknown name", () => {
		expect(productGameId("Nothing Here", ids)).toBeNull();
	});
	it("accepts a matching bdolyticsId", () => {
		expect(productGameId("Test Widget", ids, 111)).toBe(111);
	});
	it("gives null when bdolyticsId disagrees", () => {
		expect(productGameId("Test Widget", ids, 999)).toBeNull();
	});
	it("folds case like inventoryKey", () => {
		expect(productGameId("OTHER GADGET", ids)).toBe(222);
	});
	it("excludes the Siege crystal even when the map and recipe agree on its id", () => {
		const name = "Magic Crystal of Infinity - Siege";
		const siege = new Map([[name.toLowerCase(), 768768]]);
		expect(productGameId(name, siege, 768768)).toBeNull();
		expect(productGameId(name, siege)).toBeNull();
	});
});

describe("idBatches", () => {
	it("dedupes, keeps order and chunks", () => {
		const input = [
			...Array.from({ length: 220 }, (_, i) => i + 1),
			...Array.from({ length: 30 }, (_, i) => i + 1),
		];
		expect(input.length).toBe(250);
		const b = idBatches(input);
		expect(b.map((c) => c.length)).toEqual([100, 100, 20]);
		expect(b.flat()).toEqual(Array.from({ length: 220 }, (_, i) => i + 1));
	});
	it("handles an empty list", () => {
		expect(idBatches([])).toEqual([]);
	});
});

describe("mergeBatch", () => {
	it("ignores unsolicited prices for both cached and unknown items", () => {
		expect(mergeBatch({ "9": 90 }, [1], [{ id: 9, price: 4 }, { id: 8, price: 7 }])).toEqual({ "9": 90 });
	});
	it("removes an asked id that the answer leaves out", () => {
		const out = mergeBatch({ "1": 10, "2": 20 }, [1, 2], [{ id: 2, price: 25 }]);
		expect(out).toEqual({ "2": 25 });
	});
	it("removes an id priced at 0", () => {
		const out = mergeBatch({ "1": 10 }, [1], [{ id: 1, price: 0 }]);
		expect(out).toEqual({});
	});
	it("keeps ids that were not asked", () => {
		const out = mergeBatch({ "9": 90 }, [1], [{ id: 1, price: 5 }]);
		expect(out).toEqual({ "9": 90, "1": 5 });
	});
	it("does not mutate the input", () => {
		const input = { "1": 10 };
		mergeBatch(input, [1], []);
		expect(input).toEqual({ "1": 10 });
	});
});

describe("priceOf", () => {
	const file: MarketPricesFile = {
		version: 1,
		regions: { NA: { prices: { "111": 500 }, fetchedAt: {} } },
	};
	it("reads a price", () => {
		expect(priceOf(file, "NA", 111)).toBe(500);
	});
	it("gives null for an unknown region", () => {
		expect(priceOf(file, "EU", 111)).toBeNull();
	});
	it("gives null for a null id or a null file", () => {
		expect(priceOf(file, "NA", null)).toBeNull();
		expect(priceOf(null, "NA", 111)).toBeNull();
	});
	it("gives null for an id with no price", () => {
		expect(priceOf(file, "NA", 5)).toBeNull();
	});
});

describe("compareProfit", () => {
	it("sorts null last in both directions", () => {
		expect([null, 5, 10].sort((a, b) => compareProfit(a, b, "desc"))).toEqual([10, 5, null]);
		expect([null, 5, 10].sort((a, b) => compareProfit(a, b, "asc"))).toEqual([5, 10, null]);
	});
});

describe("sortByProfit", () => {
	it("looks up each recipe once by name and id, keeping ties and missing prices stable", () => {
		const first = { name: "Widget", bdolytics_id: 1 };
		const missing = { name: "Widget", bdolytics_id: 999 };
		const tied = { name: "Other", bdolytics_id: 2 };
		const highest = { name: "Best", bdolytics_id: 3 };
		const noId = { name: "Unknown" };
		const recipes = Object.freeze([first, missing, tied, highest, noId]);
		const prices = new Map([["Widget:1", 10], ["Other:2", 10], ["Best:3", 20]]);
		const profitOf = vi.fn((name: string, id?: number) => prices.get(`${name}:${id}`) ?? null);

		expect(sortByProfit(recipes, profitOf)).toEqual([highest, first, tied, missing, noId]);
		expect(profitOf.mock.calls).toEqual([
			["Widget", 1], ["Widget", 999], ["Other", 2], ["Best", 3], ["Unknown", undefined],
		]);
	});
});

describe("formatMarketPriceTime", () => {
	const formatDate = (when: Date, now: Date) => formatListDate(when, "en", now);

	it("adds the date at local midnight and uses the selected clock format", () => {
		const fetchedAt = new Date(2026, 6, 5, 23, 59, 59).getTime();
		const nextTick = fetchedAt + 1_000;

		expect(formatMarketPriceTime(fetchedAt, startOfLocalDay(fetchedAt), false, formatDate)).toBe("11:59 PM");
		expect(formatMarketPriceTime(fetchedAt, startOfLocalDay(nextTick), false, formatDate)).toBe("Jul 5 11:59 PM");
	});

	it("includes the year when the local day rolls into a new year", () => {
		const fetchedAt = new Date(2025, 11, 31, 23, 59, 59).getTime();
		const nextTick = fetchedAt + 1_000;

		expect(formatMarketPriceTime(fetchedAt, startOfLocalDay(fetchedAt), true, formatDate)).toBe("23:59");
		expect(formatMarketPriceTime(fetchedAt, startOfLocalDay(nextTick), true, formatDate)).toBe("Dec 31, 2025 23:59");
	});
});

describe("formatProfitCompact", () => {
	it("formats compact numbers", () => {
		expect(formatProfitCompact(950, "en")).toBe("950");
		expect(formatProfitCompact(12500, "en")).toBe("12.5K");
		expect(formatProfitCompact(840000, "en")).toBe("840K");
		expect(formatProfitCompact(1250000, "en")).toBe("1.25M");
	});
	it("uses the locale decimal mark", () => {
		expect(formatProfitCompact(1250000, "es")).toBe("1,25M");
	});
	it("rolls 999,999 up to the next unit", () => {
		expect(formatProfitCompact(999999, "en")).toBe("1M");
	});
});

describe("craftSilver", () => {
	it("price of one x amount yielded, whole, past the i32 limit", () => {
		expect(craftSilver(1500, 4)).toBe(6000);
		expect(craftSilver(3_000_000_000, 3)).toBe(9_000_000_000);
	});
	it("no price, no yield or a broken number is absent, never 0", () => {
		expect(craftSilver(null, 4)).toBeUndefined();
		expect(craftSilver(0, 4)).toBeUndefined();
		expect(craftSilver(100, 0)).toBeUndefined();
		expect(craftSilver(NaN, 4)).toBeUndefined();
		expect(craftSilver(100, NaN)).toBeUndefined();
	});
	it("never passes the safe-integer limit", () => {
		expect(craftSilver(Number.MAX_SAFE_INTEGER, 10)).toBe(Number.MAX_SAFE_INTEGER);
	});
});
