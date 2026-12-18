/**
 * A failed, non-debounced write (market prices, barter log, route log) stays
 * owed: the backup and the exit retry it with the CURRENT data, a later good
 * write clears it, and Clear All Data drops it. `invoke` is mocked; the market
 * API and the owner's data folder are never touched.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ market_region: "NA", server_region: "NA", favorites: [] }) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
vi.mock("./item-info", async () => {
	const { writable } = await import("svelte/store");
	const names = new Map<string, number>([["test item 1", 1]]);
	return { itemIndexStore: writable({ gameIds: names }), ensureItemIndex: vi.fn(async () => undefined) };
});
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { marketPricesStore, refreshCategoryPrices } from "./market-prices";
import { barterLogStore, logBarterSession } from "./bartering";
import { routeLogsStore, deleteRouteLog } from "./bartering-routes";
import { flushPendingSaves, pendingSaveKeys, discardPendingSaves } from "$lib/services/pending-saves";
import { survivesClear } from "$lib/services/data-clear-sync";

type Call = [string, Record<string, unknown>?];
const calls = (cmd: string) => (invoke.mock.calls as Call[]).filter((c) => c[0] === cmd);
let disk = true;

beforeEach(() => {
	invoke.mockReset();
	showToast.mockReset();
	discardPendingSaves();
	disk = false;
	marketPricesStore.set({ version: 1, regions: {} });
	barterLogStore.set([]);
	routeLogsStore.set([]);
	invoke.mockImplementation(async (cmd: string) => {
		if (cmd === "fetch_market_prices") return [{ id: 1, price: 500 }];
		if (cmd.startsWith("save_") && !disk) throw new Error("disk full");
		return undefined;
	});
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("failed write stays owed", () => {
	it("market prices: retried with the current list, once, with one toast", async () => {
		await refreshCategoryPrices("alchemy", [{ name: "Test Item 1" }]);
		expect(pendingSaveKeys()).toContain("market-prices");
		const toasts = showToast.mock.calls.length;
		expect(toasts).toBeGreaterThan(0);
		// The list changes after the failure: the retry must send the new one.
		marketPricesStore.set({ version: 1, regions: { NA: { prices: { "9": 123 }, fetchedAt: {} } } });
		disk = true;
		const before = calls("save_market_prices").length;
		expect(await flushPendingSaves()).toEqual([]);
		const sent = calls("save_market_prices")[before][1]!.data as { regions: { NA: { prices: Record<string, number> } } };
		expect(sent.regions.NA.prices).toEqual({ "9": 123 });
		expect(pendingSaveKeys()).not.toContain("market-prices");
		expect(showToast.mock.calls.length).toBe(toasts);
	});

	it("market prices: a failing retry reports the key and stays owed", async () => {
		await refreshCategoryPrices("alchemy", [{ name: "Test Item 1" }]);
		expect(await flushPendingSaves()).toContain("market-prices");
		expect(pendingSaveKeys()).toContain("market-prices");
	});

	it("market prices: a later good write clears it", async () => {
		await refreshCategoryPrices("alchemy", [{ name: "Test Item 1" }]);
		disk = true;
		await refreshCategoryPrices("alchemy", [{ name: "Test Item 1" }]);
		expect(pendingSaveKeys()).not.toContain("market-prices");
	});

	it("barter log: retried with the current log", async () => {
		logBarterSession({ date: "d", entries: [] } as never);
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("bartering:barter log"));
		const extra = { id: "x", timestamp: "t" } as never;
		barterLogStore.update((l) => [extra, ...l]);
		disk = true;
		const before = calls("save_barter_log").length;
		expect(await flushPendingSaves()).toEqual([]);
		const sent = calls("save_barter_log")[before][1]!.sessions as unknown[];
		expect(sent).toHaveLength(2);
		expect(pendingSaveKeys()).not.toContain("bartering:barter log");
	});

	it("route log: retried with the current logs", async () => {
		routeLogsStore.set([{ id: "a" }, { id: "b" }] as never);
		deleteRouteLog("a");
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("bartering-routes:route log"));
		disk = true;
		const before = calls("save_barter_route_log").length;
		expect(await flushPendingSaves()).toEqual([]);
		const sent = calls("save_barter_route_log")[before][1]!.logs as { id: string }[];
		expect(sent.map((l) => l.id)).toEqual(["b"]);
	});

	it("Clear All Data drops them, so a cleared list never comes back", async () => {
		await refreshCategoryPrices("alchemy", [{ name: "Test Item 1" }]);
		logBarterSession({ date: "d", entries: [] } as never);
		deleteRouteLog("zzz");
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("bartering-routes:route log"));
		for (const k of ["market-prices", "bartering:barter log", "bartering-routes:route log"]) {
			expect(survivesClear(k, false)).toBe(false);
		}
		discardPendingSaves((key) => !survivesClear(key, false));
		expect(pendingSaveKeys()).toEqual([]);
		disk = true;
		const before = invoke.mock.calls.length;
		await flushPendingSaves();
		expect(invoke.mock.calls.length).toBe(before);
		expect(get(marketPricesStore).regions).toBeDefined();
	});
});
