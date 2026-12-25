/**
 * Grinding store - manages grinding spot selection, loot tracking, session timer, and log.
 * Handles the full grinding workflow: spot search -> loot tracking -> timed session -> log entry.
 */

import { clampSavedInt } from "$lib/utils/quantity";
import { writable, derived, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { playTimerAlert } from "$lib/utils/audio";
import { generateId } from "$lib/utils/id";
import { settingsStore } from "./settings";
import { createTrackerMarketPrices, trackerTimerReset } from "./tracker-market-prices";
import { showToast } from "./toast";
import { m } from "$lib/paraglide/messages";
import { formatDuration, formatNumber } from "$lib/utils/format";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { createOwedWrite } from "$lib/services/owed-write";
import { invalidateSessionPictures } from "$lib/services/session-picture-invalidation";
import type { TimerSignal } from "$lib/services/discord-alerts";

/** Toast text for a saved session: zone, duration and, when entered, total silver. */
export function sessionLoggedMessage(zone: string, durationSeconds: number, silver: number): string {
	const duration = formatDuration(durationSeconds);
	return silver > 0
		? m.toast_session_logged_silver({ zone, duration, silver: formatNumber(silver) })
		: m.toast_session_logged({ zone, duration });
}

// ============== Types ==============

export interface GrindingSpot {
	id: string;
	name: string;
	source_id: number;
	image: string;
	loot: string[];
}

export interface GrindingItem {
	id: string;
	name: string;
	source_id?: number;
	grade?: string;
	image: string;
}

export interface GrindingSpotsData {
	version: number;
	category: string;
	total_spots: number;
	total_items: number;
	spots: GrindingSpot[];
	items: Record<string, GrindingItem>;
}

export interface GrindingLootEntry {
	itemId: string;
	itemName: string;
	count: number;
	value?: number;
}

export interface GrindingSession {
	id: string;
	timestamp: string;
	spotId: string;
	spotName: string;
	durationSeconds: number;
	loot: GrindingLootEntry[];
	ap?: number;
	dp?: number;
}

// ============== Data Store ==============

/** Loaded grinding spots data (null until loaded) */
export const grindingDataStore = writable<GrindingSpotsData | null>(null);
export const grindingDataLoadingStore = writable<boolean>(true);

/** Load grinding spots data from static JSON */
export async function loadGrindingData(): Promise<void> {
	grindingDataLoadingStore.set(true);
	try {
		const response = await fetch("/data/grinding/grindspots.json");
		if (!response.ok) throw new Error(`HTTP ${response.status} loading grinding data`);
		const data: GrindingSpotsData = await response.json();
		grindingDataStore.set(data);
	} catch (error) {
		console.error("Failed to load grinding data:", error);
	} finally {
		grindingDataLoadingStore.set(false);
	}
}

// ============== Selection & Search ==============

/** Current search text for spot filtering */
export const grindingSearchStore = writable<string>("");
/** Currently selected grinding spot */
export const selectedSpotStore = writable<GrindingSpot | null>(null);

/** Filtered spots based on search text */
export const filteredSpotsStore = derived(
	[grindingDataStore, grindingSearchStore],
	([$data, $search]) => {
		if (!$data) return [];
		if (!$search.trim()) return $data.spots;
		const s = $search.toLowerCase();
		return $data.spots.filter((spot) => spot.name.toLowerCase().includes(s));
	}
);

/** Get items for the currently selected spot */
export const selectedSpotItems = derived(
	[grindingDataStore, selectedSpotStore],
	([$data, $spot]) => {
		if (!$data || !$spot) return [];
		return $spot.loot
			.map((itemId) => $data.items[itemId])
			.filter((item): item is GrindingItem => !!item);
	}
);

/** Select a grinding spot, clearing search and loot counts */
export function selectSpot(spot: GrindingSpot): void {
	selectedSpotStore.set(spot);
	grindingSearchStore.set("");
	lootCountsStore.set(new Map());
}

/** Clear spot selection and reset loot counts */
export function clearSpot(): void {
	selectedSpotStore.set(null);
	lootCountsStore.set(new Map());
}

// ============== Loot Tracking ==============

/** Map of item ID -> count for the current grinding session */
export const lootCountsStore = writable<Map<string, number>>(new Map());

/** Map of item ID -> silver value per unit for the current session */
export const lootValuesStore = writable<Map<string, number>>(new Map());
const lootMarket = createTrackerMarketPrices(lootValuesStore, selectedSpotStore);

/** Increment loot count for an item by 1 */
export function incrementLoot(itemId: string): void {
	lootCountsStore.update((m) => {
		const newMap = new Map(m);
		newMap.set(itemId, clampSavedInt((newMap.get(itemId) ?? 0) + 1));
		return newMap;
	});
}

/** Set exact loot count for an item (removes entry if count <= 0) */
export function setLootCount(itemId: string, count: number): void {
	count = clampSavedInt(count);
	lootCountsStore.update((m) => {
		const newMap = new Map(m);
		if (count <= 0) {
			newMap.delete(itemId);
		} else {
			newMap.set(itemId, count);
		}
		return newMap;
	});
}

/** Set silver value per unit for an item */
export function setLootValue(itemId: string, value: number): void {
	lootMarket.setManualValue(itemId, value);
}

/** Reset all loot counts and values to zero */
export function resetLootCounts(): void {
	lootCountsStore.set(new Map());
	lootMarket.resetValues();
}

/** Total items logged this session */
export const totalLootCount = derived(lootCountsStore, ($counts) => {
	let total = 0;
	for (const count of $counts.values()) {
		total += count;
	}
	return total;
});

/** Total silver value of loot this session (sum of qty * value per item) */
export const totalLootValue = derived(
	[lootCountsStore, lootValuesStore],
	([$counts, $values]) => {
		let total = 0;
		for (const [itemId, count] of $counts.entries()) {
			const value = $values.get(itemId) ?? 0;
			total += count * value;
		}
		return total;
	}
);

// ============== Market Prices ==============

/** Whether market prices are currently being fetched */
export const marketPricesLoadingStore = lootMarket.loading;
export const grindingMarketFeedbackStore = lootMarket.feedback;

/** Fetch marketplace prices for all items in the selected spot and auto-fill loot values */
export async function fetchMarketPrices(): Promise<void> {
	const data = get(grindingDataStore);
	const spot = get(selectedSpotStore);
	if (!data || !spot) return;

	// Collect source_ids from selected spot items
	const items = spot.loot
		.map((itemId) => data.items[itemId])
		.filter((item): item is GrindingItem & { source_id: number } => !!item && (item.source_id ?? 0) > 0);

	await lootMarket.refresh(items);
}

// ============== Session Timer (countdown) ==============

export interface GrindingTimerState {
	minutes: number;
	seconds: number;
	totalSeconds: number;
	remainingSeconds: number;
	isRunning: boolean;
	isPaused: boolean;
	isFinished: boolean;
}

/** Grinding countdown timer state */
export const grindingTimerStore = writable<GrindingTimerState>({
	minutes: 5,
	seconds: 0,
	totalSeconds: 300,
	// A fresh timer has nothing elapsed: remaining == total (elapsed = total - remaining).
	remainingSeconds: 300,
	isRunning: false,
	isPaused: false,
	isFinished: false,
});

let timerIntervalId: ReturnType<typeof setInterval> | null = null;
let timerCallback: ((event: TimerSignal) => void) | null = null;

/** The main window observes this one clock for both the Grinding and Hunting trackers. */
export function setTrackerTimerCallback(callback: ((event: TimerSignal) => void) | null): void {
	timerCallback = callback;
}

/** Formatted timer display string (supports hours for long sessions) */
export const grindingTimerDisplay = derived(grindingTimerStore, ($timer) => {
	const total = $timer.isRunning || $timer.isPaused
		? $timer.remainingSeconds
		: $timer.minutes * 60 + $timer.seconds;
	const hrs = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	if (hrs > 0) {
		return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
	}
	return `${mins}:${secs.toString().padStart(2, "0")}`;
});

/** Progress ratio 0-1 (1 = full, 0 = done) for the SVG ring */
export const grindingTimerProgress = derived(grindingTimerStore, ($timer) => {
	if ($timer.totalSeconds === 0) return 0;
	// Stopped early (idle, not finished): show the ring full again
	if (!$timer.isRunning && !$timer.isPaused && !$timer.isFinished) return 1;
	return $timer.remainingSeconds / $timer.totalSeconds;
});

// Paused edits change the target, never the time already logged by the clock.
// Keep that elapsed floor even while the user clears and retypes an input.
function configureTimer(s: GrindingTimerState, minutes: number, seconds: number): GrindingTimerState {
	const elapsed = s.totalSeconds - s.remainingSeconds;
	// Idle edits set up the next run and preserve this run for Log Session.
	if (!s.isRunning && !s.isPaused && elapsed > 0) return { ...s, minutes, seconds };
	const totalSeconds = Math.max(elapsed, minutes * 60 + seconds);
	return { ...s, minutes, seconds, totalSeconds, remainingSeconds: totalSeconds - elapsed, isFinished: false };
}

/** Set minutes input for grinding timer (ignored while running) */
export function setGrindingTimerMinutes(value: number): void {
	grindingTimerStore.update((s) => {
		if (s.isRunning) return s;
		const mins = Math.max(0, Math.min(999, value));
		return configureTimer(s, mins, s.seconds);
	});
}

/** Set seconds input for grinding timer (ignored while running) */
export function setGrindingTimerSeconds(value: number): void {
	grindingTimerStore.update((s) => {
		if (s.isRunning) return s;
		const secs = Math.max(0, Math.min(59, value));
		return configureTimer(s, s.minutes, secs);
	});
}

/** Add minutes to the grinding timer (works while running/paused to extend sessions) */
export function setGrindingTimerPreset(mins: number): void {
	grindingTimerStore.update((s) => {
		if (!s.isRunning && !s.isPaused) return configureTimer(s, s.minutes + mins, s.seconds);
		const target = s.totalSeconds + mins * 60;
		return configureTimer(s, Math.floor(target / 60), target % 60);
	});
}

/** Start the grinding countdown timer */
export function startGrindingTimer(): void {
	const state = get(grindingTimerStore);
	if (state.isRunning) return;
	if (state.isPaused && state.remainingSeconds === 0) {
		// The edited target has already been reached. No extra tick or alert.
		grindingTimerStore.set({ ...state, isPaused: false, isFinished: state.totalSeconds > 0 });
		timerCallback?.({ kind: "resume", remainingSeconds: 0 });
		return;
	}

	// If not resuming, initialize remaining from inputs
	// (remaining 0 = finished; remaining < total while idle = stopped early)
	if (!state.isPaused && (state.remainingSeconds === 0 || state.remainingSeconds < state.totalSeconds)) {
		const total = state.minutes * 60 + state.seconds;
		if (total <= 0) return;
		grindingTimerStore.update((s) => ({
			...s,
			remainingSeconds: total,
			totalSeconds: total,
			isFinished: false,
		}));
	}

	grindingTimerStore.update((s) => ({ ...s, isRunning: true, isPaused: false, isFinished: false }));

	const interval = setInterval(() => {
		if (timerIntervalId !== interval) return;
		try {
			const timer = get(grindingTimerStore);
			if (!timer.isRunning) return;
			if (timer.remainingSeconds > 1) {
				grindingTimerStore.set({ ...timer, remainingSeconds: timer.remainingSeconds - 1 });
				return;
			}
			const finishedMs = Date.now();
			clearTimerInterval();
			if (get(settingsStore).timer_sound_enabled) playTimerAlert();
			grindingTimerStore.set({ ...timer, remainingSeconds: 0, isRunning: false, isPaused: false, isFinished: true });
			timerCallback?.({ kind: "naturalExpiry", finishedMs });
		} catch (err) {
			console.error("Grinding timer tick error:", err);
		}
	}, 1000);
	timerIntervalId = interval;
	timerCallback?.(state.isPaused ? { kind: "resume", remainingSeconds: state.remainingSeconds } : { kind: "start" });
}

/** Pause the grinding timer */
export function pauseGrindingTimer(): void {
	clearTimerInterval();
	grindingTimerStore.update((s) => ({ ...s, isRunning: false, isPaused: true }));
	timerCallback?.({ kind: "pause" });
}

/** Resume a paused grinding timer */
export function resumeGrindingTimer(): void {
	startGrindingTimer();
}

function clearTimerInterval(): void {
	if (timerIntervalId) {
		clearInterval(timerIntervalId);
		timerIntervalId = null;
	}
}

/**
 * Stop the run: the timer halts and keeps the seconds that actually ran
 * (elapsed = total - remaining), so Log Session records that time. Start after
 * Stop begins a new run from full; resetGrindingTimer() clears it after a log.
 */
export function stopGrindingTimer(): void {
	clearTimerInterval();
	grindingTimerStore.update((s) => ({
		...s,
		isRunning: false,
		isPaused: false,
		isFinished: false,
	}));
	timerCallback?.({ kind: "stop" });
}

/** Discard elapsed time and restore the target shown in the inputs. */
export function resetGrindingTimer(): void {
	trackerTimerReset.update((revision) => revision + 1);
	clearTimerInterval();
	grindingTimerStore.update((s) => {
		const totalSeconds = s.minutes * 60 + s.seconds;
		return { ...s, totalSeconds, remainingSeconds: totalSeconds, isRunning: false, isPaused: false, isFinished: false };
	});
	timerCallback?.({ kind: "reset" });
}

/** Clean up the grinding timer interval on app unmount */
export function cleanupGrindingTimer(): void {
	clearTimerInterval();
}

// ============== Grinding Log ==============

/** Persisted grinding session history */
export const grindingLogStore = writable<GrindingSession[]>([]);
export const grindingLogLoadingStore = writable<boolean>(true);

/** Load grinding log from disk */
export async function loadGrindingLog(): Promise<void> {
	grindingLogLoadingStore.set(true);
	try {
		const sessions = await loadFile<GrindingSession[]>("grinding-log", "load_grinding_log");
		grindingLogStore.set(sessions);
		allowSaves(GRINDING_LOG_GUARD);
	} catch (error) {
		console.error("Failed to load grinding log:", error);
		grindingLogStore.set([]);
		blockSaves(GRINDING_LOG_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_grinding_log() }), "error", 10000);
	} finally {
		grindingLogLoadingStore.set(false);
	}
}

const GRINDING_LOG_GUARD = "grinding-log";

export const GRINDING_LOG_PENDING_KEY = "grinding-log";

const saveGrindingLog = createOwedWrite(GRINDING_LOG_PENDING_KEY, async () => {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(GRINDING_LOG_GUARD)) return;
	await invoke("save_grinding_log", { sessions: get(grindingLogStore) });
});

/** End the current grinding session, save to log, and reset state */
export function endGrindingSession(ap?: number, dp?: number): void {
	const spot = get(selectedSpotStore);
	const timer = get(grindingTimerStore);
	const counts = get(lootCountsStore);
	const values = get(lootValuesStore);
	const data = get(grindingDataStore);

	if (!spot) return;

	// Calculate elapsed time: total - remaining
	const elapsed = timer.totalSeconds - timer.remainingSeconds;

	// Allow logging if there's loot OR timer has elapsed
	const hasLoot = Array.from(counts.values()).some((c) => c > 0);
	if (!hasLoot && elapsed <= 0 && !timer.isFinished) return;

	const loot: GrindingLootEntry[] = [];
	for (const [itemId, count] of counts.entries()) {
		if (count > 0) {
			const itemName = data?.items[itemId]?.name ?? itemId;
			const value = values.get(itemId);
			loot.push({ itemId, itemName, count, ...(value ? { value } : {}) });
		}
	}

	const session: GrindingSession = {
		id: generateId(),
		timestamp: new Date().toISOString(),
		spotId: spot.id,
		spotName: spot.name,
		durationSeconds: elapsed > 0 ? elapsed : timer.isFinished ? timer.totalSeconds : 0,
		loot,
		...(ap != null ? { ap: clampSavedInt(ap) } : {}),
		...(dp != null ? { dp: clampSavedInt(dp) } : {}),
	};

	grindingLogStore.update((log) => [session, ...log]);
	saveGrindingLog();

	const silver = loot.reduce((sum, l) => sum + l.count * (l.value ?? 0), 0);
	showToast(sessionLoggedMessage(spot.name, session.durationSeconds, silver), "success");

	// Reset state (a fresh timer, so the next log does not count this run again)
	resetGrindingTimer();
	resetLootCounts();
}

/** Delete a grinding session by ID */
export function deleteGrindingSession(id: string): void {
	grindingLogStore.update((log) => log.filter((s) => s.id !== id));
	invalidateSessionPictures(["grinding"], id);
	saveGrindingLog();
}

/** Get aggregate stats from the grinding log */
export function getGrindingStats(): {
	totalSessions: number;
	totalDurationSeconds: number;
	totalItemsLogged: number;
} {
	const sessions = get(grindingLogStore);
	return {
		totalSessions: sessions.length,
		totalDurationSeconds: sessions.reduce((sum, s) => sum + s.durationSeconds, 0),
		totalItemsLogged: sessions.reduce(
			(sum, s) => sum + s.loot.reduce((ls, l) => ls + l.count, 0),
			0
		),
	};
}
