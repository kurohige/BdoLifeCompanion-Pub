import { createOwedWrite } from "$lib/services/owed-write";
import { clampSavedInt } from "$lib/utils/quantity";
import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import type {
	WeeklyTasksData,
	WeeklyTaskProgress,
	WeeklyTaskProgressData,
} from "$lib/models/weekly-tasks";
import { getCurrentWeekStartIso } from "$lib/utils/reset";
import { rollWeeklyProgress } from "$lib/services/weekly-rollover";
import { debouncedPendingSave } from "$lib/services/pending-saves";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";

// ============== Static Data ==============

export const weeklyTasksDataStore = writable<WeeklyTasksData | null>(null);
export const weeklyTasksDataLoadingStore = writable<boolean>(true);

export async function loadWeeklyTasksData(): Promise<void> {
	weeklyTasksDataLoadingStore.set(true);
	try {
		const res = await fetch("/data/weekly-tasks/weekly-tasks.json");
		if (!res.ok) throw new Error(`HTTP ${res.status} loading weekly tasks data`);
		const data: WeeklyTasksData = await res.json();
		weeklyTasksDataStore.set(data);
	} catch (error) {
		console.error("Failed to load weekly tasks data:", error);
	} finally {
		weeklyTasksDataLoadingStore.set(false);
	}
}

// ============== Progress ==============

export const weeklyTasksProgressStore = writable<WeeklyTaskProgress[]>([]);
export const weeklyTasksProgressLoadingStore = writable<boolean>(true);


export async function loadWeeklyTasksProgress(): Promise<void> {
	weeklyTasksProgressLoadingStore.set(true);
	try {
		const data = await loadFile<WeeklyTaskProgressData>("weekly-tasks", "load_weekly_tasks");
		const { tasks: updated, changed: needsSave } = rollWeeklyProgress(
			data.tasks,
			new Date(),
			data.lastResetCheck,
		);

		weeklyTasksProgressStore.set(updated);
		allowSaves(GUARD_KEY);
		if (needsSave) await saveWeeklyTasksProgress();
	} catch (error) {
		console.error("Failed to load weekly tasks progress:", error);
		weeklyTasksProgressStore.set([]);
		blockSaves(GUARD_KEY);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_weekly_tasks() }), "error", 10000);
	} finally {
		weeklyTasksProgressLoadingStore.set(false);
	}
}

/**
 * Roll progress over if the week changed while the app was open. Called from the
 * weekly view on mount and when the reset deadline changes.
 */
export async function checkWeeklyRollover(): Promise<void> {
	const { tasks, changed } = rollWeeklyProgress(get(weeklyTasksProgressStore), new Date());
	if (!changed) return;
	weeklyTasksProgressStore.set(tasks);
	await saveWeeklyTasksProgress();
}

const GUARD_KEY = "weekly-tasks";

/** Write the progress file; throws on failure. Skipped while the file is unreadable. */
async function writeWeeklyTasksProgress(): Promise<void> {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(GUARD_KEY)) return;
	const tasks = get(weeklyTasksProgressStore);
	await invoke("save_weekly_tasks", {
		data: { tasks, lastResetCheck: new Date().toISOString() },
	});
}

// The save after a reset check: a failure toasts once and stays owed.
const saveWeeklyTasksProgress = createOwedWrite("weekly-tasks", writeWeeklyTasksProgress);

// Registered with services/pending-saves while waiting, so quitting inside the
// 500ms debounce still writes the progress.
const debouncedSaveWeeklyTasks = debouncedPendingSave(
	"weekly-tasks",
	writeWeeklyTasksProgress,
	500,
	(error) => {
		console.error("Failed to save weekly tasks progress:", error);
		showSaveFailure(m.toast_save_failed({ label: m.recovered_label_weekly_tasks() }), "weekly-tasks");
	},
);

// ============== Mutations ==============

function createDefaultProgress(taskId: string, now: Date): WeeklyTaskProgress {
	return {
		taskId,
		highestStageCleared: 0,
		completedThisWeek: false,
		firstClearStages: [],
		weekStartIso: getCurrentWeekStartIso(now),
	};
}

function updateTaskProgress(
	taskId: string,
	updater: (p: WeeklyTaskProgress) => WeeklyTaskProgress,
): void {
	// Input can arrive after midnight UTC and before the next view tick.
	const now = new Date();
	const { tasks, changed } = rollWeeklyProgress(get(weeklyTasksProgressStore), now);
	const idx = tasks.findIndex((t) => t.taskId === taskId);
	const previous = tasks[idx] ?? createDefaultProgress(taskId, now);
	const next = updater(previous);
	if (next === previous && !changed) return;

	const updated = next === previous ? tasks : tasks.slice();
	if (next !== previous) updated[idx < 0 ? updated.length : idx] = next;
	weeklyTasksProgressStore.set(updated);
	debouncedSaveWeeklyTasks();
}

function withHighestStage(progress: WeeklyTaskProgress, stage: number): WeeklyTaskProgress {
	const highestStageCleared = clampSavedInt(stage); // saved as i32
	return highestStageCleared === progress.highestStageCleared
		? progress
		: { ...progress, highestStageCleared };
}

export function setHighestStage(taskId: string, stage: number): void {
	updateTaskProgress(taskId, (p) => withHighestStage(p, stage));
}

export function adjustHighestStage(taskId: string, delta: -1 | 1, maxStage: number): void {
	updateTaskProgress(taskId, (p) => {
		const visibleStage = Math.max(0, Math.min(p.highestStageCleared, maxStage));
		if ((delta < 0 && visibleStage === 0) || (delta > 0 && visibleStage === maxStage)) return p;
		return withHighestStage(p, visibleStage + delta);
	});
}

export function toggleCompletedThisWeek(taskId: string): void {
	updateTaskProgress(taskId, (p) => ({
		...p,
		completedThisWeek: !p.completedThisWeek,
	}));
}

export function markFirstClear(taskId: string, stage: number): void {
	updateTaskProgress(taskId, (p) => p.firstClearStages.includes(stage)
		? p
		: { ...p, firstClearStages: [...p.firstClearStages, stage].sort((a, b) => a - b) },
	);
}

export function unmarkFirstClear(taskId: string, stage: number): void {
	updateTaskProgress(taskId, (p) => p.firstClearStages.includes(stage)
		? { ...p, firstClearStages: p.firstClearStages.filter((s) => s !== stage) }
		: p,
	);
}
