import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { settingsStore } from "./settings";
import {
	endGrindingSession, fetchMarketPrices, grindingDataStore, grindingLogStore, grindingMarketFeedbackStore,
	grindingTimerStore, lootCountsStore, lootValuesStore, marketPricesLoadingStore,
	resetGrindingTimer, resetLootCounts, selectSpot, setLootCount, setLootValue, totalLootValue, type GrindingSession,
} from "./grinding";
import {
	endHuntingSession, fetchHuntingMarketPrices, huntingDataStore, huntingLogStore,
	huntingLootCountsStore, huntingLootValuesStore, huntingMarketPricesLoadingStore, huntingMarketFeedbackStore,
	huntingTotalLootValue, resetHuntingLootCounts, selectHuntingSpot, setHuntingLootCount, setHuntingLootValue, type HuntingSession,
} from "./hunting";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ market_region: "SA", server_region: "SA" }) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("./toast", () => ({ showToast: vi.fn() }));

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const spot = { id: "spot", name: "Test Spot", source_id: 1, image: "", loot: ["a", "b", "c"] };
const data = {
	version: 1, category: "test", total_spots: 1, total_items: 3, spots: [spot],
	items: {
		a: { id: "a", source_id: 1, name: "A", grade: "", image: "" },
		b: { id: "b", source_id: 2, name: "B", grade: "", image: "" },
		c: { id: "c", source_id: 3, name: "C", grade: "", image: "" },
	},
};
const trackers = [
	{
		name: "Grinding", fetch: fetchMarketPrices, select: selectSpot, reset: resetLootCounts,
		values: lootValuesStore, counts: lootCountsStore, total: totalLootValue,
		setCount: setLootCount, setValue: setLootValue, loading: marketPricesLoadingStore,
		end: endGrindingSession, log: grindingLogStore, feedback: grindingMarketFeedbackStore,
	},
	{
		name: "Hunting", fetch: fetchHuntingMarketPrices, select: selectHuntingSpot, reset: resetHuntingLootCounts,
		values: huntingLootValuesStore, counts: huntingLootCountsStore, total: huntingTotalLootValue,
		setCount: setHuntingLootCount, setValue: setHuntingLootValue, loading: huntingMarketPricesLoadingStore,
		end: endHuntingSession, log: huntingLogStore, feedback: huntingMarketFeedbackStore,
	},
] as const;

function chooseMarket(market_region: string) {
	settingsStore.update((settings) => ({ ...settings, market_region }));
}

function delayReply() {
	let resolve!: (prices: { id: number; price: number }[]) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise((pass, fail) => { resolve = pass; reject = fail; });
	invoke.mockReturnValueOnce(promise);
	return { resolve, reject };
}

function setElapsedTime() {
	grindingTimerStore.update((timer) => ({
		...timer, totalSeconds: 3600, remainingSeconds: 1800, isRunning: false, isFinished: false,
	}));
}

beforeEach(() => {
	invoke.mockReset().mockResolvedValue(undefined);
	chooseMarket("SA");
	grindingDataStore.set(data);
	huntingDataStore.set(data);
	grindingLogStore.set([]);
	huntingLogStore.set([]);
	resetGrindingTimer();
});

describe.each(trackers)("$name market prices", (tracker) => {
	beforeEach(() => {
		tracker.select(spot);
		tracker.reset();
	});

	it("keeps manual prices, counts and session time across markets and refreshes the total", async () => {
		tracker.setCount("a", 2);
		tracker.setCount("b", 3);
		tracker.setCount("c", 1);
		setElapsedTime();
		const timer = get(grindingTimerStore);
		const perHour = () => get(tracker.total) * 3600 / (timer.totalSeconds - timer.remainingSeconds);
		const reply = delayReply();
		const run = tracker.fetch();
		tracker.setValue("b", 7);
		reply.resolve([{ id: 1, price: 10 }, { id: 2, price: 200 }]);
		await run;
		expect(get(tracker.values)).toEqual(new Map([["a", 10], ["b", 7]]));
		expect(get(tracker.total)).toBe(41);
		expect(perHour()).toBe(82);

		chooseMarket("MENA");
		expect(get(tracker.feedback)).toBe("switched");
		expect(get(tracker.values)).toEqual(new Map([["b", 7]]));
		expect(get(tracker.counts)).toEqual(new Map([["a", 2], ["b", 3], ["c", 1]]));
		expect(get(grindingTimerStore)).toEqual(timer);
		expect(get(tracker.total)).toBe(21);
		expect(perHour()).toBe(42);

		invoke.mockResolvedValueOnce([{ id: 1, price: 30 }, { id: 2, price: 500 }]);
		await tracker.fetch();
		expect(invoke).toHaveBeenLastCalledWith("fetch_market_prices", { region: "MENA", itemIds: "1,2,3" });
		expect(get(tracker.feedback)).toBeNull();
		expect(get(tracker.total)).toBe(81);
		expect(perHour()).toBe(162);

		invoke.mockResolvedValueOnce([]);
		await tracker.fetch();
		expect(get(tracker.values)).toEqual(new Map([["a", 30], ["b", 7]]));
	});

	it("ignores an old reply after switching away and back and leaves the new request loading", async () => {
		const old = delayReply();
		const first = tracker.fetch();
		chooseMarket("MENA");
		chooseMarket("SA");
		const fresh = delayReply();
		const second = tracker.fetch();
		old.reject(new Error("stale failure"));
		await expect(first).resolves.toBeUndefined();
		expect(get(tracker.loading)).toBe(true);
		expect(get(tracker.feedback)).toBeNull();
		expect(get(tracker.values).size).toBe(0);
		fresh.resolve([{ id: 1, price: 20 }]);
		await second;
		expect(get(tracker.values).get("a")).toBe(20);
		expect(get(tracker.loading)).toBe(false);
	});

	it("saves the refreshed market and manual prices and preserves the log after another switch", async () => {
		tracker.setCount("a", 2);
		tracker.setCount("b", 3);
		tracker.setValue("b", 7);
		setElapsedTime();
		invoke.mockResolvedValueOnce([{ id: 1, price: 10 }]);
		await tracker.fetch();
		expect(get(tracker.total)).toBe(41);

		chooseMarket("MENA");
		invoke.mockResolvedValueOnce([{ id: 1, price: 30 }, { id: 2, price: 500 }]);
		await tracker.fetch();
		tracker.end();

		const logged = get<(GrindingSession | HuntingSession)[]>(tracker.log);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({
			durationSeconds: 1800,
			loot: [{ itemId: "a", count: 2, value: 30 }, { itemId: "b", count: 3, value: 7 }],
		});
		const savedTotal = logged[0].loot.reduce((sum, item) => sum + item.count * (item.value ?? 0), 0);
		expect(savedTotal).toBe(81);
		await vi.waitFor(() => {
			expect(invoke).toHaveBeenCalledWith(`save_${tracker.name.toLowerCase()}_log`, { sessions: logged });
		});

		chooseMarket("SA");
		invoke.mockResolvedValueOnce([{ id: 1, price: 40 }]);
		await tracker.fetch();
		expect(get(tracker.values).get("a")).toBe(40);
		expect(get<(GrindingSession | HuntingSession)[]>(tracker.log)[0].loot).toEqual([
			{ itemId: "a", itemName: "A", count: 2, value: 30 },
			{ itemId: "b", itemName: "B", count: 3, value: 7 },
		]);
	});

	it("discards a delayed success after each reset, spot change or session end", async () => {
		for (const reset of [
			tracker.reset,
			() => tracker.select({ ...spot }),
			resetGrindingTimer,
			tracker.end,
		]) {
			setElapsedTime();
			tracker.setCount("a", 1);
			const delayed = delayReply();
			const run = tracker.fetch();
			reset();
			expect(get(tracker.loading)).toBe(false);
			delayed.resolve([{ id: 1, price: 40 }]);
			await run;
			expect(get(tracker.values).size).toBe(0);
		}
		const logged = get<(GrindingSession | HuntingSession)[]>(tracker.log);
		expect(logged).toHaveLength(1);
		expect(logged[0].loot[0].value).toBeUndefined();
		chooseMarket("MENA");
		expect(get<(GrindingSession | HuntingSession)[]>(tracker.log)).toEqual(logged);
	});

	it("blocks an invalid market and reports a current network error without leaving loading on", async () => {
		chooseMarket("invalid");
		await expect(tracker.fetch()).rejects.toThrow("Unsupported market region");
		expect(invoke).not.toHaveBeenCalled();

		chooseMarket("MENA");
		invoke.mockRejectedValueOnce(new Error("offline"));
		await expect(tracker.fetch()).rejects.toThrow("offline");
		expect(get(tracker.loading)).toBe(false);
		expect(get(tracker.feedback)).toBe("failed");
		invoke.mockResolvedValueOnce([{ id: 1, price: 10 }]);
		await tracker.fetch();
		expect(get(tracker.feedback)).toBeNull();
	});
});
