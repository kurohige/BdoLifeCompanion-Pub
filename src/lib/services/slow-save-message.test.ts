/**
 * Saves run off the UI thread, so a disk that does not answer shows nowhere by
 * itself. The user gets one message per file while it hangs, whatever kind of
 * save it is and however many saves and windows wait for it.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

let label = "main";
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label }) }));
const emit = vi.fn(async (_event: string, _payload: unknown) => undefined);
const handlers = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
	emit: (event: string, payload: unknown) => emit(event, payload),
	listen: vi.fn(async (event: string, h: (e: { payload: unknown }) => void) => {
		handlers.set(event, h);
		return () => undefined;
	}),
}));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { createOwedWrite } from "./owed-write";
import { debouncedPendingSave, discardPendingSaves, flushPendingSaves, SAVE_WAIT_MS } from "./pending-saves";
import { listenForSaveFailures, SAVE_SLOW_EVENT, tellWhenSlow } from "./save-failure";

const messages = () => showToast.mock.calls.map((c) => c[0] as string);
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Writes that have not returned. */
let hanging: (() => void)[];
let diskHangs: boolean;
const write = async () => {
	if (diskHangs) await new Promise<void>((r) => hanging.push(r));
};
async function diskAnswers() {
	diskHangs = false;
	hanging.splice(0).forEach((end) => end());
	await run(0);
}

beforeEach(() => {
	vi.useFakeTimers();
	label = "main";
	hanging = [];
	diskHangs = true;
	showToast.mockReset();
	emit.mockClear();
});
afterEach(async () => {
	discardPendingSaves();
	await diskAnswers();
	// A save that works ends the run, so the next test starts clean.
	for (const key of ["inventory", "planner", "settings", "notes", "crafting-log"]) await tellWhenSlow(key, async () => undefined);
	vi.useRealTimers();
});

describe("a save that does not return", () => {
	it("is told after 10 s, once, for a debounced and for an immediate save", async () => {
		debouncedPendingSave("inventory", write, 500, () => undefined)();
		const saveLog = createOwedWrite("crafting-log", write);
		void saveLog();
		await run(500 + SAVE_WAIT_MS - 501);
		expect(messages()).toEqual([]);
		await run(1);
		expect(messages()).toEqual([expect.stringContaining("Saving Crafting log is taking too long")]);
		await run(500);
		expect(messages()).toHaveLength(2);
		expect(messages()[1]).toContain("Saving Inventory is taking too long");

		// Later saves and flushes wait for the same file: nothing new to tell.
		void saveLog();
		void flushPendingSaves();
		await run(5 * SAVE_WAIT_MS);
		expect(messages()).toHaveLength(2);
	});

	it("is told again only after a save that came back in time", async () => {
		const save = createOwedWrite("planner", write);
		void save();
		await run(SAVE_WAIT_MS);
		await diskAnswers();
		diskHangs = true;
		void save();
		await run(SAVE_WAIT_MS);
		expect(messages()).toHaveLength(1); // still the same slow disk

		await diskAnswers();
		await save();
		diskHangs = true;
		void save();
		await run(SAVE_WAIT_MS);
		expect(messages()).toHaveLength(2);
	});

	it("is told once when the store and the flush both time it (settings, notes)", async () => {
		void tellWhenSlow("settings", () => tellWhenSlow("settings", write));
		await run(3 * SAVE_WAIT_MS);
		expect(messages()).toHaveLength(1);
	});

	it("a quick save says nothing and leaves no timer behind", async () => {
		diskHangs = false;
		await createOwedWrite("planner", write)();
		await run(2 * SAVE_WAIT_MS);
		expect(messages()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("the same file in several windows", () => {
	it("a child window tells the main one, and shows nothing itself", async () => {
		label = "scratchpad";
		void tellWhenSlow("notes", write);
		await run(SAVE_WAIT_MS);
		expect(showToast).not.toHaveBeenCalled();
		expect(emit.mock.calls).toEqual([[SAVE_SLOW_EVENT, { key: "notes", slow: true }]]);
		await diskAnswers();
		await tellWhenSlow("notes", write);
		expect(emit.mock.calls.at(-1)).toEqual([SAVE_SLOW_EVENT, { key: "notes", slow: false }]);
	});

	it("the main window shows it once, also when its own save waits too", async () => {
		await listenForSaveFailures();
		const hear = (slow: boolean) => handlers.get(SAVE_SLOW_EVENT)!({ payload: { key: "notes", slow } });
		void tellWhenSlow("notes", write);
		await run(SAVE_WAIT_MS);
		hear(true);
		hear(true);
		expect(messages()).toEqual([expect.stringContaining("Saving Notes is taking too long")]);
		hear(false);
		hear(true);
		expect(messages()).toHaveLength(2);
	});
});
