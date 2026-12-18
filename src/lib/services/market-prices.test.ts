import { describe, it, expect } from "vitest";
import {
	productGameId,
	idBatches,
	mergeBatch,
	priceOf,
	compareProfit,
	formatProfitCompact,
	craftSilver,
} from "./market-prices";
import type { MarketPricesFile } from "$lib/models/market-prices";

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
