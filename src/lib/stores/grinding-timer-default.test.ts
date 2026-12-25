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
	pauseGrindingTimer,
	resumeGrindingTimer,
	setTrackerTimerCallback,
	resetGrindingTimer,
	setGrindingTimerPreset,
	setGrindingTimerMinutes,
	setGrindingTimerSeconds,
	grindingTimerDisplay,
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

describe("shared Grinding and Hunting timer extensions", () => {
	it.each([false, true])("keeps the configured and actual duration in sync (paused=%s)", (paused) => {
		vi.useFakeTimers();
		const original = get(grindingTimerStore);
		try {
			grindingTimerStore.set({ ...original, minutes: 5, seconds: 3, totalSeconds: 303, remainingSeconds: 303 });
			startGrindingTimer();
			vi.advanceTimersByTime(2000);
			if (paused) pauseGrindingTimer();
			setGrindingTimerPreset(5);
			expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 603, remainingSeconds: 601 });
			resetGrindingTimer();
			expect(get(grindingTimerDisplay)).toBe("10:03");
			startGrindingTimer();
			expect(get(grindingTimerStore).remainingSeconds).toBe(603);
		} finally {
			stopGrindingTimer();
			grindingTimerStore.set(original);
			vi.useRealTimers();
		}
	});

	it("signals natural expiry once, after updating the shared timer, with muted sound", () => {
		vi.useFakeTimers();
		const original = get(grindingTimerStore);
		const finished = vi.fn();
		setTrackerTimerCallback((event) => {
			if (event.kind === "naturalExpiry") finished(get(grindingTimerStore));
		});
		try {
			grindingTimerStore.set({ ...original, minutes: 0, seconds: 2, totalSeconds: 2, remainingSeconds: 2 });
			startGrindingTimer();
			vi.advanceTimersByTime(1000);
			pauseGrindingTimer();
			vi.advanceTimersByTime(5000);
			expect(finished).not.toHaveBeenCalled();
			resumeGrindingTimer();
			vi.advanceTimersByTime(5000);
			expect(finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isFinished: true, remainingSeconds: 0 }));
			startGrindingTimer();
			vi.advanceTimersByTime(1000);
			pauseGrindingTimer();
			setGrindingTimerSeconds(0);
			resumeGrindingTimer();
			vi.advanceTimersByTime(5000);
			expect(finished).toHaveBeenCalledTimes(1);
		} finally {
			stopGrindingTimer();
			setTrackerTimerCallback(null);
			grindingTimerStore.set(original);
			vi.useRealTimers();
		}
	});
});

it("retains elapsed time through a cleared field and a paused duration edit", () => {
	const original = get(grindingTimerStore);
	try {
		grindingTimerStore.set({ ...original, minutes: 5, seconds: 0, totalSeconds: 300, remainingSeconds: 210, isPaused: true });
		setGrindingTimerMinutes(0);
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 90, remainingSeconds: 0, isPaused: true });
		setGrindingTimerMinutes(4);
		setGrindingTimerSeconds(15);
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 255, remainingSeconds: 165, isPaused: true });
		setGrindingTimerMinutes(1);
		startGrindingTimer();
		expect(get(grindingTimerStore)).toMatchObject({ isFinished: true, isRunning: false, totalSeconds: 90, remainingSeconds: 0 });
		resetGrindingTimer();
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 75, remainingSeconds: 75 });
	} finally {
		stopGrindingTimer();
		grindingTimerStore.set(original);
	}
});

it("adds the full preset after a paused target is edited below elapsed time", () => {
	const original = get(grindingTimerStore);
	try {
		grindingTimerStore.set({ ...original, minutes: 5, seconds: 0, totalSeconds: 300, remainingSeconds: 210, isPaused: true });
		setGrindingTimerMinutes(1);
		setGrindingTimerPreset(15);
		expect(get(grindingTimerStore)).toMatchObject({
			minutes: 16, seconds: 30, totalSeconds: 990, remainingSeconds: 900, isPaused: true,
		});
		resetGrindingTimer();
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 990, remainingSeconds: 990 });
	} finally {
		stopGrindingTimer();
		grindingTimerStore.set(original);
	}
});

it.each(["stop", "expire"] as const)("logs the Hunting run after %s and idle target edits", (end) => {
	vi.useFakeTimers();
	const original = get(grindingTimerStore);
	try {
		huntingSelectedSpotStore.set({ id: "h", name: "Spot", source_id: 1, image: "", loot: [] } as never);
		huntingLogStore.set([]);
		resetGrindingTimer();
		setGrindingTimerMinutes(0);
		setGrindingTimerSeconds(5);
		startGrindingTimer();
		vi.advanceTimersByTime(end === "stop" ? 2000 : 5000);
		if (end === "stop") stopGrindingTimer();

		setGrindingTimerMinutes(1);
		setGrindingTimerSeconds(7);
		setGrindingTimerPreset(5);
		endHuntingSession();
		expect(get(huntingLogStore)[0].durationSeconds).toBe(end === "stop" ? 2 : 5);
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 367, remainingSeconds: 367 });
	} finally {
		stopGrindingTimer();
		grindingTimerStore.set(original);
		vi.useRealTimers();
	}
});

it("starts from the edited target and discards the previous unlogged duration", () => {
	vi.useFakeTimers();
	const original = get(grindingTimerStore);
	try {
		resetGrindingTimer();
		setGrindingTimerMinutes(0);
		setGrindingTimerSeconds(10);
		startGrindingTimer();
		vi.advanceTimersByTime(2000);
		stopGrindingTimer();

		setGrindingTimerSeconds(20);
		startGrindingTimer();
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 20, remainingSeconds: 20, isRunning: true });
		vi.advanceTimersByTime(1000);
		resetGrindingTimer();
		expect(get(grindingTimerStore)).toMatchObject({ totalSeconds: 20, remainingSeconds: 20, isRunning: false });
	} finally {
		stopGrindingTimer();
		grindingTimerStore.set(original);
		vi.useRealTimers();
	}
});
