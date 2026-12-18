import { describe, it, expect, vi } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ timer_sound_enabled: false }) };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

import {
	grindingTimerStore,
	grindingLogStore,
	selectedSpotStore,
	endGrindingSession,
	startGrindingTimer,
	stopGrindingTimer,
	grindingTimerProgress,
} from "./grinding";
import { huntingLogStore, huntingSelectedSpotStore, endHuntingSession } from "./hunting";

describe("fresh grinding timer", () => {
	it("starts with nothing elapsed (remaining equals total)", () => {
		const t = get(grindingTimerStore);
		expect(t.totalSeconds - t.remainingSeconds).toBe(0);
		expect(t.isFinished).toBe(false);
	});

	it("does not log a phantom grinding session", () => {
		selectedSpotStore.set({ id: "s", name: "Zone", source_id: 1, image: "", loot: [] });
		grindingLogStore.set([]);
		endGrindingSession();
		expect(get(grindingLogStore)).toHaveLength(0);
	});

	it("does not log a phantom hunting session", () => {
		huntingSelectedSpotStore.set({ id: "h", name: "Spot", source_id: 1, image: "", loot: [] } as never);
		huntingLogStore.set([]);
		endHuntingSession();
		expect(get(huntingLogStore)).toHaveLength(0);
	});
});

describe("Stop ends the run", () => {
	const spot = { id: "s", name: "Zone", source_id: 1, image: "", loot: [] };
	function setTimer(total: number, remaining: number, finished = false) {
		grindingTimerStore.update((t) => ({
			...t, totalSeconds: total, remainingSeconds: remaining, isRunning: false, isPaused: false, isFinished: finished,
		}));
	}

	it("logs only the time that ran after Stop (20 of 60 min)", () => {
		selectedSpotStore.set(spot);
		grindingLogStore.set([]);
		setTimer(3600, 2400);
		stopGrindingTimer();
		endGrindingSession();
		expect(get(grindingLogStore)[0].durationSeconds).toBe(1200);
		const t = get(grindingTimerStore);
		expect(t.remainingSeconds).toBe(t.totalSeconds);
	});

	it("logs the full duration for a finished timer", () => {
		selectedSpotStore.set(spot);
		grindingLogStore.set([]);
		setTimer(3600, 0, true);
		endGrindingSession();
		expect(get(grindingLogStore)[0].durationSeconds).toBe(3600);
	});

	it("logs nothing for a fresh timer", () => {
		selectedSpotStore.set(spot);
		grindingLogStore.set([]);
		setTimer(3600, 3600);
		endGrindingSession();
		expect(get(grindingLogStore)).toHaveLength(0);
	});

	it("Start after Stop begins a new run from full", () => {
		vi.useFakeTimers();
		grindingTimerStore.update((t) => ({ ...t, minutes: 60, seconds: 0 }));
		setTimer(3600, 2400);
		stopGrindingTimer();
		expect(get(grindingTimerProgress)).toBe(1);
		startGrindingTimer();
		expect(get(grindingTimerStore).remainingSeconds).toBe(3600);
		stopGrindingTimer();
		vi.useRealTimers();
	});
});
