/**
 * A failed save of notes or settings used to reach only the console. Now it
 * gives one toast per run of failures (through services/save-failure.ts, with
 * the pending-save key), keeps the edit waiting, and a good save rearms it.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn() }));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { notesStore, loadNotesData, addNote } from "./notes";
import { settingsStore, initSettings, setThemePreference, updateSetting, flushSettings } from "./settings";
import { createThemeListener } from "$lib/services/theme";
import { DEFAULT_SETTINGS } from "$lib/services/persistence";
import { discardPendingSaves, flushPendingSaves, pendingSaveKeys, SAVE_WAIT_MS } from "$lib/services/pending-saves";
import { holdSaveFailures, releaseSaveFailures } from "$lib/services/save-failure";
import type { Note } from "$lib/models/notes";

const CATS = [{ key: "c", name: "c", color: "amber", order: 0, created: 1 }];
const note = (id: string) =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "" }) as Note;
const messages = () => showToast.mock.calls.map((c) => c[0] as string);

let diskWorks: boolean;
/** The disk does not answer until `answer` is called. */
let diskHangs: boolean;
let answer: (() => void)[];
let saved: unknown[];
let revision: number;

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	discardPendingSaves();
	showToast.mockReset();
	diskWorks = false;
	diskHangs = false;
	answer = [];
	saved = [];
	revision = 1;
	invoke.mockReset().mockImplementation(async (cmd: string, args: any) => {
		if (cmd === "load_notes") return { data: { schema_version: 2, categories: CATS, notes: [] }, revision };
		if (cmd === "take_recovered_files") return [];
		if (cmd === "load_settings_synced") {
			return { settings: { ...DEFAULT_SETTINGS, locale: "en", scratchpad_default_migrated: true }, revision: 0 };
		}
		if (cmd === "save_notes" || cmd === "update_settings") {
			if (diskHangs) await new Promise<void>((r) => answer.push(r));
			if (!diskWorks) throw "disk full";
			saved.push(args);
			return cmd === "save_notes" ? { saved: true, revision: ++revision } : 1;
		}
		return undefined;
	});
	await initSettings();
	await loadNotesData();
	showToast.mockReset();
});
afterEach(() => {
	discardPendingSaves();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("a failed notes save", () => {
	it("says so once, keeps the note and keeps it owed, and says so again after a good save", async () => {
		addNote(note("a"));
		await vi.advanceTimersByTimeAsync(400);
		expect(messages()).toHaveLength(1);
		expect(messages()[0]).toContain("Could not save Notes.");
		expect(get(notesStore).map((n) => n.id)).toEqual(["a"]);
		expect(pendingSaveKeys()).toContain("notes");

		addNote(note("b"));
		await vi.advanceTimersByTimeAsync(400);
		expect(messages()).toHaveLength(1); // still the same run of failures

		diskWorks = true;
		addNote(note("c"));
		await vi.advanceTimersByTimeAsync(400);
		expect((saved.at(-1) as any).data.notes.map((n: Note) => n.id)).toEqual(["c", "b", "a"]);
		expect(pendingSaveKeys()).not.toContain("notes");

		diskWorks = false;
		addNote(note("d"));
		await vi.advanceTimersByTimeAsync(400);
		expect(messages()).toHaveLength(2);
	});

	it("is held back by a clear that deletes the notes, and shown when they stay", async () => {
		holdSaveFailures();
		addNote(note("a"));
		await vi.advanceTimersByTimeAsync(400);
		expect(messages()).toEqual([]);
		releaseSaveFailures((key) => key === "notes", []);
		expect(messages()).toEqual([]);

		// (the real clear also forgets the unsaved note and rearms the message)
		diskWorks = true;
		await vi.advanceTimersByTimeAsync(400);
		addNote(note("x"));
		await vi.advanceTimersByTimeAsync(400);
		diskWorks = false;
		holdSaveFailures();
		addNote(note("b"));
		await vi.advanceTimersByTimeAsync(400);
		releaseSaveFailures(() => false, []);
		expect(messages()).toHaveLength(1);
	});
});

describe("theme preference persistence", () => {
	it("loads old and malformed settings as Parchment without writing back on a dark OS", async () => {
		vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
		try {
			for (const fields of [{}, { theme: "unknown" }, { theme: null }, { theme: 42 }]) {
				invoke.mockImplementation(async (cmd: string) => {
					if (cmd === "load_settings_synced") return {
						settings: { ...fields, locale: "en", scratchpad_default_migrated: true, font_bold: true },
						revision: 0,
					};
				});
				await initSettings();
				expect(get(settingsStore)).toMatchObject({ theme: "parchment", font_bold: true });
				await flushSettings();
			}
			expect(invoke.mock.calls.filter(([cmd]) => cmd === "update_settings")).toEqual([]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("retries a failed System selection, ignores OS changes for saving and resets to Parchment", async () => {
		setThemePreference("system");
		await flushSettings();
		expect(messages()[0]).toContain("Could not save Settings.");
		expect(pendingSaveKeys()).toContain("settings");
		expect(get(settingsStore).theme).toBe("system");
		diskWorks = true;
		await flushSettings();
		expect(saved).toEqual([{ patch: { theme: "system" } }]);
		const apply = vi.fn();
		const events = new EventTarget();
		const query = Object.assign(events, { matches: false });
		const listener = createThemeListener(apply, () => query);
		listener.setPreference(get(settingsStore).theme);
		query.matches = true;
		query.dispatchEvent(new Event("change"));
		listener.dispose();
		expect(apply).toHaveBeenLastCalledWith("dark");
		await flushSettings();
		expect(saved).toHaveLength(1);
		expect(get(settingsStore).theme).toBe("system");
		setThemePreference(DEFAULT_SETTINGS.theme);
		await flushSettings();
		expect(saved.at(-1)).toEqual({ patch: { theme: "parchment" } });
	});
});

describe("a failed settings save", () => {
	it("says so once, keeps the value on screen and owed, and says so again after a good save", async () => {
		updateSetting("favorites", ["r1"]);
		await vi.advanceTimersByTimeAsync(600);
		expect(messages()).toHaveLength(1);
		expect(messages()[0]).toContain("Could not save Settings.");
		expect(get(settingsStore).favorites).toEqual(["r1"]);
		expect(pendingSaveKeys()).toContain("settings");

		updateSetting("favorites", ["r2"]);
		await vi.advanceTimersByTimeAsync(600);
		expect(messages()).toHaveLength(1);

		diskWorks = true;
		updateSetting("favorites", ["r3"]);
		await vi.advanceTimersByTimeAsync(600);
		expect((saved.at(-1) as any).patch.favorites).toEqual(["r3"]);

		diskWorks = false;
		updateSetting("favorites", ["r4"]);
		await vi.advanceTimersByTimeAsync(600);
		expect(messages()).toHaveLength(2);
	});
});

describe("a settings save that does not return", () => {
	/** The disk answers again, for the waiting save and every later one. */
	async function answerAll() {
		diskHangs = false;
		answer.splice(0).forEach((a) => a());
		await vi.advanceTimersByTimeAsync(0);
	}
	beforeEach(() => {
		diskHangs = true;
		diskWorks = true;
	});

	it("says so once, and not before it had time enough", async () => {
		updateSetting("favorites", ["r1"]);
		await vi.advanceTimersByTimeAsync(500 + SAVE_WAIT_MS - 10);
		expect(messages()).toEqual([]);
		await vi.advanceTimersByTimeAsync(20);
		expect(messages()).toHaveLength(1);
		expect(messages()[0]).toContain("Saving Settings is taking too long");
		updateSetting("favorites", ["r2"]);
		await vi.advanceTimersByTimeAsync(10 * SAVE_WAIT_MS);
		expect(messages()).toHaveLength(1);
		await answerAll();
	});

	it("keeps the changes made meanwhile and writes them when the disk answers", async () => {
		updateSetting("favorites", ["r1"]);
		await vi.advanceTimersByTimeAsync(600);
		updateSetting("favorites", ["r2"]);
		updateSetting("font_size", "large");
		await vi.advanceTimersByTimeAsync(2 * SAVE_WAIT_MS);
		expect(answer).toHaveLength(1); // one save at a time
		expect(pendingSaveKeys()).toContain("settings");
		await answerAll();
		await vi.advanceTimersByTimeAsync(600);
		expect(saved.map((s: any) => s.patch)).toEqual([{ favorites: ["r1"] }, { favorites: ["r2"], font_size: "large" }]);
		expect(pendingSaveKeys()).not.toContain("settings");
	});

	it("says when it fails after all, and says so again about a later one", async () => {
		updateSetting("favorites", ["r1"]);
		await vi.advanceTimersByTimeAsync(600 + SAVE_WAIT_MS);
		diskWorks = false;
		await answerAll();
		expect(messages()).toHaveLength(2);
		expect(messages()[1]).toContain("Could not save Settings.");

		diskWorks = true;
		updateSetting("favorites", ["r2"]);
		await vi.advanceTimersByTimeAsync(600);
		diskHangs = true;
		updateSetting("favorites", ["r3"]);
		await vi.advanceTimersByTimeAsync(600 + SAVE_WAIT_MS);
		expect(messages()).toHaveLength(3);
		await answerAll();
	});

	it("does not hold the flush of a backup or a Windows shutdown beyond its limit, and is named", async () => {
		updateSetting("favorites", ["r1"]);
		await vi.advanceTimersByTimeAsync(600);
		addNote(note("a"));
		diskHangs = false;
		const flush = flushPendingSaves({ limitMs: 1100 });
		await vi.advanceTimersByTimeAsync(1100);
		expect(await flush).toEqual(["settings"]);
		expect((saved.at(-1) as any).data.notes.map((n: Note) => n.id)).toEqual(["a"]);
		await answerAll();
	});
});
