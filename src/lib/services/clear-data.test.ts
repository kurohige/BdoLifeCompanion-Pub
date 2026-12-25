/**
 * "Clear All Data" over the real stores, with a fake disk behind `invoke`:
 * a file that cannot be deleted stays on screen and on disk and is named,
 * everything else is reset, and a failure before the delete deletes nothing.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
const emitted: { event: string; payload: unknown }[] = [];
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async () => () => undefined),
	emit: vi.fn(async (event: string, payload: unknown) => void emitted.push({ event, payload })),
}));
const flushChildren = vi.fn();
vi.mock("./app-exit", () => ({ flushChildWindowsForBackup: () => flushChildren() }));
const showToast = vi.fn();
const dismissToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({
	showToast: (...a: unknown[]) => showToast(...a),
	dismissToast: (...a: unknown[]) => dismissToast(...a),
}));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

vi.mock("$lib/stores/item-info", async () => {
	const { writable } = await import("svelte/store");
	const gameIds = new Map(Array.from({ length: 300 }, (_, i) => [`item ${i}`, i + 1] as const));
	return { itemIndexStore: writable({ gameIds }), ensureItemIndex: vi.fn(async () => undefined) };
});

import { CLEAR_PARTS, CLEAR_FAILURE_TOAST_MS, clearAllData, dismissClearFailure } from "./clear-data";
import { discardPendingSaves, pendingSaveKeys, registerPendingSave } from "./pending-saves";
import * as marketPrices from "$lib/stores/market-prices";
import { inventoryStore, setInventoryQuantity } from "$lib/stores/inventory";
import { craftingLogStore, addCraftingSession } from "$lib/stores/crafting-log";
import {
	craftingSessionStore, startCraftingSession, startRecipeCraftingSession,
	stopCraftingSession, stoppedRecipeCraftingSessionStore,
} from "$lib/stores/crafting-session";
import { cleanupManualSessions, fishingSessionStore, gatheringSessionStore } from "$lib/stores/manual-sessions";
import { plannerPlansStore, activePlanIdStore } from "$lib/stores/planner";
import { shipProgressStore, shipIngredientsStore, updateShipIngredient } from "$lib/stores/bartering";
import { barterMapLayoutStore } from "$lib/stores/bartering-routes";
import { notesStore, loadNotesData, addNote } from "$lib/stores/notes";
import { settingsStore, updateSetting, initSettings } from "$lib/stores/settings";
import { DEFAULT_SETTINGS } from "./persistence";
import { blockSaves, allowSaves, savesBlocked } from "./load-guard";
import type { Note } from "$lib/models/notes";
import { trackSessionPicture } from "./session-picture-invalidation";

const rust = readFileSync(new URL("../../../src-tauri/src/lib.rs", import.meta.url), "utf8");
const dataFiles = readFileSync(new URL("../../../src-tauri/src/data_file.rs", import.meta.url), "utf8");
const NOTES = { schema_version: 2, categories: [{ key: "c", name: "c", color: "amber", order: 0, created: 1 }], notes: [] };
const note = (id: string) =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "" }) as Note;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const products = Array.from({ length: 300 }, (_, i) => ({ name: `item ${i}` }));
/** A clear while the clock runs. */
async function clearAfter(includeNotes: boolean, ms = 5000) {
	const done = clearAllData(includeNotes);
	await vi.advanceTimersByTimeAsync(ms);
	await done;
}
const messages = () => showToast.mock.calls.map((c) => c[0] as string);

/** What the fake disk holds, by file; `locked` cannot be deleted. */
let disk: Map<string, any>;
let locked: Set<string>;
let revision: number;
/** Commands that fail. */
let failing: Set<string>;

const FILES: Record<string, string> = {
	save_inventory: "inventory.csv",
	save_crafting_log: "crafting_log.json",
	save_fishing_sessions: "fishing_sessions.json",
	save_gathering_sessions: "gathering_sessions.json",
	save_planner: "planner.json",
	save_ship_progress: "ship_progress.json",
	save_market_prices: "market_prices.json",
};

async function backend(cmd: string, args: any): Promise<unknown> {
	if (failing.has(cmd)) throw `${cmd} failed`;
	if (cmd === "clear_all_data") {
		const files = CLEAR_PARTS.map((p) => p.file).filter((f) => f !== "notes.json" || args.includeNotes);
		const kept = files.filter((f) => locked.has(f));
		for (const f of files) if (!kept.includes(f)) disk.delete(f);
		if (args.includeNotes && !kept.includes("notes.json")) revision++;
		return kept;
	}
	if (cmd === "load_notes") return { data: disk.get("notes.json") ?? { ...NOTES, categories: [] }, revision };
	if (cmd === "take_recovered_files") return [];
	if (cmd === "load_settings_synced") return { settings: { ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true }, revision: 0 };
	if (cmd === "update_settings") return 1;
	if (cmd === "fetch_market_prices") {
		await sleep(50);
		return args.itemIds.split(",").map((id: string) => ({ id: Number(id), price: 10 }));
	}
	if (cmd === "save_notes") {
		disk.set("notes.json", args.data);
		return { saved: true, revision: ++revision };
	}
	if (FILES[cmd]) disk.set(FILES[cmd], args);
	return undefined;
}

const toast = () => {
	expect(showToast).toHaveBeenCalledTimes(1);
	const [message, type, ms] = showToast.mock.calls[0] as [string, string, number];
	expect(type).toBe("error");
	expect(ms).toBe(CLEAR_FAILURE_TOAST_MS);
	return message;
};
const cleared = () => invoke.mock.calls.some((c) => c[0] === "clear_all_data");

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	discardPendingSaves();
	disk = new Map<string, any>(CLEAR_PARTS.map((p) => [p.file, "old"]));
	disk.set("notes.json", { ...NOTES, notes: [note("a")] });
	locked = new Set();
	failing = new Set();
	revision = 1;
	invoke.mockReset().mockImplementation(backend);
	flushChildren.mockReset().mockResolvedValue({ failed: [], silent: [] });
	inventoryStore.set(new Map([["beer", 5]]));
	craftingLogStore.set([{ id: "s" }] as never);
	plannerPlansStore.set([{ id: "p" }] as never);
	activePlanIdStore.set("p");
	shipProgressStore.set([{ variant: "x" }] as never);
	shipIngredientsStore.set({ bone: 3 });
	await initSettings();
	updateSetting("favorites", ["r1"]);
	await loadNotesData();
	showToast.mockReset();
	dismissToast.mockReset();
	emitted.length = 0;
});
afterEach(() => {
	cleanupManualSessions();
	discardPendingSaves();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Clear All Data", () => {
	it("keeps a locked activity's draft and clears deleted activities and crafting timers", async () => {
		fishingSessionStore.resetAfterClear();
		gatheringSessionStore.resetAfterClear();
		await fishingSessionStore.init();
		await gatheringSessionStore.init();
		fishingSessionStore.start();
		gatheringSessionStore.start(false);
		startRecipeCraftingSession({ category: "cooking", recipeId: "beer" });
		stopCraftingSession();
		startCraftingSession("cooking");
		expect(get(stoppedRecipeCraftingSessionStore)).not.toBeNull();
		locked.add("fishing_sessions.json");
		const closeFish = vi.fn();
		const closeGather = vi.fn();
		const detachFish = trackSessionPicture({ kind: "fishing", entryId: "f" }, closeFish);
		const detachGather = trackSessionPicture({ kind: "gathering", entryId: "g" }, closeGather);
		try {
			await clearAllData(false);
			expect(get(fishingSessionStore).draft?.state).toBe("running");
			expect(get(gatheringSessionStore).draft).toBeNull();
			expect(get(craftingSessionStore)).toBeNull();
			expect(get(stoppedRecipeCraftingSessionStore)).toBeNull();
			expect(disk.has("fishing_sessions.json")).toBe(true);
			expect(disk.has("gathering_sessions.json")).toBe(false);
			expect(closeFish).not.toHaveBeenCalled();
			expect(closeGather).toHaveBeenCalledOnce();
			expect(toast()).toContain("Fishing sessions");
		} finally {
			detachFish();
			detachGather();
			fishingSessionStore.resetAfterClear();
		}
	});

	it("success: resets everything on the list, keeps notes and settings, says nothing", async () => {
		await clearAllData(false);
		expect(get(inventoryStore).size).toBe(0);
		expect(get(craftingLogStore)).toEqual([]);
		expect(get(plannerPlansStore)).toEqual([]);
		expect(get(activePlanIdStore)).toBeNull();
		expect(get(shipProgressStore)).toEqual([]);
		expect(get(settingsStore).favorites).toEqual([]);
		expect(get(notesStore).map((n) => n.id)).toEqual(["a"]);
		expect(disk.has("notes.json")).toBe(true);
		expect(flushChildren).not.toHaveBeenCalled();
		expect(emitted).toEqual([]);
		expect(showToast).not.toHaveBeenCalled();
	});

	it("success: ship ingredients do not come back, and the empty map layout has its version", async () => {
		await clearAllData(false);
		expect(get(shipIngredientsStore)).toEqual({});
		updateShipIngredient("glue", 1);
		await vi.advanceTimersByTimeAsync(600);
		expect(disk.get("ship_progress.json").data.ingredients).toEqual({ glue: 1 });
		expect(get(barterMapLayoutStore).schemaVersion).toBe(2);
	});

	it("success with notes: they are gone here and the other windows are told", async () => {
		await clearAllData(true);
		expect(get(notesStore)).toEqual([]);
		expect(disk.get("notes.json").notes).toEqual([]);
		expect(flushChildren).toHaveBeenCalledTimes(1);
		expect(emitted).toEqual([{ event: "data-cleared", payload: { source: "main" } }]);
		expect(showToast).not.toHaveBeenCalled();
	});

	it("partial: what stayed is still shown and named, the rest is reset", async () => {
		locked = new Set(["inventory.csv", "ship_progress.json", "barter_log.legacy.json", "announcements_cache.json"]);
		await clearAllData(false);
		expect([...get(inventoryStore)]).toEqual([["beer", 5]]);
		expect(get(shipIngredientsStore)).toEqual({ bone: 3 });
		expect(get(craftingLogStore)).toEqual([]);
		expect(get(plannerPlansStore)).toEqual([]);
		const message = toast();
		expect(message).toContain("Inventory, Old barter log, Ship progress, announcements_cache.json.");
		expect(message).not.toContain("Planner");
		expect(message).toContain("try again");
		await vi.advanceTimersByTimeAsync(2000);
		expect(disk.get("inventory.csv"), "the kept file is not overwritten").toBe("old");
	});

	it("partial: an edit that was waiting when the clear began is in the file that stayed", async () => {
		locked = new Set(["inventory.csv"]);
		setInventoryQuantity("wine", 7);
		await clearAllData(false);
		expect(get(inventoryStore).get("wine")).toBe(7);
		expect(JSON.stringify(disk.get("inventory.csv"))).toContain("wine");
	});

	it("partial: a write that cannot be saved stays owed for a kept file, and is dropped for a deleted one", async () => {
		locked = new Set(["inventory.csv"]);
		failing = new Set(["save_inventory", "save_ship_progress"]);
		setInventoryQuantity("wine", 7);
		updateShipIngredient("glue", 1);
		await clearAllData(false);
		expect(pendingSaveKeys()).toContain("inventory");
		expect(pendingSaveKeys()).not.toContain("bartering:ship progress");
	});

	it("notes that could not be deleted: still shown, named, and no other window is told to drop them", async () => {
		locked = new Set(["notes.json"]);
		addNote(note("late"));
		await clearAllData(true);
		expect(get(notesStore).map((n) => n.id)).toEqual(["late", "a"]);
		expect(disk.get("notes.json").notes.map((n: Note) => n.id)).toEqual(["late", "a"]);
		expect(emitted).toEqual([]);
		expect(toast()).toContain("Still there: Notes.");
	});

	it.each([
		["Rust refuses before deleting", () => failing.add("clear_all_data")],
		["the price refresh cannot be stopped", () => vi.spyOn(marketPrices, "pauseMarketPriceRefresh").mockRejectedValue("x")],
		["the other windows cannot be asked", () => flushChildren.mockRejectedValue("x")],
	])("total: %s: nothing is deleted or reset, and it says so", async (_name, breakIt) => {
		breakIt();
		await clearAllData(true);
		expect(disk.size).toBe(CLEAR_PARTS.length);
		expect(get(inventoryStore).get("beer")).toBe(5);
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(get(notesStore)).toHaveLength(1);
		expect(get(settingsStore).favorites).toEqual(["r1"]);
		expect(emitted).toEqual([]);
		expect(toast()).toContain("nothing was deleted");
	});

	it("opening the confirmation again takes the failure message away, so it does not cover the button", async () => {
		showToast.mockReturnValue("toast-9");
		flushChildren.mockResolvedValue({ failed: [], silent: ["scratchpad"] });
		await clearAllData(true);
		expect(dismissToast).not.toHaveBeenCalled();
		dismissClearFailure();
		expect(dismissToast).toHaveBeenCalledWith("toast-9");
		dismissClearFailure();
		expect(dismissToast).toHaveBeenCalledTimes(1);
	});

	it("a window that does not answer: nothing is deleted, and it says which to close", async () => {
		flushChildren.mockResolvedValue({ failed: [], silent: ["scratchpad"] });
		await clearAllData(true);
		expect(cleared()).toBe(false);
		expect(get(notesStore)).toHaveLength(1);
		expect(toast()).toContain("did not answer");
	});

	it.each(["en", "es"])("the confirmation names the barter route in progress (%s)", (lang) => {
		const all = JSON.parse(readFileSync(new URL(`../../../messages/${lang}.json`, import.meta.url), "utf8"));
		expect(all.settings_data_clear_confirm).toContain(lang === "en" ? "current route" : "ruta actual");
		expect(all.settings_data_clear_confirm).toContain(lang === "en" ? "saved picture channels" : "canales de imágenes guardados");
	});

	it("lists the same files as Rust", () => {
		const list = rust.match(/const CLEAR_ALL_DATA_FILES: &\[&str\] = &\[([^\]]*)\]/)![1];
		const files = [...list.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
		const notes = dataFiles.match(/NOTES = "([^"]+)"/)![1];
		expect(CLEAR_PARTS.map((p) => p.file).sort()).toEqual([...files, notes].sort());
	});
});

describe("Clear All Data and a price refresh", () => {
	beforeEach(() => marketPrices.marketPricesStore.set({ version: 1, regions: {} }));
	const stamp = () => get(marketPrices.marketPricesStore).regions.NA?.fetchedAt?.alchemy;

	it("a window that does not answer: the running refresh finishes", async () => {
		flushChildren.mockImplementation(() => sleep(60).then(() => ({ failed: [], silent: ["scratchpad"] })));
		const refresh = marketPrices.refreshCategoryPrices("alchemy", products);
		await clearAfter(true);
		expect(await refresh).toEqual({ priced: 300, unpriced: 0, failedBatches: 0 });
		expect(stamp()).toBeTypeOf("number");
	});

	it("a refresh started while the other windows are asked does not survive the delete", async () => {
		flushChildren.mockImplementation(() => sleep(120).then(() => ({ failed: [], silent: [] })));
		const done = clearAllData(true);
		const refresh = marketPrices.refreshCategoryPrices("alchemy", products);
		await vi.advanceTimersByTimeAsync(5000);
		await done;
		expect((await refresh).cancelled).toBe(true);
		expect(disk.has("market_prices.json")).toBe(false);
		expect(get(marketPrices.marketPricesStore).regions).toEqual({});
	});

	it("no refresh starts between the stop and the end of the clear, and one does afterwards", async () => {
		registerPendingSave("inventory", () => sleep(100)); // a slow write before the delete
		const done = clearAllData(false);
		await vi.advanceTimersByTimeAsync(20);
		const refused = marketPrices.refreshCategoryPrices("alchemy", products);
		await vi.advanceTimersByTimeAsync(5000);
		await done;
		await refused;
		expect(disk.has("market_prices.json")).toBe(false);
		expect(stamp()).toBeUndefined();
		const after = marketPrices.refreshCategoryPrices("alchemy", products);
		await vi.advanceTimersByTimeAsync(5000);
		expect((await after).priced).toBe(300);
	});
});

describe("messages about a save that fails around the clear", () => {
	beforeEach(() => {
		failing = new Set(["save_inventory", "save_crafting_log", "save_grinding_log", "save_hunting_log", "save_barter_log"]);
		setInventoryQuantity("wine", 7);
	});

	it("data the clear deletes: no message, not even from a save after the delete", async () => {
		await clearAfter(false);
		expect(get(inventoryStore).size).toBe(0);
		expect(messages()).toEqual([]);
	});

	it("a file that could not be deleted is still reported", async () => {
		locked = new Set(["inventory.csv"]);
		await clearAfter(false);
		expect(messages()).toHaveLength(2);
		expect(messages().some((t) => t.startsWith("Could not save Inventory."))).toBe(true);
		expect(messages().some((t) => t.includes("Still there: Inventory."))).toBe(true);
	});

	it("nothing deleted: still reported", async () => {
		failing.add("clear_all_data");
		await clearAfter(false);
		expect(messages().some((t) => t.startsWith("Could not save Inventory."))).toBe(true);
	});

	it("settings, loot and notes that stay are reported, once each", async () => {
		failing.add("save_notes");
		addNote(note("late"));
		for (const key of ["settings", "loot:log"]) {
			registerPendingSave(key, () => Promise.reject(new Error("disk full")));
		}
		await clearAfter(false, 100);
		const labels = messages().map((t) => /^Could not save ([^.]+)\./.exec(t)?.[1]);
		expect(labels.sort()).toEqual(["Loot log", "Notes", "Settings"]);
	});

	it("notes another window could not save: reported when they stay, not when they go", async () => {
		flushChildren.mockResolvedValue({ failed: ["notes"], silent: [] });
		await clearAfter(true);
		expect(messages()).toEqual([]);
		locked = new Set(["notes.json"]);
		await clearAfter(true);
		expect(messages().some((t) => t.startsWith("Could not save Notes."))).toBe(true);
	});

	it("after the clear a failed save shows its message at once again", async () => {
		await clearAfter(false);
		setInventoryQuantity("beer", 1);
		await vi.advanceTimersByTimeAsync(600);
		expect(messages()).toHaveLength(1);
		expect(messages()[0]).toContain("Could not save Inventory.");
	});
});

describe("saves blocked because a file could not be read at startup", () => {
	afterEach(() => {
		for (const key of ["crafting-log", "ship-progress", "notes", "barter-inventory"]) allowSaves(key);
	});

	it("a file the clear deleted can be saved again without a restart", async () => {
		blockSaves("crafting-log");
		blockSaves("barter-inventory");
		await clearAfter(false);
		expect(savesBlocked("crafting-log")).toBe(false);
		expect(savesBlocked("barter-inventory")).toBe(false);
	});

	it("a file that could not be deleted stays blocked", async () => {
		blockSaves("crafting-log");
		blockSaves("ship-progress");
		locked = new Set(["crafting_log.json"]);
		await clearAfter(false);
		expect(savesBlocked("crafting-log")).toBe(true);
		expect(savesBlocked("ship-progress")).toBe(false);
	});

	it("nothing deleted (the clear failed): everything stays blocked", async () => {
		blockSaves("crafting-log");
		failing.add("clear_all_data");
		await clearAfter(false);
		expect(savesBlocked("crafting-log")).toBe(true);
	});

	it("notes stay blocked when the owner left 'Also delete my notes' off", async () => {
		blockSaves("notes");
		await clearAfter(false);
		expect(savesBlocked("notes")).toBe(true);
	});

	it("notes that were deleted can be saved again", async () => {
		blockSaves("notes");
		await clearAfter(true);
		expect(savesBlocked("notes")).toBe(false);
	});

	it("a log written after the clear reaches the disk", async () => {
		blockSaves("crafting-log");
		await clearAfter(false);
		invoke.mockClear();
		addCraftingSession("r", "Recipe", "alchemy", 1, 1, 1, 1);
		await vi.advanceTimersByTimeAsync(10);
		expect(invoke.mock.calls.some((c) => c[0] === "save_crafting_log")).toBe(true);
	});
});
