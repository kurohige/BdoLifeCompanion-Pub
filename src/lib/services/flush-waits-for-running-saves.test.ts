/**
 * A save that is already on its way when the backup, Clear All Data or the exit
 * flushes: every kind of save is waited for, one that fails is named, and one
 * that never ends is named too instead of hanging the caller. Real stores over
 * a fake disk; nothing here touches the owner's data.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async () => () => undefined),
	emit: vi.fn(async () => undefined),
}));
vi.mock("./app-exit", () => ({ flushChildWindowsForBackup: async () => ({ failed: [], silent: [] }) }));
vi.mock("./loot-diagnostic", () => ({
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
vi.mock("$lib/stores/loot-catalog", async (importOriginal) => ({
	...(await importOriginal<object>()),
	loadLootCatalog: vi.fn(async () => undefined),
}));
vi.mock("$lib/stores/item-info", async () => {
	const { writable } = await import("svelte/store");
	return {
		itemIndexStore: writable({ gameIds: new Map([["item", 1]]) }),
		ensureItemIndex: vi.fn(async () => undefined),
	};
});
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { clearAllData } from "./clear-data";
import { createOwedWrite } from "./owed-write";
import { initLoot } from "./loot-init";
import { SAVE_WAIT_MS, discardPendingSaves, flushPendingSaves, pendingSaveKeys, registerPendingSave } from "./pending-saves";
import { pendingSaveLabel } from "./save-failure";
import { trackSessionPicture } from "./session-picture-invalidation";
import { barterInventoryStore, barterLogStore, logBarterSession, setCrowCoins } from "$lib/stores/bartering";
import {
	addTrade,
	clearAllRouteLogs,
	clearRoute,
	currentRouteStore,
	deleteRouteLog,
	finalizeRoute,
	loadBarterMapLayout,
	routeFinalizingStore,
	routeLogsStore,
} from "$lib/stores/bartering-routes";
import { addCraftingSession, craftingLogStore } from "$lib/stores/crafting-log";
import { fishingSessionStore, gatheringSessionStore } from "$lib/stores/manual-sessions";
import { deleteGrindingSession, grindingLogStore } from "$lib/stores/grinding";
import { deleteHuntingSession, huntingLogStore } from "$lib/stores/hunting";
import { lootLogsStore } from "$lib/stores/loot-logs";
import { captureSessionStore } from "$lib/stores/loot-session";
import { lootSettingsStore } from "$lib/stores/loot-settings";
import { refreshCategoryPrices } from "$lib/stores/market-prices";
import { setHoursSpent, treasureProgressStore } from "$lib/stores/treasure";
import { checkWeeklyRollover, weeklyTasksProgressStore } from "$lib/stores/weekly-tasks";

import { MAX_WHOLE_QTY } from "$lib/utils/quantity";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Let the write that never ends end after all, so the next test starts clean. */
const endIt = () => (slow.clear(), run(FOREVER));
/** Longer than anyone waits; the tests end it afterwards. */
const FOREVER = 120_000;

/** How long one write takes, by command; every other command answers at once. */
let slow: Map<string, number>;
let failing: Set<string>;
/** What the last finished write of each command sent. */
let disk: Map<string, any>;
/** Writes of one command that ran beside each other (must stay 1). */
let beside: number;
let active: Map<string, number>;

async function backend(cmd: string, args: any): Promise<unknown> {
	if (cmd === "clear_all_data") {
		const keep = [...disk.keys()].filter((c) => c.startsWith("save_loot") || c === "save_notes");
		disk = new Map(keep.map((c) => [c, disk.get(c)]));
		await sleep(slow.get(cmd) ?? 0);
		return [];
	}
	if (cmd === "fetch_market_prices") return [{ id: 1, price: 5 }];
	if (cmd === "load_barter_map_layout") return { schemaVersion: 1, customNodes: [] };
	if (cmd === "load_loot_log") return [];
	if (!cmd.startsWith("save_")) return undefined;
	const sent = JSON.parse(JSON.stringify(args));
	const now = (active.get(cmd) ?? 0) + 1;
	active.set(cmd, now);
	beside = Math.max(beside, now);
	const ms = slow.get(cmd);
	if (ms) await sleep(ms);
	active.set(cmd, active.get(cmd)! - 1);
	if (failing.has(cmd)) throw new Error("disk full");
	disk.set(cmd, sent);
	return undefined;
}

const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd).length;
const messages = () => showToast.mock.calls.filter((c) => c[1] === "error").map((c) => c[0] as string);
const craft = (name: string) => addCraftingSession(name, name, "alchemy", 1, 1, 1, 1);
const crafts = () => (disk.get("save_crafting_log")?.sessions ?? []).map((s: { recipeId: string }) => s.recipeId);
const trade = () =>
	addTrade({ nodeId: "n", receiveName: "T", receiveTier: 2, qty: 1, silverPerUnit: 1, receiveItemId: "thing" });

let loot: Awaited<ReturnType<typeof initLoot>>;

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	slow = new Map();
	failing = new Set();
	disk = new Map();
	active = new Map();
	beside = 0;
	invoke.mockReset().mockImplementation(backend);
	craftingLogStore.set([]);
	fishingSessionStore.resetAfterClear();
	gatheringSessionStore.resetAfterClear();
	currentRouteStore.set(null);
	routeLogsStore.set([]);
	barterInventoryStore.set({ items: {}, crowCoins: 0, lastUpdated: "" });
	loot = await initLoot();
	discardPendingSaves();
	showToast.mockReset();
	invoke.mockClear();
});
afterEach(async () => {
	slow.clear();
	failing.clear();
	await run(SAVE_WAIT_MS * 3);
	discardPendingSaves();
	await loot.cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** Every save without a wait of its own, and the three loot ones: what starts it. */
const SAVES: { cmd: string; key: string; start: () => unknown }[] = [
	{ cmd: "save_crafting_log", key: "crafting-log", start: () => craft("a") },
	{ cmd: "save_fishing_sessions", key: "fishing-sessions", start: () => fishingSessionStore.start() },
	{ cmd: "save_gathering_sessions", key: "gathering-sessions", start: () => gatheringSessionStore.start(false) },
	{ cmd: "save_grinding_log", key: "grinding-log", start: () => (grindingLogStore.set([]), deleteGrindingSession("x")) },
	{ cmd: "save_hunting_log", key: "hunting-log", start: () => (huntingLogStore.set([]), deleteHuntingSession("x")) },
	{ cmd: "save_treasure_progress", key: "treasure-progress", start: () => (treasureProgressStore.set([]), setHoursSpent("p", "t", 2)) },
	{ cmd: "save_barter_log", key: "bartering:barter log", start: () => (barterLogStore.set([]), logBarterSession({ date: "d" } as never)) },
	{ cmd: "save_barter_route_log", key: "bartering-routes:route log", start: () => deleteRouteLog("x") },
	{ cmd: "save_barter_route_current", key: "bartering-routes:current route", start: () => clearRoute() },
	{ cmd: "save_barter_inventory", key: "bartering:barter inventory", start: () => (trade(), finalizeRoute()) },
	{ cmd: "save_barter_map_layout", key: "bartering-routes:map layout", start: () => loadBarterMapLayout() },
	{
		cmd: "save_weekly_tasks",
		key: "weekly-tasks",
		start: () => (weeklyTasksProgressStore.set([{ taskId: "t", weekStartIso: "2020-01-05" }] as never), checkWeeklyRollover()),
	},
	{ cmd: "save_market_prices", key: "market-prices", start: () => refreshCategoryPrices("alchemy", [{ name: "Item" }]) },
	{ cmd: "save_loot_settings", key: "loot:settings", start: () => lootSettingsStore.update((s) => ({ ...s, freqHz: 3 })) },
	{ cmd: "save_loot_current", key: "loot:current session", start: () => captureSessionStore.set({ id: "s", startedAt: 1, rows: [], scanLog: [] } as never) },
	{ cmd: "save_loot_log", key: "loot:log", start: () => lootLogsStore.set([{ id: "l" }] as never) },
];

describe.each(SAVES)("$cmd on its way", ({ cmd, key, start }) => {
	/** Start the save and wait until it runs (the loot ones wait half a second first). */
	async function startSlow(ms: number) {
		slow.set(cmd, ms);
		start();
		await run(600);
		expect(active.get(cmd), "the write is running").toBe(1);
		invoke.mockClear();
	}

	it("the flush is over only once it is on disk", async () => {
		await startSlow(2000);
		const done = vi.fn();
		const flush = flushPendingSaves().finally(done);
		await run(1000);
		expect(done).not.toHaveBeenCalled();
		await run(1000);
		slow.clear(); // the prices save a second time, for the time stamp
		await run(2000);
		expect(await flush).toEqual([]);
		expect(disk.has(cmd)).toBe(true);
		expect(beside).toBe(1);
		expect(messages()).toEqual([]);
	});

	it("one that fails is named, with one message, and stays owed", async () => {
		await startSlow(2000);
		failing.add(cmd);
		const flush = flushPendingSaves();
		await run(10_000);
		expect(await flush).toEqual([key]);
		expect(pendingSaveLabel(key)).not.toBe(key);
		expect(messages()).toHaveLength(1);
		failing.clear();
		slow.clear();
		expect(await flushPendingSaves()).toEqual([]);
		expect(disk.has(cmd)).toBe(true);
	});

	it("one that never ends is named when the wait is over", async () => {
		await startSlow(FOREVER);
		const flush = flushPendingSaves({ limitMs: SAVE_WAIT_MS });
		await run(SAVE_WAIT_MS);
		expect(await flush).toEqual([key]);
		expect(disk.has(cmd)).toBe(false);
		await endIt();
	});
});

it("no save command is missing above or in the list of those with a debounce", () => {
	const dir = new URL("../", import.meta.url);
	const files = ["stores/", "services/"].flatMap((d) =>
		readdirSync(new URL(d, dir)).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => new URL(d + f, dir)),
	);
	const found = new Set(files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/invoke(?:<[^(]*>)?\(\s*"(save_\w+|update_settings)"/g)].map((x) => x[1])));
	// Waited for through their own entry in pending-saves; see pending-saves.test.ts and backup-other-windows.test.ts.
	const debounced = ["save_inventory", "save_planner", "save_craft_queue", "save_ship_progress", "save_sailor_roster", "save_notes", "update_settings"];
	expect([...found].sort()).toEqual([...SAVES.map((s) => s.cmd), ...debounced].sort());
});

it("individual log deletions close only their picture previews", () => {
	const grind = vi.fn();
	const hunt = vi.fn();
	const barter = vi.fn();
	const otherBarter = vi.fn();
	trackSessionPicture({ kind: "grinding", entryId: "same" }, grind);
	trackSessionPicture({ kind: "hunting", entryId: "same" }, hunt);
	trackSessionPicture({ kind: "barter", entryId: "same" }, barter);
	trackSessionPicture({ kind: "barter", entryId: "other" }, otherBarter);
	deleteGrindingSession("same");
	expect(grind).toHaveBeenCalledOnce();
	expect(hunt).not.toHaveBeenCalled();
	deleteHuntingSession("same");
	expect(hunt).toHaveBeenCalledOnce();
	expect(barter).not.toHaveBeenCalled();
	deleteRouteLog("same");
	expect(barter).toHaveBeenCalledOnce();
	expect(otherBarter).not.toHaveBeenCalled();
	clearAllRouteLogs();
	expect(otherBarter).toHaveBeenCalledOnce();
});

describe("order of the writes of one file", () => {
	it("crafts logged while a write runs go together after it, and the last state is on disk", async () => {
		slow.set("save_crafting_log", 1000);
		craft("a");
		await run(100);
		craft("b");
		craft("c");
		await run(5000);
		expect(beside).toBe(1);
		expect(calls("save_crafting_log")).toBe(2);
		expect(crafts()).toEqual(["c", "b", "a"]);
	});

	it("a save at once also writes the change whose timer still waits, once", async () => {
		trade();
		clearRoute();
		await run(2000);
		expect(calls("save_barter_route_current")).toBe(1);
		expect(disk.get("save_barter_route_current").data).toBeNull();
	});

	it("the barter inventory has one queue, for an edit and for a finished route", async () => {
		slow.set("save_barter_inventory", 1000);
		setCrowCoins(5);
		await run(600);
		trade();
		void finalizeRoute();
		await run(5000);
		expect(beside).toBe(1);
		expect(disk.get("save_barter_inventory").data).toMatchObject({ crowCoins: 5, items: { thing: 1 } });
	});

	it("the loot session during a capture: one write at a time, and the last state ends on disk", async () => {
		slow.set("save_loot_current", 2000);
		for (let i = 1; i <= 5; i++) {
			captureSessionStore.set({ id: `s${i}`, startedAt: 1, rows: [], scanLog: [] } as never);
			await run(600);
		}
		await run(5000);
		expect(beside).toBe(1);
		expect(disk.get("save_loot_current").session.id).toBe("s5");
	});

	it("the answer of a save that waited is the answer of the write that took it along", async () => {
		slow.set("save_x", 1000);
		const save = createOwedWrite("x", async () => void (await invoke("save_x", {})));
		const first = save();
		await run(500);
		const second = save();
		const third = save();
		await run(500);
		failing.add("save_x");
		await run(1000);
		expect([await first, await second, await third]).toEqual([true, false, false]);
		expect(calls("save_x")).toBe(2);
		expect(messages()).toHaveLength(1);
	});
});

it("locks the current route until a slow log write finishes and credits it once", async () => {
	slow.set("save_barter_route_log", 2000);
	trade();
	const original = get(currentRouteStore);
	const saved = finalizeRoute();
	expect(get(routeFinalizingStore)).toBe(true);
	await run(1000);
	expect(await finalizeRoute()).toBeNull();
	trade();
	clearRoute();
	expect(get(currentRouteStore)).toBe(original);
	expect(get(barterInventoryStore).items).toEqual({});

	await run(1000);
	expect(await saved).toMatchObject({ id: original!.id });
	expect(calls("save_barter_route_log")).toBe(1);
	expect(disk.get("save_barter_route_log").logs).toHaveLength(1);
	expect(disk.get("save_barter_inventory").data.items).toEqual({ thing: 1 });
	expect(get(currentRouteStore)).toBeNull();
	expect(get(routeFinalizingStore)).toBe(false);
	trade();
	expect(get(currentRouteStore)?.trades).toHaveLength(1);
});

it("saves auto-credited inventory within the Rust i32 range", async () => {
	barterInventoryStore.update((inv) => ({ ...inv, items: { thing: MAX_WHOLE_QTY - 1 } }));
	trade();
	trade();
	expect(await finalizeRoute()).not.toBeNull();
	await run(0);
	expect(disk.get("save_barter_inventory").data.items).toEqual({ thing: MAX_WHOLE_QTY });
});

it("a finished route that cannot be saved stays open and says so every time", async () => {
	failing.add("save_barter_route_log");
	const coins = get(barterInventoryStore);
	trade();
	for (let i = 1; i <= 2; i++) {
		expect(await finalizeRoute()).toBeNull();
		expect(messages()).toHaveLength(i);
	}
	expect(get(currentRouteStore)!.trades).toHaveLength(1);
	expect(get(barterInventoryStore)).toBe(coins);
	expect(get(routeFinalizingStore)).toBe(false);
	failing.delete("save_barter_route_log");
	expect(await finalizeRoute()).not.toBeNull();
	expect(get(currentRouteStore)).toBeNull();
	expect(get(barterInventoryStore).items).toEqual({ thing: 1 });
});

describe("a write that never ends", () => {
	it("does not keep the flush from writing the other data, also when the flush started it", async () => {
		const other = vi.fn();
		registerPendingSave("stuck", () => sleep(FOREVER));
		registerPendingSave("other", other);
		const flush = flushPendingSaves({ limitMs: SAVE_WAIT_MS });
		await run(0);
		expect(other).toHaveBeenCalledOnce();
		await run(SAVE_WAIT_MS);
		expect(await flush).toEqual(["stuck"]);
		await endIt();
	});

	it("Clear All Data deletes nothing and names what is still being saved", async () => {
		slow.set("save_crafting_log", FOREVER);
		craft("a");
		const clear = clearAllData(false);
		await run(SAVE_WAIT_MS + 100);
		await clear;
		expect(calls("clear_all_data")).toBe(0);
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(messages()).toHaveLength(1);
		expect(messages()[0]).toContain("Nothing was deleted: Crafting log");
		// Saving goes on for the rest of the app.
		setHoursSpent("p", "t", 4);
		await run(10);
		expect(disk.has("save_treasure_progress")).toBe(true);
		await endIt();
	});

	it("a price save that never ends does not hang Clear All Data either", async () => {
		slow.set("save_market_prices", FOREVER);
		void refreshCategoryPrices("alchemy", [{ name: "Item" }]);
		await run(10);
		const clear = clearAllData(false);
		await run(SAVE_WAIT_MS + 100);
		await clear;
		expect(calls("clear_all_data")).toBe(0);
		expect(messages()[0]).toContain("Nothing was deleted: Market prices");
		await endIt();
	});

	it("data that the clear keeps anyway (loot) does not stop it", async () => {
		lootLogsStore.set([]);
		await run(600); // a good save: an earlier test told about a slow one
		slow.set("save_loot_log", FOREVER);
		lootLogsStore.set([{ id: "l" }] as never);
		await run(600);
		const clear = clearAllData(false);
		await run(SAVE_WAIT_MS + 100);
		await clear;
		expect(calls("clear_all_data")).toBe(1);
		// Not about the clear, which went through: the save itself takes too long.
		expect(messages()).toEqual([expect.stringContaining("Saving Loot log is taking too long")]);
		await endIt();
	});
});

describe("Clear All Data and a save around the delete", () => {
	it("waits for a save on its way, so it cannot land after the delete", async () => {
		slow.set("save_crafting_log", 2000);
		craft("a");
		const clear = clearAllData(false);
		await run(1000);
		expect(calls("clear_all_data")).toBe(0);
		await run(5000);
		await clear;
		expect(disk.has("save_crafting_log")).toBe(false);
		expect(get(craftingLogStore)).toEqual([]);
	});

	it("a save that starts during the delete does not bring the data back; the loot one is written after it", async () => {
		slow.set("clear_all_data", 1000);
		craft("a");
		setCrowCoins(5);
		const clear = clearAllData(false);
		await run(100);
		expect(calls("clear_all_data")).toBe(1);
		craft("b"); // at once
		setCrowCoins(9); // half a second later
		lootLogsStore.set([{ id: "l" }] as never);
		await run(800);
		expect(disk.size).toBe(0);
		await run(5000);
		await clear;
		expect(disk.has("save_crafting_log")).toBe(false);
		expect(disk.has("save_barter_inventory")).toBe(false);
		expect(disk.get("save_loot_log").logs).toEqual([{ id: "l" }]);
		// And the next change is saved as always.
		craft("c");
		await run(10);
		expect(crafts()).toEqual(["c"]);
	});
});

it("no store calls the flush (its own save would wait for itself)", () => {
	const dir = new URL("../stores/", import.meta.url);
	const code = (f: string) => readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
	const stores = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.includes("test"));
	expect(stores.length).toBeGreaterThan(20);
	expect(stores.filter((f) => code(f).includes("flushPendingSaves"))).toEqual([]);
});
