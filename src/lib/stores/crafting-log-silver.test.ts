/** Silver of a craft through save and load: above i32, and absent when there is none. */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/stores/toast", () => ({ showToast: vi.fn() }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { addCraftingSession, craftingLogStore, loadCraftingLog, type CraftingSession } from "./crafting-log";
import { discardPendingSaves, flushPendingSaves } from "$lib/services/pending-saves";

let file: string;

beforeEach(() => {
	discardPendingSaves();
	file = "[]";
	invoke.mockReset();
	invoke.mockImplementation(async (cmd: string, args?: { sessions: CraftingSession[] }) => {
		if (cmd === "load_crafting_log") return JSON.parse(file);
		if (cmd === "save_crafting_log") file = JSON.stringify(args!.sessions);
		return undefined;
	});
	craftingLogStore.set([]);
});

describe("silver in the craft log", () => {
	it("a value above 2.1 billion survives save and load, whole", async () => {
		await loadCraftingLog();
		addCraftingSession("a", "A", "cooking", 0, 1, 1, 0, 9_876_543_210);
		expect(get(craftingLogStore)[0].silverEarned).toBe(9_876_543_210);
		await flushPendingSaves();
		craftingLogStore.set([]);
		await loadCraftingLog();
		expect(get(craftingLogStore)[0].silverEarned).toBe(9_876_543_210);
	});

	it("no silver, zero, a decimal or a broken number: absent or whole, never 0", async () => {
		await loadCraftingLog();
		addCraftingSession("a", "A", "cooking", 0, 1, 1, 0);
		addCraftingSession("b", "B", "cooking", 0, 1, 1, 0, 0);
		addCraftingSession("c", "C", "cooking", 0, 1, 1, 0, NaN);
		addCraftingSession("d", "D", "cooking", 0, 1, 1, 0, 1234.6);
		await flushPendingSaves();
		const saved = JSON.parse(file) as Record<string, unknown>[];
		expect(saved.map((s) => "silverEarned" in s)).toEqual([true, false, false, false]);
		expect(saved[0].silverEarned).toBe(1235);
	});
});
