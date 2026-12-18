/**
 * The crafting, grinding, hunting and treasure saves, and the loot debounces,
 * used to log a failure to the console and forget it. Now a failure gives one
 * toast per run, stays owed in the pending-saves registry, a retry sends the
 * CURRENT data, and a later good write clears it.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ market_region: "NA", server_region: "NA", favorites: [] }) };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { craftingLogStore, deleteCraftingSession, clearCraftingLog } from "./crafting-log";
import { grindingLogStore, deleteGrindingSession } from "./grinding";
import { huntingLogStore, deleteHuntingSession } from "./hunting";
import { treasureProgressStore, setHoursSpent } from "./treasure";
import { createDebounced } from "$lib/services/loot-init";
import { flushPendingSaves, pendingSaveKeys, discardPendingSaves, registerPendingSave } from "$lib/services/pending-saves";
import { createOwedWrite } from "$lib/services/owed-write";
import { survivesClear } from "$lib/services/data-clear-sync";

type Call = [string, Record<string, unknown>?];
const calls = (cmd: string) => (invoke.mock.calls as Call[]).filter((c) => c[0] === cmd);
let disk = false;

beforeEach(() => {
	invoke.mockReset();
	showToast.mockReset();
	discardPendingSaves();
	disk = false;
	invoke.mockImplementation(async (cmd: string) => {
		if (cmd.startsWith("save_") && !disk) throw new Error("disk full");
		return undefined;
	});
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.useRealTimers());

const sess = (id: string) => ({ id }) as never;

const cases = [
	{
		name: "crafting log", key: "crafting-log", cmd: "save_crafting_log", field: "sessions",
		seed: () => craftingLogStore.set([sess("a"), sess("b"), sess("c")]),
		act: () => deleteCraftingSession("a"),
		change: () => craftingLogStore.set([sess("z")]),
		ids: (d: unknown) => (d as { id: string }[]).map((x) => x.id),
		expectNow: ["z"],
	},
	{
		name: "grinding log", key: "grinding-log", cmd: "save_grinding_log", field: "sessions",
		seed: () => grindingLogStore.set([sess("a"), sess("b")]),
		act: () => deleteGrindingSession("a"),
		change: () => grindingLogStore.set([sess("z")]),
		ids: (d: unknown) => (d as { id: string }[]).map((x) => x.id),
		expectNow: ["z"],
	},
	{
		name: "hunting log", key: "hunting-log", cmd: "save_hunting_log", field: "sessions",
		seed: () => huntingLogStore.set([sess("a"), sess("b")]),
		act: () => deleteHuntingSession("a"),
		change: () => huntingLogStore.set([sess("z")]),
		ids: (d: unknown) => (d as { id: string }[]).map((x) => x.id),
		expectNow: ["z"],
	},
];

describe.each(cases)("$name save failure", (c) => {
	it("toasts once per run, stays owed, retries the current data, clears on success", async () => {
		c.seed();
		c.act();
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain(c.key));
		expect(showToast).toHaveBeenCalledTimes(1);
		c.act(); // a second failure in the same run: no second toast
		await vi.waitFor(() => expect(calls(c.cmd).length).toBe(2));
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain(c.key)); // it failed, so it is owed again
		expect(showToast).toHaveBeenCalledTimes(1);
		c.change();
		disk = true;
		expect(await flushPendingSaves()).toEqual([]);
		const last = calls(c.cmd).at(-1)![1]!;
		expect(c.ids(last[c.field])).toEqual(c.expectNow);
		expect(pendingSaveKeys()).not.toContain(c.key);
		// After a good write, the next failure toasts again.
		disk = false;
		c.change();
		c.act();
		await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
	});
});

describe("treasure progress save failure", () => {
	it("toasts once, stays owed, retries the current data, clears on success", async () => {
		treasureProgressStore.set([]);
		setHoursSpent("p1", "t1", 2);
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("treasure-progress"));
		expect(showToast).toHaveBeenCalledTimes(1);
		setHoursSpent("p1", "t1", 5);
		await vi.waitFor(() => expect(calls("save_treasure_progress").length).toBe(2));
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("treasure-progress"));
		expect(showToast).toHaveBeenCalledTimes(1);
		disk = true;
		expect(await flushPendingSaves()).toEqual([]);
		const sent = calls("save_treasure_progress").at(-1)![1]!.data as { pieces: unknown[] };
		expect(JSON.stringify(sent.pieces)).toContain("5");
		expect(pendingSaveKeys()).not.toContain("treasure-progress");
	});
});

describe("loot debounce", () => {
	it("registers while pending, one toast for repeated failures, retries current data", async () => {
		vi.useFakeTimers();
		let current = 1;
		let ok = false;
		const written: number[] = [];
		const saver = createDebounced("loot:current session", async () => {
			if (!ok) throw new Error("disk full");
			written.push(current);
		});
		saver.schedule();
		expect(pendingSaveKeys()).toContain("loot:current session");
		for (let i = 0; i < 4; i++) {
			await vi.advanceTimersByTimeAsync(600);
			current++;
			saver.schedule();
		}
		await vi.advanceTimersByTimeAsync(600);
		expect(showToast).toHaveBeenCalledTimes(1);
		expect(pendingSaveKeys()).toContain("loot:current session");
		ok = true;
		expect(await flushPendingSaves()).toEqual([]);
		expect(written).toEqual([current]);
		expect(pendingSaveKeys()).not.toContain("loot:current session");
		// Nothing owed: a second flush writes nothing more.
		await saver.flush();
		expect(written.length).toBe(1);
		// A failure after a success toasts again.
		ok = false;
		saver.schedule();
		await vi.advanceTimersByTimeAsync(600);
		expect(showToast).toHaveBeenCalledTimes(2);
	});

	it("a failing flush reports the key to the backup", async () => {
		const saver = createDebounced("loot:log", async () => {
			throw new Error("disk full");
		});
		saver.schedule();
		expect(await flushPendingSaves()).toEqual(["loot:log"]);
		expect(pendingSaveKeys()).toContain("loot:log");
	});
});

describe("Clear All Data", () => {
	it("drops the deleted files' owed writes and keeps the loot ones", () => {
		for (const k of ["crafting-log", "grinding-log", "hunting-log", "treasure-progress"]) {
			expect(survivesClear(k, true)).toBe(false);
			expect(survivesClear(k, false)).toBe(false);
		}
		for (const k of ["loot:settings", "loot:current session", "loot:log"]) {
			expect(survivesClear(k, true)).toBe(true);
			expect(survivesClear(k, false)).toBe(true);
		}
	});

	it("an owed crafting-log write is discarded and not retried after a clear", async () => {
		craftingLogStore.set([sess("a")]);
		deleteCraftingSession("zzz");
		await vi.waitFor(() => expect(pendingSaveKeys()).toContain("crafting-log"));
		discardPendingSaves((k) => !survivesClear(k, true));
		clearCraftingLog();
		expect(pendingSaveKeys()).not.toContain("crafting-log");
		void get(craftingLogStore);
	});
});

describe("a failure after Clear All Data dropped the owed save", () => {
	const drop = () => discardPendingSaves((key) => !survivesClear(key, false));

	it("treasure progress: shows its message again", async () => {
		setHoursSpent("p1", "t1", 2);
		await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
		drop();
		setHoursSpent("p1", "t1", 3);
		await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
	});

	it("also when a debounced save of the same key took the entry over (weekly tasks)", async () => {
		const save = createOwedWrite("weekly-tasks", () => Promise.reject(new Error("disk full")));
		await save();
		registerPendingSave("weekly-tasks", () => undefined, undefined, () => undefined);
		drop();
		await save();
		expect(showToast).toHaveBeenCalledTimes(2);
	});

	it("a loot debounce that is dropped starts over too", async () => {
		vi.useFakeTimers();
		const saver = createDebounced("loot:log", () => Promise.reject(new Error("disk full")));
		for (let i = 0; i < 2; i++) {
			saver.schedule();
			await vi.advanceTimersByTimeAsync(600);
			discardPendingSaves();
		}
		expect(showToast).toHaveBeenCalledTimes(2);
	});
});
