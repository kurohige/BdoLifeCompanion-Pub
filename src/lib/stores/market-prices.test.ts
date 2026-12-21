/**
 * Market price store: batches, saving, region and concurrency rules
 * (docs/MARKET_PRICES_TODO.md Task 3, Review Focus 1 to 4). `invoke` is mocked: the
 * market is never called.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get, writable } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ market_region: "NA", server_region: "NA" }) };
});
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

vi.mock("./item-info", async () => {
	const { writable } = await import("svelte/store");
	const names = new Map<string, number>();
	for (let i = 1; i <= 150; i++) names.set(`test item ${i}`, i);
	return {
		itemIndexStore: writable({ gameIds: names }),
		ensureItemIndex: vi.fn(async () => undefined),
	};
});

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...a: unknown[]) => invoke(...a),
}));

import {
	marketPricesStore,
	marketPricesRefreshingStore,
	loadMarketPrices,
	refreshCategoryPrices,
	cancelMarketPriceRefresh,
} from "./market-prices";
import { settingsStore } from "./settings";
import { priceOf } from "$lib/services/market-prices";
import { flushPendingSaves } from "$lib/services/pending-saves";
import type { MarketPricesFile } from "$lib/models/market-prices";

const products = (n: number) =>
	Array.from({ length: n }, (_, i) => ({ name: `Test Item ${i + 1}` }));

type Call = [string, Record<string, unknown>?];
const calls = (cmd: string) => (invoke.mock.calls as Call[]).filter((c) => c[0] === cmd);
const lastSaved = (): MarketPricesFile => {
	const saves = calls("save_market_prices");
	return saves[saves.length - 1][1]!.data as MarketPricesFile;
};

beforeEach(() => {
	invoke.mockReset();
	showToast.mockReset();
	marketPricesStore.set({ version: 1, regions: {} });
	marketPricesRefreshingStore.set(null);
	(settingsStore as ReturnType<typeof writable>).set({ market_region: "NA", server_region: "NA" });
});

describe("loadMarketPrices", () => {
	it("puts the saved file in the store", async () => {
		const file: MarketPricesFile = {
			version: 1,
			regions: { NA: { prices: { "5": 100 }, fetchedAt: { alchemy: 42 } } },
		};
		invoke.mockResolvedValueOnce(file);
		await loadMarketPrices();
		expect(get(marketPricesStore)).toEqual(file);
	});
});

describe("refreshCategoryPrices", () => {
	it("blocks a nonempty invalid market before sending or saving", async () => {
		settingsStore.update((s) => ({ ...s, market_region: "invalid", server_region: "MENA" }));
		expect(await refreshCategoryPrices("alchemy", products(1))).toMatchObject({ invalidRegion: true });
		expect(invoke).not.toHaveBeenCalled();
		expect(get(marketPricesRefreshingStore)).toBeNull();
	});

	it("keeps all batches, the timestamp and failure feedback with the starting market", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		invoke.mockImplementation(async (cmd: string, args?: { region?: string; itemIds?: string }) => {
			if (cmd !== "fetch_market_prices") return;
			if (args?.region === "MENA") return [{ id: 1, price: 90 }];
			if (args?.itemIds?.startsWith("101,")) throw new Error("second batch failed");
			await gate;
			return [{ id: 1, price: 50 }];
		});
		settingsStore.update((s) => ({ ...s, market_region: "SA" }));
		const run = refreshCategoryPrices("alchemy", products(150));
		await vi.waitFor(() => expect(calls("fetch_market_prices")).toHaveLength(1));
		settingsStore.update((s) => ({ ...s, market_region: "MENA" }));
		release();
		expect(await run).toEqual({ priced: 1, unpriced: 149, failedBatches: 1 });
		expect(calls("fetch_market_prices").map(([, args]) => args?.region)).toEqual(["SA", "SA"]);
		expect(showToast.mock.calls[0][0]).toContain("SA");
		expect(lastSaved().regions.SA.fetchedAt).toEqual({});

		await refreshCategoryPrices("alchemy", products(1));
		const file = lastSaved();
		expect(priceOf(file, "SA", 1)).toBe(50);
		expect(priceOf(file, "MENA", 1)).toBe(90);
		expect(file.regions.MENA.fetchedAt.alchemy).toBeGreaterThan(0);
	});

	it("prices an answer, saves it and stamps the category", async () => {
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "fetch_market_prices") return [{ id: 1, price: 500 }];
			return undefined;
		});
		const r = await refreshCategoryPrices("alchemy", products(2));
		expect(r).toEqual({ priced: 1, unpriced: 1, failedBatches: 0 });
		expect(priceOf(get(marketPricesStore), "NA", 1)).toBe(500);
		expect(priceOf(get(marketPricesStore), "NA", 2)).toBeNull();
		expect(typeof lastSaved().regions.NA.fetchedAt.alchemy).toBe("number");
		expect(calls("fetch_market_prices")[0][1]).toEqual({ region: "NA", itemIds: "1,2" });
	});

	it("keeps finished batches and leaves the time alone when a batch fails (focus 1)", async () => {
		marketPricesStore.set({
			version: 1,
			regions: { NA: { prices: {}, fetchedAt: { alchemy: 1000 } } },
		});
		let n = 0;
		invoke.mockImplementation(async (cmd: string, args?: { itemIds?: string }) => {
			if (cmd === "fetch_market_prices") {
				n++;
				if (n === 2) throw new Error("network off");
				return args!.itemIds!.split(",").map((id) => ({ id: Number(id), price: 10 }));
			}
			return undefined;
		});
		const r = await refreshCategoryPrices("alchemy", products(150));
		expect(r.failedBatches).toBe(1);
		const saved = lastSaved();
		expect(saved.regions.NA.fetchedAt.alchemy).toBe(1000);
		expect(Object.keys(saved.regions.NA.prices)).toHaveLength(100);
		expect(showToast).toHaveBeenCalledTimes(1);
		expect(get(marketPricesRefreshingStore)).toBeNull();
		expect(showToast.mock.calls[0][0]).toContain("Some prices");
	});

	it("says none could be fetched, and the saved prices were kept, when every request fails", async () => {
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "fetch_market_prices") throw new Error("network off");
			return undefined;
		});
		await refreshCategoryPrices("alchemy", products(150));
		expect(showToast).toHaveBeenCalledTimes(1);
		const text = showToast.mock.calls[0][0] as string;
		expect(text).toContain("No prices could be fetched");
		expect(text).toContain("kept");
		expect(text).not.toContain("others were saved");
	});

	it("shows the new region's prices or nothing after a region switch (focus 2)", async () => {
		invoke.mockImplementation(async (cmd: string) =>
			cmd === "fetch_market_prices" ? [{ id: 1, price: 500 }] : undefined,
		);
		await refreshCategoryPrices("alchemy", products(1));
		(settingsStore as ReturnType<typeof writable>).set({ market_region: "EU", server_region: "NA" });
		const file = get(marketPricesStore);
		expect(priceOf(file, "EU", 1)).toBeNull();
		expect(priceOf(file, "NA", 1)).toBe(500);
	});

	it("ignores a second click while one runs and stamps the starting category (focus 3)", async () => {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((res) => (release = res));
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "fetch_market_prices") {
				await gate;
				return [{ id: 1, price: 7 }];
			}
			return undefined;
		});
		const first = refreshCategoryPrices("alchemy", products(1));
		const second = await refreshCategoryPrices("cooking", products(1));
		expect(second).toEqual({ priced: 0, unpriced: 0, failedBatches: 0 });
		expect(get(marketPricesRefreshingStore)).toBe("alchemy");
		release();
		await first;
		expect(calls("fetch_market_prices")).toHaveLength(1);
		const at = lastSaved().regions.NA.fetchedAt;
		expect(at.alchemy).toBeTypeOf("number");
		expect(at.cooking).toBeUndefined();
	});

	it("drops a stale price for an id the answer leaves out or prices at 0 (focus 4)", async () => {
		marketPricesStore.set({
			version: 1,
			regions: { NA: { prices: { "1": 99, "2": 98, "3": 97 }, fetchedAt: {} } },
		});
		invoke.mockImplementation(async (cmd: string) =>
			cmd === "fetch_market_prices"
				? [
						{ id: 2, price: 0 },
						{ id: 3, price: 50 },
					]
				: undefined,
		);
		await refreshCategoryPrices("alchemy", products(3));
		const prices = get(marketPricesStore).regions.NA.prices;
		expect(prices).toEqual({ "3": 50 });
	});

	it("does not call the market when no product has an id", async () => {
		const r = await refreshCategoryPrices("alchemy", [{ name: "Unknown Thing" }]);
		expect(r).toEqual({ priced: 0, unpriced: 1, failedBatches: 0 });
		expect(calls("fetch_market_prices")).toHaveLength(0);
	});
});

describe("cancelMarketPriceRefresh (Clear All Data during a refresh)", () => {
	const answerAll = (args?: { itemIds?: string }) =>
		args!.itemIds!.split(",").map((id) => ({ id: Number(id), price: 10 }));

	it("stops after the clear: no later request, no stamp, no toast, no success", async () => {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((res) => (release = res));
		let n = 0;
		invoke.mockImplementation(async (cmd: string, args?: { itemIds?: string }) => {
			if (cmd === "fetch_market_prices") {
				n++;
				if (n === 2) await gate;
				return answerAll(args);
			}
			return undefined;
		});
		const run = refreshCategoryPrices("alchemy", products(150));
		await vi.waitFor(() => expect(n).toBe(2));
		await cancelMarketPriceRefresh();
		marketPricesStore.set({ version: 1, regions: {} }); // what the clear does
		release(); // the answer to request 2 arrives after the clear
		const r = await run;
		expect(r.cancelled).toBe(true);
		expect(calls("fetch_market_prices")).toHaveLength(2);
		expect(calls("save_market_prices")).toHaveLength(1); // only request 1's, before the clear
		expect(get(marketPricesStore)).toEqual({ version: 1, regions: {} });
		expect(showToast).not.toHaveBeenCalled();
	});

	it("a save already on its way is waited for by the flush before the delete", async () => {
		let releaseSave: () => void = () => undefined;
		const saveGate = new Promise<void>((res) => (releaseSave = res));
		let saveDone = false;
		invoke.mockImplementation(async (cmd: string, args?: { itemIds?: string }) => {
			if (cmd === "fetch_market_prices") return answerAll(args);
			if (cmd === "save_market_prices") {
				await saveGate;
				saveDone = true;
			}
			return undefined;
		});
		const run = refreshCategoryPrices("alchemy", products(150));
		await vi.waitFor(() => expect(calls("save_market_prices")).toHaveLength(1));
		await cancelMarketPriceRefresh();
		let flushed = false;
		const c = flushPendingSaves().then(() => (flushed = true));
		await new Promise((r) => setTimeout(r, 10));
		expect(flushed).toBe(false);
		releaseSave();
		await c;
		expect(saveDone).toBe(true);
		expect((await run).cancelled).toBe(true);
		expect(calls("fetch_market_prices")).toHaveLength(1);
	});

	it("lets a new refresh after the clear finish normally; the old finally leaves it alone", async () => {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((res) => (release = res));
		let first = true;
		invoke.mockImplementation(async (cmd: string, args?: { itemIds?: string }) => {
			if (cmd === "fetch_market_prices") {
				if (first) {
					first = false;
					await gate;
				}
				return answerAll(args);
			}
			return undefined;
		});
		const old = refreshCategoryPrices("alchemy", products(2));
		await vi.waitFor(() => expect(calls("fetch_market_prices")).toHaveLength(1));
		await cancelMarketPriceRefresh();
		let release2: () => void = () => undefined;
		const gate2 = new Promise<void>((res) => (release2 = res));
		invoke.mockImplementation(async (cmd: string, args?: { itemIds?: string }) => {
			if (cmd === "fetch_market_prices") {
				await gate2;
				return answerAll(args);
			}
			return undefined;
		});
		const fresh = refreshCategoryPrices("cooking", products(2));
		expect(get(marketPricesRefreshingStore)).toBe("cooking");
		release();
		expect((await old).cancelled).toBe(true);
		expect(get(marketPricesRefreshingStore)).toBe("cooking");
		release2();
		const r = await fresh;
		expect(r).toEqual({ priced: 2, unpriced: 0, failedBatches: 0 });
		expect(typeof lastSaved().regions.NA.fetchedAt.cooking).toBe("number");
		expect(get(marketPricesRefreshingStore)).toBeNull();
	});
});
