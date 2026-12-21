import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async (_event: string, handler: typeof onSettingsChanged) => {
		onSettingsChanged = handler;
		return () => undefined;
	}),
	emit: vi.fn(),
}));
vi.mock("$lib/stores/toast", () => ({ showToast: vi.fn() }));
const invoke = vi.fn();
let revision = 0;
let onSettingsChanged: (event: { payload: { source: string; revision: number; patch: Partial<AppSettings> } }) => void;
let syncFromNote: (patch: Partial<AppSettings>) => void;
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { settingsStore, initSettings, flushSettings, setMarketRegion, setServerRegion } from "./settings";
import { DEFAULT_SETTINGS, type AppSettings } from "$lib/services/persistence";

/** Rust leaves market_region empty when the file never had one (see lib.rs). */
async function loadServer(server_region: string, market: { market_region?: string } = {}) {
	const settings: Partial<AppSettings> = {
		...DEFAULT_SETTINGS,
		locale: "en",
		scratchpad_default_migrated: true,
		server_region,
	};
	delete settings.market_region;
	Object.assign(settings, market);
	syncFromNote = (patch) => {
		Object.assign(settings, patch);
		onSettingsChanged({ payload: { source: "note", revision: ++revision, patch } });
	};
	invoke.mockImplementation(async (cmd: string, args?: { patch: Partial<AppSettings> }) => {
		if (cmd === "load_settings_synced") return { settings: { ...settings }, revision };
		if (cmd === "update_settings" && args) {
			Object.assign(settings, args.patch);
			return ++revision;
		}
		return undefined;
	});
	await initSettings();
	return get(settingsStore);
}

beforeEach(() => invoke.mockReset());

describe("market region on load", () => {
	it.each(["NA", "EU", "SEA", "SA", "MENA"])("uses %s as the default for its server", async (region) => {
		expect((await loadServer(region)).market_region).toBe(region);
		expect((await loadServer(region, { market_region: "" })).market_region).toBe(region);
	});

	it.each(["", "unknown"])("defaults to NA when the server is %j", async (region) => {
		expect((await loadServer(region)).market_region).toBe("NA");
	});

	it.each(["NA", "EU", "SEA", "SA", "MENA", "unknown"])("keeps the saved market %s", async (region) => {
		expect((await loadServer("MENA", { market_region: region })).market_region).toBe(region);
	});

	it("keeps a saved market through a server change and restart", async () => {
		await loadServer("EU");
		setMarketRegion("SA");
		await flushSettings();
		setServerRegion("MENA");
		expect(get(settingsStore).market_region).toBe("SA");
		await flushSettings();

		await initSettings();
		expect(get(settingsStore)).toMatchObject({ market_region: "SA", server_region: "MENA" });
	});

	it("applies synced market and server choices independently", async () => {
		await loadServer("SA");
		onSettingsChanged({ payload: { source: "note", revision: ++revision, patch: { server_region: "MENA" } } });
		expect(get(settingsStore)).toMatchObject({ market_region: "SA", server_region: "MENA" });

		onSettingsChanged({ payload: { source: "note", revision: ++revision, patch: { market_region: "NA" } } });
		expect(get(settingsStore)).toMatchObject({ market_region: "NA", server_region: "MENA" });
		expect(invoke).not.toHaveBeenCalledWith("update_settings", expect.anything());
	});

	it.each([
		{ server: "SA", saved: {}, expected: "SA" },
		{ server: "MENA", saved: { market_region: "NA" }, expected: "NA" },
	])("keeps the $expected market on $server across reload and sync", async ({ server, saved, expected }) => {
		const profile = { server_region: server, market_region: expected };
		expect(await loadServer(server, saved)).toMatchObject(profile);
		await initSettings();
		expect(get(settingsStore)).toMatchObject(profile);

		syncFromNote({ boss_alert_minutes: 9 });
		expect(get(settingsStore)).toMatchObject({ ...profile, boss_alert_minutes: 9 });
		await initSettings();
		expect(get(settingsStore)).toMatchObject({ ...profile, boss_alert_minutes: 9 });
		expect(invoke).not.toHaveBeenCalledWith("update_settings", expect.anything());
	});
});
