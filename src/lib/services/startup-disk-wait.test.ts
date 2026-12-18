/**
 * The app waits at its start until every data file is loaded. A file that does
 * not answer left "Loading..." on the screen for ever, with no word why. Now the
 * loading screen names it after SAVE_WAIT_MS (`lateFilesStore`), and the start
 * goes on by itself when the file answers.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { get } from "svelte/store";

const setCurrentLocale = vi.fn();
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: (l: string) => setCurrentLocale(l) }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
const osLocale = vi.fn();
vi.mock("@tauri-apps/plugin-os", () => ({ locale: () => osLocale() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn(async () => undefined) }));
vi.mock("$lib/stores/toast", async () => {
	const { writable } = await import("svelte/store");
	return { showToast: vi.fn(), dismissToast: vi.fn(), toastStore: writable([]) };
});
vi.mock("$lib/stores/loot-catalog", async (original) => ({ ...(await original<object>()), loadLootCatalog: async () => undefined }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { lateFilesStore, SAVE_WAIT_MS } from "./disk-wait";
import { fileNames, pendingSaveLabel } from "./save-failure";
import { DEFAULT_SETTINGS } from "./persistence";
import { discardPendingSaves } from "./pending-saves";
import { initSettings } from "$lib/stores/settings";
import { initInventory, inventoryStore } from "$lib/stores/inventory";
import { loadCraftingLog } from "$lib/stores/crafting-log";
import { loadGrindingLog } from "$lib/stores/grinding";
import { loadHuntingLog } from "$lib/stores/hunting";
import { loadPlannerData } from "$lib/stores/planner";
import { loadTreasureProgress } from "$lib/stores/treasure";
import { loadBarterInventory, loadBarterLog, loadSailorRoster, loadShipProgress } from "$lib/stores/bartering";
import { loadBarterMapLayout, loadCurrentRoute, loadRouteLogs } from "$lib/stores/bartering-routes";
import { loadWeeklyTasksProgress } from "$lib/stores/weekly-tasks";
import { loadMarketPrices } from "$lib/stores/market-prices";
import { loadNotesData } from "$lib/stores/notes";
import { loadCraftQueue } from "$lib/stores/craft-queue";
import { initLoot } from "./loot-init";

const ANSWERS: Record<string, unknown> = {
	load_settings_synced: { settings: { ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true }, revision: 3 },
	load_inventory: [{ item_id: "beer", quantity: 5 }],
	load_crafting_log: [],
	load_grinding_log: [],
	load_hunting_log: [],
	load_planner: { plans: [], activePlanId: null },
	load_treasure_progress: { pieces: [] },
	load_barter_inventory: { entries: [] },
	load_barter_log: [],
	load_barter_map_layout: { schemaVersion: 999, positionOverrides: {}, customNodes: [] },
	load_barter_route_current: null,
	load_barter_route_log: [],
	migrate_legacy_barter_log: null,
	load_ship_progress: { paths: [] },
	load_sailor_roster: { sailors: [] },
	load_weekly_tasks: { tasks: [], lastResetCheck: new Date().toISOString() },
	load_market_prices: { version: 1, regions: {} },
	load_notes: { data: { schema_version: 2, categories: [{ key: "c", name: "c", color: "amber", order: 0, created: 1 }], notes: [] }, revision: 1 },
	take_recovered_files: [],
	load_craft_queue: { batches: [], secPerCraft: 10 },
	load_loot_settings: null,
	load_loot_current: null,
	load_loot_log: null,
	update_settings: 4,
};

/** Every loader of the startup that reads a data file. */
const LOADERS: (() => Promise<unknown>)[] = [
	initInventory, initSettings, loadCraftingLog, loadGrindingLog, loadPlannerData, loadTreasureProgress, loadHuntingLog,
	loadBarterInventory, loadBarterLog, loadBarterMapLayout, loadCurrentRoute, loadRouteLogs, loadShipProgress,
	loadSailorRoster, loadWeeklyTasksProgress, loadMarketPrices, loadNotesData, loadCraftQueue, initLoot,
];

/** What each command answers in this test. */
let answers: Record<string, unknown>;
/** Commands whose file does not answer, and the ones waiting for it. */
let stuck: Set<string>;
let waiting: { cmd: string; answer: () => void }[];
function diskAnswers() {
	stuck.clear();
	waiting.splice(0).forEach((w) => w.answer());
}
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const named = () => fileNames(get(lateFilesStore), 5, "en");

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	answers = { ...ANSWERS };
	stuck = new Set();
	waiting = [];
	setCurrentLocale.mockReset();
	osLocale.mockReset().mockResolvedValue("en-US");
	invoke.mockReset().mockImplementation(async (cmd: string) => {
		if (stuck.has(cmd)) await new Promise<void>((r) => waiting.push({ cmd, answer: r }));
		return answers[cmd];
	});
});
afterEach(async () => {
	diskAnswers();
	await run(0);
	discardPendingSaves();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("the loading screen when the disk does not answer", () => {
	it("says nothing on a normal start", async () => {
		const seen: string[][] = [];
		const stop = lateFilesStore.subscribe((l) => seen.push(l));
		const start = Promise.all(LOADERS.map((load) => load()));
		await run(0);
		await start;
		await run(3 * SAVE_WAIT_MS);
		stop();
		expect(seen).toEqual([[]]);
	});

	it.each([
		["load_settings_synced", "Settings", initSettings],
		["load_inventory", "Inventory", initInventory],
		["load_crafting_log", "Crafting log", loadCraftingLog],
		["load_grinding_log", "Grinding log", loadGrindingLog],
		["load_hunting_log", "Hunting log", loadHuntingLog],
		["load_planner", "Planner", loadPlannerData],
		["load_treasure_progress", "Treasure progress", loadTreasureProgress],
		["load_barter_inventory", "Barter inventory", loadBarterInventory],
		["load_barter_log", "Barter log", loadBarterLog],
		["load_barter_map_layout", "Barter map layout", loadBarterMapLayout],
		["load_barter_route_current", "Current barter route", loadCurrentRoute],
		["load_barter_route_log", "Barter route log", loadRouteLogs],
		["migrate_legacy_barter_log", "Barter log", loadRouteLogs],
		["load_ship_progress", "Ship progress", loadShipProgress],
		["load_sailor_roster", "Sailor roster", loadSailorRoster],
		["load_weekly_tasks", "Weekly tasks", loadWeeklyTasksProgress],
		["load_market_prices", "Market prices", loadMarketPrices],
		["load_notes", "Notes", loadNotesData],
		["load_craft_queue", "Craft queue", loadCraftQueue],
		["load_loot_settings", "Loot settings", initLoot],
		["load_loot_current", "Current loot session", initLoot],
		["load_loot_log", "Loot log", initLoot],
	])("%s: names %s after the limit, goes on when it answers", async (cmd, name, load) => {
		stuck.add(cmd);
		let over = false;
		const start = load().then(() => (over = true));
		await run(SAVE_WAIT_MS - 1);
		expect(named()).toBe("");
		await run(1);
		expect(named()).toBe(name);
		await run(20 * SAVE_WAIT_MS);
		// Still only waiting: no second load of the file, nothing skipped.
		expect(named()).toBe(name);
		expect(over).toBe(false);
		expect(invoke.mock.calls.filter(([c]) => c === cmd)).toHaveLength(1);
		expect(invoke.mock.calls.filter(([c]) => /^(save|update)_/.test(c as string))).toEqual([]);

		diskAnswers();
		await run(0);
		await start;
		expect(named()).toBe("");
	});

	it("names every file that hangs, each until it answers, and loads its data", async () => {
		stuck.add("load_inventory").add("load_notes");
		const start = Promise.all(LOADERS.map((load) => load()));
		await run(SAVE_WAIT_MS);
		expect(named()).toBe("Inventory and Notes");
		stuck.delete("load_inventory");
		waiting.splice(waiting.findIndex((w) => w.cmd === "load_inventory"), 1)[0].answer();
		await run(0);
		expect(named()).toBe("Notes");
		expect(get(inventoryStore).get("beer")).toBe(5);
		diskAnswers();
		await run(0);
		await start;
		expect(named()).toBe("");
	});

	it("names a file whose first save hangs too: the start waits for that as well", async () => {
		stuck.add("update_settings");
		answers.load_settings_synced = { settings: { ...DEFAULT_SETTINGS, locale: "" }, revision: 0 };
		const start = initSettings();
		await run(SAVE_WAIT_MS);
		expect(named()).toBe("Settings");
		diskAnswers();
		await run(0);
		await start;
		expect(named()).toBe("");
	});

	it("goes when the load ends with an error", async () => {
		invoke.mockImplementation(() => new Promise((_, fail) => waiting.push({ cmd: "load_planner", answer: () => fail("gone") })));
		const start = loadPlannerData();
		await run(SAVE_WAIT_MS);
		expect(named()).toBe("Planner");
		diskAnswers();
		await run(0);
		await start;
		expect(named()).toBe("");
	});
});

describe("the settings are the file that hangs", () => {
	// The first load of a window: the store must not have loaded in an earlier test.
	let fresh: typeof import("$lib/stores/settings");
	beforeEach(async () => {
		vi.resetModules();
		fresh = await import("$lib/stores/settings");
	});

	it("the message is in the Windows language, the saved language comes with the file", async () => {
		osLocale.mockResolvedValue("es-ES");
		stuck.add("load_settings_synced");
		const start = fresh.initSettings();
		await run(SAVE_WAIT_MS - 1);
		expect(setCurrentLocale).not.toHaveBeenCalled();
		await run(1);
		expect(setCurrentLocale.mock.calls).toEqual([["es"]]);
		expect(invoke.mock.calls.filter(([c]) => c === "update_settings")).toEqual([]);
		diskAnswers();
		await run(0);
		await start;
		expect(setCurrentLocale).toHaveBeenLastCalledWith("en");
		expect(get(fresh.settingsStore).locale).toBe("en");
	});

	it("an answer about the Windows language that comes after the file changes nothing", async () => {
		let tell: (l: string) => void = () => undefined;
		osLocale.mockReturnValue(new Promise<string>((r) => (tell = r)));
		stuck.add("load_settings_synced");
		const start = fresh.initSettings();
		await run(SAVE_WAIT_MS);
		diskAnswers();
		await run(0);
		await start;
		tell("es-ES");
		await run(0);
		expect(setCurrentLocale.mock.calls).toEqual([["en"]]);
	});
});

describe("the names", () => {
	it("are listed once each, and the rest is counted", () => {
		expect(fileNames([], 3, "en")).toBe("");
		expect(fileNames(["notes", "notes"], 3, "en")).toBe("Notes");
		expect(fileNames(["settings", "notes", "planner", "inventory"], 2, "en")).toBe("Settings, Notes, and 2 more");
		// "and 1 more" takes the room of the name it hides.
		expect(fileNames(["settings", "notes", "planner"], 2, "en")).toBe("Settings, Notes, and Planner");
	});

	it("every load in the code goes through loadFile with a key that has a name", () => {
		const src = fileURLToPath(new URL("../..", import.meta.url));
		const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|svelte)$/.test(f) && !f.endsWith(".test.ts") && !f.includes("paraglide"));
		const bare: string[] = [];
		const keys: string[] = [];
		for (const f of files) {
			const text = readFileSync(join(src, f), "utf8");
			for (const [, cmd] of text.matchAll(/invoke(?:<[^(]*>)?\(\s*"((?:load|migrate)_\w+)"/g)) bare.push(cmd);
			for (const [, key] of text.matchAll(/loadFile(?:<[^(]*>)?\(\s*"([^"]+)"/g)) keys.push(key);
		}
		// Played on demand, never at the start.
		expect(bare).toEqual(["load_boss_alert_sound"]);
		expect(keys.length).toBeGreaterThanOrEqual(20);
		expect(keys.filter((k) => pendingSaveLabel(k) === k)).toEqual([]);
	});
});
