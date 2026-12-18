import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Handler = (e: { payload: unknown }) => void;
const handlers = new Map<string, Set<Handler>>();
let existing: string[] = [];
/** What a fake child does when the main window asks: receives the request, may emit answers. */
let onAsk: (payload: { requestId: string }) => void = () => undefined;
const emitted: { event: string; payload: unknown }[] = [];

function fire(event: string, payload: unknown) {
	for (const h of handlers.get(event) ?? []) h({ payload });
}

vi.mock("@tauri-apps/api/event", () => ({
	listen: async (event: string, h: Handler) => {
		if (!handlers.has(event)) handlers.set(event, new Set());
		handlers.get(event)!.add(h);
		return () => handlers.get(event)!.delete(h);
	},
	emit: async (event: string, payload: unknown) => {
		emitted.push({ event, payload });
		if (event === "backup-flush") queueMicrotask(() => onAsk(payload as { requestId: string }));
	},
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
	WebviewWindow: { getByLabel: async (l: string) => (existing.includes(l) ? {} : null) },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ destroy: vi.fn() }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "scratchpad" }) }));
vi.mock("@tauri-apps/plugin-process", () => ({ exit: vi.fn() }));
vi.mock("./note-window", () => ({ releaseNoteEditorForExit: vi.fn(), saveNoteEditorBoundsNow: vi.fn() }));
vi.mock("./scratchpad-window", () => ({ releaseScratchpadWindowForExit: vi.fn() }));
vi.mock("$lib/stores/settings", () => ({ flushSettings: vi.fn() }));
vi.mock("$lib/stores/notes", () => {
	const store = { subscribe: () => () => undefined };
	return { flushNotes: vi.fn(), hasUnsavedNoteEdits: () => false, notesStore: store, notesLastSavedStore: store };
});

import { flushChildWindowsForBackup, listenForBackupFlush } from "./app-exit";
import { registerPendingSave, discardPendingSaves, ORDER_DRAFTS } from "./pending-saves";
import * as exitMod from "./app-exit";

beforeEach(() => {
	handlers.clear();
	existing = [];
	emitted.length = 0;
	onAsk = () => undefined;
	discardPendingSaves();
});
afterEach(() => discardPendingSaves());

describe("flushChildWindowsForBackup", () => {
	it("does not wait when no child window exists", async () => {
		const t0 = Date.now();
		const r = await flushChildWindowsForBackup(5000);
		expect(r).toEqual({ failed: [], silent: [] });
		expect(Date.now() - t0).toBeLessThan(500);
		expect(emitted).toHaveLength(0);
	});

	it("collects the keys a child failed to save", async () => {
		existing = ["scratchpad"];
		onAsk = ({ requestId }) => fire("backup-flushed", { requestId, label: "scratchpad", failed: ["notes"] });
		const r = await flushChildWindowsForBackup(1000);
		expect(r.failed).toEqual(["notes"]);
		expect(r.silent).toEqual([]);
	});

	it("reports a child that never answers as silent", async () => {
		existing = ["scratchpad", "note-editor"];
		onAsk = ({ requestId }) => fire("backup-flushed", { requestId, label: "scratchpad", failed: [] });
		const r = await flushChildWindowsForBackup(60);
		expect(r.silent).toEqual(["note-editor"]);
	});

	it("ignores an answer that belongs to an earlier request", async () => {
		existing = ["scratchpad"];
		onAsk = ({ requestId }) => {
			fire("backup-flushed", { requestId: "old-request", label: "scratchpad", failed: [] });
			void requestId;
		};
		const r = await flushChildWindowsForBackup(60);
		expect(r.silent).toEqual(["scratchpad"]);
	});

	it("never asks for the exit flush (nothing closes or releases)", async () => {
		existing = ["scratchpad"];
		onAsk = ({ requestId }) => fire("backup-flushed", { requestId, label: "scratchpad", failed: [] });
		await flushChildWindowsForBackup(500);
		expect(emitted.map((e) => e.event)).toEqual(["backup-flush"]);
	});
});

describe("child side", () => {
	it("answers with the request id and the failed keys, drafts written first", async () => {
		const order: string[] = [];
		registerPendingSave("note-editor:drafts", () => void order.push("draft"), ORDER_DRAFTS);
		registerPendingSave("notes", () => {
			order.push("notes");
			throw new Error("disk");
		});
		const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await listenForBackupFlush();
		fire("backup-flush", { requestId: "r1" });
		await vi.waitFor(() => expect(emitted.some((e) => e.event === "backup-flushed")).toBe(true));
		spy.mockRestore();
		expect(order).toEqual(["draft", "notes"]);
		expect(emitted.find((e) => e.event === "backup-flushed")!.payload).toEqual({
			requestId: "r1",
			label: "scratchpad",
			failed: ["notes"],
		});
		expect(exitMod.BACKUP_CHILD_TIMEOUT_MS).toBeGreaterThan(1500);
	});
});

// A window held open by a failed save (window-close.ts) must never hold the app.
describe("quitting the app while a child window cannot save", () => {
	it("goes on without a child that never answers, and ends the process", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { exit } = await import("@tauri-apps/plugin-process");
		existing = ["scratchpad", "note-editor"];
		const steps: string[] = [];
		exitMod.setShutdownTask(async () => {
			await exitMod.flushChildWindows();
			steps.push("children given up");
			await new Promise(() => undefined); // and a write of the main window hangs too
		});
		const quit = exitMod.shutdownApp();
		await vi.dynamicImportSettled();
		await vi.advanceTimersByTimeAsync(1600);
		expect(steps).toEqual(["children given up"]);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5000);
		await quit;
		expect(exit).toHaveBeenCalledWith(0);
		exitMod.setShutdownTask(null);
		warn.mockRestore();
		vi.useRealTimers();
	});
});
