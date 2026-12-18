import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ timer_sound_enabled: false }) };
});
vi.mock("$lib/paraglide/messages", () => ({
	m: {
		toast_session_logged: (p: { zone: string; duration: string }) => `Session logged: ${p.zone}, ${p.duration}`,
		toast_session_logged_silver: (p: { zone: string; duration: string; silver: string }) =>
			`Session logged: ${p.zone}, ${p.duration}, ${p.silver} silver`,
	},
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

import {
	selectedSpotStore,
	lootCountsStore,
	lootValuesStore,
	grindingLogStore,
	endGrindingSession,
	grindingTimerStore,
	sessionLoggedMessage,
} from "./grinding";
import { toastStore } from "./toast";

describe("endGrindingSession feedback", () => {
	beforeEach(() => {
		toastStore.set([]);
		grindingLogStore.set([]);
		lootCountsStore.set(new Map());
		lootValuesStore.set(new Map());
		// A reset timer: remaining == total, so nothing has elapsed.
		grindingTimerStore.update((t) => ({ ...t, remainingSeconds: t.totalSeconds, isFinished: false }));
		selectedSpotStore.set({ id: "spot-1", name: "Test Zone", source_id: 1, image: "", loot: [] });
	});

	it("shows a success toast naming the zone and silver when loot is logged", () => {
		lootCountsStore.set(new Map([["a", 10]]));
		lootValuesStore.set(new Map([["a", 1000]]));
		endGrindingSession();
		const toasts = get(toastStore);
		expect(toasts).toHaveLength(1);
		expect(toasts[0].type).toBe("success");
		expect(toasts[0].message).toContain("Test Zone");
		expect(toasts[0].message).toMatch(/10[.,]000/);
		expect(get(grindingLogStore)).toHaveLength(1);
	});

	it("omits silver from the toast when no value was entered", () => {
		lootCountsStore.set(new Map([["a", 3]]));
		expect(sessionLoggedMessage("Zone", 90, 0)).not.toMatch(/silver|plata/i);
		endGrindingSession();
		expect(get(toastStore)).toHaveLength(1);
	});

	it("logs nothing and shows no toast when there is no loot and no time", () => {
		endGrindingSession();
		expect(get(toastStore)).toHaveLength(0);
		expect(get(grindingLogStore)).toHaveLength(0);
	});
});
