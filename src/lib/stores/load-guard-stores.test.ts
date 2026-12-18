/**
 * A failed load must block that store's saves until a clean load; a missing
 * file (the Rust side answers with an empty value) is a clean load.
 * Covers the inventory (debounced + exit flush), treasure (direct save) and
 * crafting log (direct save) stores.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...a: unknown[]) => invoke(...a),
}));

import { initInventory, addToInventory } from "./inventory";
import { loadTreasureProgress, markPieceObtained } from "./treasure";
import { loadCraftingLog, addCraftingSession } from "./crafting-log";
import { flushPendingSaves } from "$lib/services/pending-saves";

function saves(command: string): unknown[][] {
	return invoke.mock.calls.filter((c) => c[0] === command);
}

/** Make `load_*` fail (or answer) and everything else succeed. */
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

describe("inventory load guard", () => {
	it("a failed load blocks the debounced save and the exit flush", async () => {
		backend({ load_inventory: unreadable });
		await initInventory();

		addToInventory("Black Stone", 5);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_inventory")).toHaveLength(0);

		addToInventory("Black Stone", 1);
		await flushPendingSaves();
		expect(saves("save_inventory")).toHaveLength(0);
	});

	it("a missing file (empty list) is a clean load and saving works", async () => {
		backend({ load_inventory: () => [] });
		await initInventory();

		addToInventory("Black Stone", 5);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_inventory")).toHaveLength(1);
	});

	it("a later clean load re-enables saving", async () => {
		backend({ load_inventory: unreadable });
		await initInventory();
		addToInventory("Black Stone", 5);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_inventory")).toHaveLength(0);

		backend({ load_inventory: () => [{ item_id: "black stone", quantity: 2 }] });
		await initInventory();
		addToInventory("Black Stone", 1);
		await vi.advanceTimersByTimeAsync(600);
		expect(saves("save_inventory")).toHaveLength(1);
	});
});

describe("treasure load guard", () => {
	it("blocks a save after a failed load, allows it after a clean load", async () => {
		backend({ load_treasure_progress: unreadable });
		await loadTreasureProgress();
		markPieceObtained("p1", "t1");
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_treasure_progress")).toHaveLength(0);

		backend({ load_treasure_progress: () => ({ pieces: [] }) });
		await loadTreasureProgress();
		markPieceObtained("p1", "t1");
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_treasure_progress")).toHaveLength(1);
	});
});

describe("crafting log load guard", () => {
	it("blocks a save after a failed load, allows it after a clean load", async () => {
		backend({ load_crafting_log: unreadable });
		await loadCraftingLog();
		addCraftingSession("r1", "Recipe", "cooking", 0, 1, 1, 1);
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_crafting_log")).toHaveLength(0);

		backend({ load_crafting_log: () => [] });
		await loadCraftingLog();
		addCraftingSession("r1", "Recipe", "cooking", 0, 1, 1, 1);
		await vi.advanceTimersByTimeAsync(10);
		expect(saves("save_crafting_log")).toHaveLength(1);
	});
});
