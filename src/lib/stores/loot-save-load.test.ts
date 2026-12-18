/**
 * Loot rows through one save and one load (services/loot-init.ts): whatever the
 * stores can write must come back the same. Rust keeps these files as opaque
 * JSON, so the parsers in loot-init are the only place a row or a field can be
 * dropped, and the next write then erases it from the file.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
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
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { initLoot } from "$lib/services/loot-init";
import type { CaptureLog, CaptureSession, CapturedRow } from "$lib/models/loot";
import { lootLogsStore } from "./loot-logs";
import {
	addManualRow,
	applyOcrEvent,
	captureSessionStore,
	finalizeCaptureSession,
	linkRowToItem,
	pauseCaptureSession,
	renameRow,
	setRowCount,
	setRowNote,
	startCaptureSession,
	unlinkRow,
	unlockRow,
} from "./loot-session";

/** The two files, as the JSON text that Rust keeps. */
let disk: { current: string; logs: string };

/** Start the app on what is on the disk. */
async function launch() {
	captureSessionStore.set(null);
	lootLogsStore.set([]);
	return initLoot();
}

beforeEach(() => {
	disk = { current: "null", logs: "[]" };
	invoke.mockReset();
	invoke.mockImplementation(async (cmd: string, args?: { session?: unknown; logs?: unknown }) => {
		if (cmd === "load_loot_current") return JSON.parse(disk.current);
		if (cmd === "load_loot_log") return JSON.parse(disk.logs);
		if (cmd === "load_loot_settings") return {};
		if (cmd === "save_loot_current") disk.current = JSON.stringify(args!.session);
		if (cmd === "save_loot_log") disk.logs = JSON.stringify(args!.logs);
		return undefined;
	});
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-16T10:00:00"));
});
afterEach(() => {
	vi.useRealTimers();
});

/** One OCR read that makes a row: an unmatched name has to repeat before it counts. */
function read(rawName: string, qty: number) {
	for (let i = 0; i < 2; i++) {
		vi.advanceTimersByTime(30_000);
		applyOcrEvent({ ts: Date.now(), rawName, qty, confidence: 1 });
	}
}

const keyOf = (name: string) => get(captureSessionStore)!.rows.find((r) => r.displayName === name)!.key;

/** A session that holds every kind of row the Track screen can make. */
function buildSession() {
	startCaptureSession({ x: 0, y: 0, w: 1, h: 1, monitorId: "m" }, "evening");
	read("Blosh Leaf Zzq", 2);
	read("Wrongly Read Xq", 3);
	read("Strange Text Vv", 4);
	addManualRow("iron_ore", "gathering", "Iron Ore");
	addManualRow("iron_ore", "gathering", "Iron Ore");
	addManualRow("sharp_black_crystal_shard", "grinding", "Sharp Black Crystal Shard");
	addManualRow("rough_stone", "gathering", "Rough Stone");
	addManualRow("wolf_blood", "hunting", "Wolf Blood");
	addManualRow("ash_timber", "gathering", "Ash Timber");
	renameRow(keyOf("Blosh Leaf Zzq"), "Blush Leaf");
	linkRowToItem(keyOf("Wrongly Read Xq"), "copper_ore", "gathering", "Copper Ore");
	setRowNote(keyOf("Strange Text Vv"), "check this one");
	setRowCount(keyOf("Sharp Black Crystal Shard"), 12);
	setRowNote(keyOf("Sharp Black Crystal Shard"), "from the chest");
	renameRow(keyOf("Rough Stone"), "Rough Stone (bag)");
	unlockRow(keyOf("Wolf Blood"));
	setRowNote(keyOf("Ash Timber"), "by hand");
	unlinkRow(keyOf("Ash Timber"));
	pauseCaptureSession();
}

describe("loot rows survive a restart", () => {
	it("the paused session comes back with every row", async () => {
		const app = await launch();
		buildSession();
		const before = get(captureSessionStore)!;
		expect(before.rows).toHaveLength(8);
		await app.cleanup();

		const again = await launch();
		expect(get(captureSessionStore)).toEqual({ ...before, scanLog: [] });
		await again.cleanup();
	});

	it("a saved log comes back with every row, and the next log change keeps them in the file", async () => {
		const app = await launch();
		buildSession();
		const log = finalizeCaptureSession()!;
		await app.cleanup();

		const again = await launch();
		expect(get(lootLogsStore)).toEqual([log]);
		// What erased the rows for good: any later write of the log list.
		startCaptureSession(null);
		addManualRow("iron_ore", "gathering", "Iron Ore");
		const second = finalizeCaptureSession()!;
		await again.cleanup();
		expect(JSON.parse(disk.logs)).toEqual([second, log]);
	});

	it("no field of a row, a session or a log is forgotten", async () => {
		// `Required` makes svelte-check fail here when the model gains a field, and
		// the round trip fails until loot-init copies it.
		const row: Required<CapturedRow> = {
			key: "iron_ore",
			rawName: "lron Ore",
			normalizedRawName: "lron ore",
			matchedItemId: "iron_ore",
			matchedSource: "gathering",
			displayName: "Iron Ore",
			count: 7,
			firstSeenAt: 1,
			lastSeenAt: 2,
			edited: true,
			note: "a note",
		};
		const session: Required<CaptureSession> = {
			id: "s",
			startedAt: 1,
			endedAt: 2,
			running: false,
			elapsedSeconds: 3,
			region: { x: 0, y: 0.1, w: 0.2, h: 0.3, monitorId: "m" },
			rows: [row],
			scanLog: [],
			label: "name",
		};
		const log: Required<CaptureLog> = {
			id: "l",
			label: "name",
			startedAt: 1,
			endedAt: 2,
			rows: [row],
			mergedAt: 5,
		};
		disk = { current: JSON.stringify(session), logs: JSON.stringify([log]) };
		const app = await launch();
		expect(get(captureSessionStore)).toEqual(session);
		expect(get(lootLogsStore)).toEqual([log]);
		await app.cleanup();
	});
});

describe("loot rows already on the disk", () => {
	const base = { count: 1, firstSeenAt: 1, lastSeenAt: 2, edited: true };
	const onDisk = (rows: unknown[]) => {
		disk.logs = JSON.stringify([{ id: "l", label: "x", startedAt: 1, endedAt: 2, rows, mergedAt: null }]);
	};

	it("hand-added rows written by an earlier version come back", async () => {
		onDisk([{ ...base, key: "iron_ore", rawName: "", normalizedRawName: "", matchedItemId: "iron_ore", matchedSource: "gathering", displayName: "Iron Ore", note: "n" }]);
		const app = await launch();
		expect(get(lootLogsStore)[0].rows).toMatchObject([{ displayName: "Iron Ore", count: 1, note: "n" }]);
		await app.cleanup();
	});

	it("rows that an earlier version unlinked into a blank name come back, each with its own key", async () => {
		const blank = { ...base, key: "raw:", rawName: "", normalizedRawName: "", displayName: "" };
		onDisk([blank, { ...blank, count: 5 }]);
		const app = await launch();
		const rows = get(lootLogsStore)[0].rows;
		expect(rows.map((r) => r.count)).toEqual([1, 5]);
		expect(new Set(rows.map((r) => r.key)).size).toBe(2);
		await app.cleanup();
	});

	it("broken rows are still rejected", async () => {
		const ok = { ...base, key: "raw:a", rawName: "a", displayName: "a" };
		onDisk([
			null,
			"text",
			{ ...ok, key: "" },
			{ ...ok, key: undefined },
			{ ...ok, rawName: 4 },
			{ ...ok, count: "3" },
			{ ...ok, count: null },
			{ ...ok, firstSeenAt: undefined },
			ok,
		]);
		const app = await launch();
		expect(get(lootLogsStore)[0].rows).toHaveLength(1);
		await app.cleanup();
	});
});

describe("unlinking a row", () => {
	it("keeps the name of a hand-added row, and the note", async () => {
		startCaptureSession(null);
		addManualRow("iron_ore", "gathering", "Iron Ore");
		setRowNote("iron_ore", "by hand");
		unlinkRow("iron_ore");
		expect(get(captureSessionStore)!.rows).toMatchObject([
			{ key: "raw:iron_ore", displayName: "Iron Ore", count: 1, note: "by hand" },
		]);
		expect(get(captureSessionStore)!.rows[0].matchedItemId).toBeUndefined();
	});

	it("joins the raw row that already has its key, so no two rows share one", async () => {
		startCaptureSession(null);
		for (const note of ["one", "two"]) {
			addManualRow("iron_ore", "gathering", "Iron Ore");
			setRowCount("iron_ore", 3);
			setRowNote("iron_ore", note);
			unlinkRow("iron_ore");
		}
		expect(get(captureSessionStore)!.rows).toMatchObject([
			{ key: "raw:iron_ore", count: 6, note: "one · two" },
		]);
	});

	it("linking a row onto an existing one keeps both notes", async () => {
		startCaptureSession(null);
		addManualRow("iron_ore", "gathering", "Iron Ore");
		setRowNote("iron_ore", "kept");
		addManualRow("copper_ore", "gathering", "Copper Ore");
		linkRowToItem("copper_ore", "iron_ore", "gathering", "Iron Ore");
		expect(get(captureSessionStore)!.rows).toMatchObject([{ key: "iron_ore", count: 2, note: "kept" }]);
	});
});
