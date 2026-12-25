/** The update check around the real settings store: when it asks, what it saves, what it survives. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "2.11.1") }));
vi.mock("$lib/stores/toast", () => ({ showToast: vi.fn() }));
const openUrl = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (...a: unknown[]) => openUrl(...a) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { DEFAULT_SETTINGS } from "$lib/services/persistence";
import { discardPendingSaves } from "$lib/services/pending-saves";
import { UPDATE_CHECK_INTERVAL_MS as DAY } from "$lib/services/update-check";
import { appVersionStore } from "./app-version";
import { flushSettings, initSettings, settingsStore } from "./settings";
import { checkForUpdate, checkForUpdateOnStart, dismissUpdate, openReleasePage } from "./update-check";

const NOW = 1_798_200_000_000;
let onDisk: Record<string, unknown>;
let saved: Record<string, unknown>;
let answer: () => Promise<string>;
const requests = () => invoke.mock.calls.filter(([cmd]) => cmd === "latest_release_version").length;

async function start(fields: Record<string, unknown> = {}) {
	onDisk = { ...DEFAULT_SETTINGS, locale: "en", ...fields };
	await initSettings();
	await checkForUpdateOnStart();
	await vi.advanceTimersByTimeAsync(600); // the settings' debounced save
}

beforeEach(() => {
	vi.useFakeTimers({ now: NOW });
	vi.spyOn(console, "warn").mockImplementation(() => {});
	discardPendingSaves();
	appVersionStore.set("2.11.1");
	saved = {};
	answer = async () => "2.12.0";
	openUrl.mockReset();
	invoke.mockReset().mockImplementation(async (cmd: string, args: { patch: Record<string, unknown> }) => {
		if (cmd === "load_settings_synced") return { settings: onDisk, revision: 0 };
		if (cmd === "latest_release_version") return answer();
		if (cmd === "update_settings") Object.assign(saved, args.patch);
		return 1;
	});
});
afterEach(async () => {
	await flushSettings(); // an unsaved key would go out with the next test's save
	discardPendingSaves();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("at start", () => {
	it("asks on a settings file from before the feature, and saves the answer", async () => {
		await start({ update_check: undefined, update_checked_at: undefined, update_latest: undefined, update_dismissed: undefined });
		expect(requests()).toBe(1);
		expect(saved).toEqual({ update_latest: "2.12.0", update_checked_at: NOW });
	});

	it("does not ask again within a day", async () => {
		await start({ update_checked_at: NOW - DAY + 60_000, update_latest: "2.12.0" });
		expect(requests()).toBe(0);
		expect(get(settingsStore).update_latest).toBe("2.12.0");
	});

	it("never asks with the switch off", async () => {
		await start({ update_check: false });
		expect(requests()).toBe(0);
	});

	it("keeps the last answer and tries at the next start after a failure", async () => {
		answer = async () => Promise.reject("offline");
		await start({ update_latest: "2.12.0" });
		expect(requests()).toBe(1);
		expect(saved).toEqual({});
		expect(get(settingsStore)).toMatchObject({ update_latest: "2.12.0", update_checked_at: 0 });
	});
});

describe("Check now", () => {
	it("answers newer, current and failed", async () => {
		await start({ update_check: false });
		expect(await checkForUpdate()).toEqual({ kind: "newer", version: "2.12.0" });
		answer = async () => "2.11.1";
		expect(await checkForUpdate()).toEqual({ kind: "current" });
		answer = async () => "<html>";
		expect(await checkForUpdate()).toEqual({ kind: "failed" });
		answer = async () => Promise.reject("offline");
		expect(await checkForUpdate()).toEqual({ kind: "failed" });
	});

	it("shares one request between two callers", async () => {
		await start({ update_check: false });
		const both = await Promise.all([checkForUpdate(), checkForUpdate()]);
		expect(both[0]).toEqual(both[1]);
		expect(requests()).toBe(1);
	});
});

it("saves the hidden version", async () => {
	await start({ update_checked_at: NOW });
	dismissUpdate("2.12.0");
	await vi.advanceTimersByTimeAsync(600);
	expect(saved).toEqual({ update_dismissed: "2.12.0" });
});

it("opens only our release page", async () => {
	await openReleasePage("https://example.com");
	expect(openUrl).not.toHaveBeenCalled();
	await openReleasePage("2.12.0");
	expect(openUrl).toHaveBeenCalledWith("https://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v2.12.0");
});
