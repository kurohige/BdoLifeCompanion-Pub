/**
 * The Routes map | ledger split is a persisted setting (`barter_ledger_px`). A settings file
 * written before the field loads as the default, a broken value is clamped on load, and a
 * change goes out as a partial save: debounced, and flushed by the exit path.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn() }));
vi.mock("$lib/stores/toast", () => ({ showToast: vi.fn() }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { settingsStore, initSettings, setBarterLedgerPx } from "./settings";
import { DEFAULT_SETTINGS } from "$lib/services/persistence";
import { discardPendingSaves, flushPendingSaves, pendingSaveKeys } from "$lib/services/pending-saves";
import {
	normalizeLedgerPx,
	BARTER_LEDGER_MIN_PX,
	BARTER_LEDGER_MAX_STORED_PX,
} from "$lib/services/barter-ledger-split";

/** What load_settings_synced returns: the file as Rust read it. */
let onDisk: Record<string, unknown>;
let saved: Record<string, unknown>[];

async function loadWith(fields: Record<string, unknown>) {
	onDisk = fields;
	await initSettings();
}

beforeEach(() => {
	vi.useFakeTimers();
	discardPendingSaves();
	saved = [];
	invoke.mockReset().mockImplementation(async (cmd: string, args: { patch: Record<string, unknown> }) => {
		if (cmd === "load_settings_synced") return { settings: onDisk, revision: 0 };
		if (cmd === "update_settings") {
			saved.push(args.patch);
			// Rust merges the patch into the file it holds.
			onDisk = { ...onDisk, ...args.patch };
			return saved.length;
		}
		return undefined;
	});
});
afterEach(() => {
	discardPendingSaves();
	vi.useRealTimers();
});

describe("normalizeLedgerPx", () => {
	it("keeps a sane height, rounds it, clamps it, and makes anything else the default", () => {
		expect(normalizeLedgerPx(260)).toBe(260);
		expect(normalizeLedgerPx(260.6)).toBe(261);
		expect(normalizeLedgerPx(5)).toBe(BARTER_LEDGER_MIN_PX);
		expect(normalizeLedgerPx(-40)).toBe(BARTER_LEDGER_MIN_PX);
		expect(normalizeLedgerPx(99999)).toBe(BARTER_LEDGER_MAX_STORED_PX);
		expect(normalizeLedgerPx(null)).toBeNull();
		expect(normalizeLedgerPx(undefined)).toBeNull();
		expect(normalizeLedgerPx("300")).toBeNull();
		expect(normalizeLedgerPx(Number.NaN)).toBeNull();
		expect(normalizeLedgerPx(Number.POSITIVE_INFINITY)).toBeNull();
	});
});

describe("barter_ledger_px on load", () => {
	it("is the default (null) for a settings file written before the field existed", async () => {
		// Rust skips a None field, so an old file and a fresh one both come back without the key.
		const old: Record<string, unknown> = { ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true };
		delete old.barter_ledger_px;
		await loadWith(old);
		expect(get(settingsStore).barter_ledger_px).toBeNull();
		await vi.advanceTimersByTimeAsync(600);
		expect(saved).toEqual([]); // loading writes nothing back
	});

	it("keeps a saved height and clamps a broken one", async () => {
		await loadWith({ ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true, barter_ledger_px: 320 });
		expect(get(settingsStore).barter_ledger_px).toBe(320);
		await loadWith({ ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true, barter_ledger_px: 50000 });
		expect(get(settingsStore).barter_ledger_px).toBe(BARTER_LEDGER_MAX_STORED_PX);
		await loadWith({ ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true, barter_ledger_px: 10 });
		expect(get(settingsStore).barter_ledger_px).toBe(BARTER_LEDGER_MIN_PX);
	});
});

describe("setBarterLedgerPx", () => {
	beforeEach(async () => {
		await loadWith({ ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true });
	});

	it("saves only its own key, once, after the debounce, and the next load gets it back", async () => {
		setBarterLedgerPx(240);
		setBarterLedgerPx(250);
		expect(get(settingsStore).barter_ledger_px).toBe(250);
		await vi.advanceTimersByTimeAsync(400);
		expect(saved).toEqual([]);
		await vi.advanceTimersByTimeAsync(200);
		expect(saved).toEqual([{ barter_ledger_px: 250 }]);

		await initSettings();
		expect(get(settingsStore).barter_ledger_px).toBe(250);
	});

	it("is flushed by the exit path inside the debounce", async () => {
		setBarterLedgerPx(300);
		expect(pendingSaveKeys()).toContain("settings");
		await flushPendingSaves();
		expect(saved).toEqual([{ barter_ledger_px: 300 }]);
	});

	it("clamps what it saves, and null (the reset) saves the default", async () => {
		setBarterLedgerPx(12.4);
		await vi.advanceTimersByTimeAsync(600);
		setBarterLedgerPx(null);
		await vi.advanceTimersByTimeAsync(600);
		expect(saved).toEqual([{ barter_ledger_px: BARTER_LEDGER_MIN_PX }, { barter_ledger_px: null }]);
		expect(get(settingsStore).barter_ledger_px).toBeNull();
	});
});
