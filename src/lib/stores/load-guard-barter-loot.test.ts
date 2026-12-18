/**
 * Load guards for the barter stores (bartering.ts), the route stores
 * (bartering-routes.ts) and the loot stores (services/loot-init.ts).
 * A failed load must block that file's saves until a clean load re-allows them.
 * Sibling of load-guard-stores.test.ts; `invoke` is mocked the same way.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async () => () => undefined),
}));
vi.mock("$lib/stores/loot-catalog", async (importOriginal) => ({
	...(await importOriginal<object>()),
	loadLootCatalog: vi.fn(async () => undefined),
}));
vi.mock("$lib/services/loot-diagnostic", () => ({
	diagLog: vi.fn(),
	reportDrain: vi.fn(),
	reportPendingOcrEvents: vi.fn(),
	startDiagnosticHeartbeat: vi.fn(),
	stopDiagnosticHeartbeat: vi.fn(),
	installVisibilityLogging: vi.fn(),
	installLongTaskObserver: vi.fn(),
	uninstallLongTaskObserver: vi.fn(),
	isWindowBlurred: vi.fn(() => false),
}));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...a: unknown[]) => invoke(...a),
}));

import {
	loadBarterInventory,
	updateBarterItemQuantity,
	loadBarterLog,
	logBarterSession,
	loadShipProgress,
	updateShipIngredient,
	loadSailorRoster,
	addSailor,
	BARTER_INVENTORY_GUARD,
} from "./bartering";
import {
	loadBarterMapLayout,
	applyPositionOverride,
	loadCurrentRoute,
	addTrade,
	loadRouteLogs,
	finalizeRoute,
	currentRouteStore,
	routeLogsStore,
} from "./bartering-routes";
import { initLoot } from "$lib/services/loot-init";
import { lootSettingsStore, setLootFreqHz } from "./loot-settings";
import { addLootLog } from "./loot-logs";
import { captureSessionStore } from "./loot-session";
import { savesBlocked } from "$lib/services/load-guard";

function saves(command: string): unknown[][] {
	return invoke.mock.calls.filter((c) => c[0] === command);
}

/** Make the named `load_*` commands fail or answer; everything else succeeds. */
function backend(loads: Record<string, () => unknown>) {
	invoke.mockImplementation(async (cmd: string) => {
		const fn = loads[cmd];
		if (fn) return fn();
		return undefined;
	});
}

const unreadable = () => {
	throw new Error("Failed to read file: access denied");
};

beforeEach(() => {
	invoke.mockReset();
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("barter stores load guard", () => {
	it("inventory: failed load blocks the save, clean load re-enables it", async () => {
		backend({ load_barter_inventory: unreadable });
		await loadBarterInventory();
		expect(savesBlocked(BARTER_INVENTORY_GUARD)).toBe(true);
		updateBarterItemQuantity("x", 3);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_inventory")).toHaveLength(0);

		backend({ load_barter_inventory: () => ({ items: {}, crowCoins: 0, lastUpdated: "" }) });
		await loadBarterInventory();
		expect(savesBlocked(BARTER_INVENTORY_GUARD)).toBe(false);
		updateBarterItemQuantity("x", 3);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_inventory")).toHaveLength(1);
	});

	it("log: failed load blocks the save, clean load re-enables it", async () => {
		const session = { date: "2026-01-01" } as never;
		backend({ load_barter_log: unreadable });
		await loadBarterLog();
		logBarterSession(session);
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_barter_log")).toHaveLength(0);

		backend({ load_barter_log: () => [] });
		await loadBarterLog();
		logBarterSession(session);
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_barter_log")).toHaveLength(1);
	});

	it("ship progress: failed load blocks the save, clean load re-enables it", async () => {
		backend({ load_ship_progress: unreadable });
		await loadShipProgress();
		updateShipIngredient("iron", 4);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_ship_progress")).toHaveLength(0);

		backend({ load_ship_progress: () => ({ paths: [], ingredients: {} }) });
		await loadShipProgress();
		updateShipIngredient("iron", 4);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_ship_progress")).toHaveLength(1);
	});

	it("sailor roster: failed load blocks the save, clean load re-enables it", async () => {
		backend({ load_sailor_roster: unreadable });
		await loadSailorRoster();
		addSailor("Ann", 5, 1, "idle" as never);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_sailor_roster")).toHaveLength(0);

		backend({ load_sailor_roster: () => ({ sailors: [] }) });
		await loadSailorRoster();
		addSailor("Ann", 5, 1, "idle" as never);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_sailor_roster")).toHaveLength(1);
	});
});

describe("barter routes stores load guard", () => {
	it("map layout: failed load blocks the save, clean load re-enables it", async () => {
		backend({ load_barter_map_layout: unreadable });
		await loadBarterMapLayout();
		applyPositionOverride("n1", 1, 2);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_map_layout")).toHaveLength(0);

		backend({ load_barter_map_layout: () => ({ schemaVersion: 99, positionOverrides: {}, customNodes: [] }) });
		await loadBarterMapLayout();
		applyPositionOverride("n1", 1, 2);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_map_layout")).toHaveLength(1);
	});

	it("current route: failed load blocks the save, clean load re-enables it", async () => {
		const trade = { nodeId: "n1", qty: 1, silverPerUnit: 1, giveText: "g" } as never;
		backend({ load_barter_route_current: unreadable });
		await loadCurrentRoute();
		addTrade(trade);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_route_current")).toHaveLength(0);

		backend({ load_barter_route_current: () => null });
		await loadCurrentRoute();
		addTrade(trade);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_barter_route_current")).toHaveLength(1);
	});

	it("route log: finalizeRoute returns false-ish and keeps the route while blocked, and works after a clean load", async () => {
		const trade = { nodeId: "n1", qty: 1, silverPerUnit: 1, giveText: "g" } as never;
		// Open a route with one trade (current route loads clean).
		backend({ load_barter_route_current: () => null, load_barter_route_log: unreadable });
		await loadCurrentRoute();
		addTrade(trade);
		await vi.advanceTimersByTimeAsync(600);

		await loadRouteLogs();
		const tradesBefore = get(currentRouteStore)?.trades.length;
		expect(tradesBefore).toBe(1);
		const result = await finalizeRoute("test");
		expect(result).toBeNull();
		expect(saves("save_barter_route_log")).toHaveLength(0);
		// The route stays open and nothing is left in the log list.
		expect(get(currentRouteStore)?.trades).toHaveLength(1);
		expect(get(routeLogsStore)).toHaveLength(0);

		backend({ load_barter_route_log: () => [] });
		await loadRouteLogs();
		const ok = await finalizeRoute("test");
		expect(ok).not.toBeNull();
		expect(saves("save_barter_route_log")).toHaveLength(1);
	});
});

describe("loot stores load guard", () => {
	it("settings and log: a failed load blocks each save, a clean load re-enables it", async () => {
		backend({ load_loot_settings: unreadable, load_loot_log: unreadable, load_loot_current: unreadable });
		const h1 = await initLoot();
		setLootFreqHz(3);
		addLootLog({ id: "l1" } as never);
		await vi.advanceTimersByTimeAsync(600);
		await h1.flush();
		expect(saves("save_loot_settings")).toHaveLength(0);
		expect(saves("save_loot_log")).toHaveLength(0);
		expect(saves("save_loot_current")).toHaveLength(0);
		await h1.cleanup();

		backend({ load_loot_settings: () => ({}), load_loot_log: () => [], load_loot_current: () => null });
		const h2 = await initLoot();
		setLootFreqHz(4);
		addLootLog({ id: "l2" } as never);
		await vi.advanceTimersByTimeAsync(600);
		await h2.flush();
		expect(saves("save_loot_settings").length).toBeGreaterThanOrEqual(1);
		expect(saves("save_loot_log").length).toBeGreaterThanOrEqual(1);
		await h2.cleanup();
		expect(get(lootSettingsStore).freqHz).toBe(4);
	});

	it("current session: a failed load blocks its save, a clean load re-enables it", async () => {
		const session = { rows: [], scanLog: [] } as never;
		backend({ load_loot_settings: () => ({}), load_loot_log: () => [], load_loot_current: unreadable });
		const h1 = await initLoot();
		captureSessionStore.set(session);
		await vi.advanceTimersByTimeAsync(600);
		await h1.flush();
		expect(saves("save_loot_current")).toHaveLength(0);
		await h1.cleanup();

		backend({ load_loot_settings: () => ({}), load_loot_log: () => [], load_loot_current: () => null });
		const h2 = await initLoot();
		captureSessionStore.set({ rows: [], scanLog: [] } as never);
		await vi.advanceTimersByTimeAsync(600);
		await h2.flush();
		expect(saves("save_loot_current").length).toBeGreaterThanOrEqual(1);
		await h2.cleanup();
	});
});
