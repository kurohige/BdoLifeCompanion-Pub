import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** What happened, in order. */
let log: string[] = [];
let ask: (e: { payload: number }) => Promise<void>;
vi.mock("@tauri-apps/api/event", () => ({
	listen: async (event: string, h: (e: { payload: number }) => Promise<void>) => {
		log.push(`listen ${event}`);
		ask = h;
		return () => log.push("unlisten");
	},
}));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (cmd: string, args?: { id: number }) => void log.push(args ? `${cmd} ${args.id}` : cmd),
}));
// Only the flush that closes nothing: touching any other export of app-exit fails the test.
let children: () => Promise<{ failed: string[]; silent: string[] }>;
vi.mock("./app-exit", () => ({ flushChildWindowsForBackup: () => children() }));
vi.mock("$lib/stores/notes", () => {
	const store = { subscribe: () => () => undefined };
	return { hasUnsavedNoteEdits: () => false, notesStore: store, notesLastSavedStore: store };
});

import { debouncedPendingSave, discardPendingSaves, registerPendingSave } from "./pending-saves";
import { listenForSessionEnd, SESSION_SAVE_LIMIT_MS } from "./session-end";

const never = () => new Promise<never>(() => undefined);
const nothing = async () => undefined;
const answers = () => log.filter((l) => l.startsWith("session_end_saved"));

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	log = [];
	children = async () => {
		log.push("children");
		return { failed: [], silent: [] };
	};
});
afterEach(() => {
	discardPendingSaves();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("Windows ends the session", () => {
	it("tells Rust to ask only once it can answer", async () => {
		await listenForSessionEnd(nothing);
		expect(log).toEqual(["listen session-ending", "session_end_listening"]);
	});

	it("writes a change still inside its debounce, then answers with the request's id", async () => {
		await listenForSessionEnd(nothing);
		debouncedPendingSave("inventory", async () => void log.push("inventory written"), 500, () => undefined)();
		await ask({ payload: 7 });
		expect(log).toContain("children");
		expect(log.slice(-2)).toEqual(["inventory written", "session_end_saved 7"]);
	});

	it("saves what reading the window positions put in the settings", async () => {
		await listenForSessionEnd(async () => registerPendingSave("settings", () => void log.push("settings written")));
		await ask({ payload: 1 });
		expect(log.slice(-2)).toEqual(["settings written", "session_end_saved 1"]);
	});

	it.each([
		["fail", () => Promise.reject(new Error("no window"))],
		["hang", never],
	])("saves the data when the window positions %s", async (_, capture) => {
		await listenForSessionEnd(capture);
		registerPendingSave("inventory", () => void log.push("inventory written"));
		const done = ask({ payload: 1 });
		await vi.advanceTimersByTimeAsync(SESSION_SAVE_LIMIT_MS);
		await done;
		expect(log).toContain("inventory written");
		expect(answers()).toEqual(["session_end_saved 1"]);
	});

	it("does not keep this window's data waiting for a window that does not answer", async () => {
		children = never;
		await listenForSessionEnd(nothing);
		registerPendingSave("inventory", () => void log.push("inventory written"));
		const done = ask({ payload: 1 });
		await vi.advanceTimersByTimeAsync(0);
		expect(log).toContain("inventory written");
		expect(answers()).toEqual([]);
		await vi.advanceTimersByTimeAsync(SESSION_SAVE_LIMIT_MS);
		await done;
		expect(answers()).toEqual(["session_end_saved 1"]);
	});

	it("answers at the limit when a write never returns", async () => {
		await listenForSessionEnd(nothing);
		let release: () => void = () => undefined;
		registerPendingSave("inventory", () => new Promise<void>((r) => (release = r)));
		const done = ask({ payload: 1 });
		await vi.advanceTimersByTimeAsync(0);
		expect(answers()).toEqual([]);
		await vi.advanceTimersByTimeAsync(SESSION_SAVE_LIMIT_MS);
		await done;
		expect(answers()).toEqual(["session_end_saved 1"]);
		release(); // the registry is shared by the tests of this file
	});

	it("saves again when a cancelled shutdown is followed by another", async () => {
		await listenForSessionEnd(nothing);
		await ask({ payload: 1 });
		registerPendingSave("inventory", () => void log.push("inventory written"));
		await ask({ payload: 2 });
		expect(log.slice(-2)).toEqual(["inventory written", "session_end_saved 2"]);
	});

	it("gives up before Rust does, and Rust within 2 seconds", () => {
		const rust = readFileSync(fileURLToPath(new URL("../../../src-tauri/src/session_end.rs", import.meta.url)), "utf8");
		const limit = Number(/SAVE_LIMIT: Duration = Duration::from_millis\((\d+)\)/.exec(rust)?.[1]);
		expect(limit).toBeLessThanOrEqual(2000);
		expect(SESSION_SAVE_LIMIT_MS).toBeLessThan(limit);
	});
});
