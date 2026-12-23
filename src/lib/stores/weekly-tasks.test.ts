import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { discardPendingSaves, flushPendingSaves, pendingSaveKeys } from "$lib/services/pending-saves";
import type { WeeklyTaskProgress } from "$lib/models/weekly-tasks";
import {
	adjustHighestStage,
	checkWeeklyRollover,
	loadWeeklyTasksProgress,
	markFirstClear,
	setHighestStage,
	toggleCompletedThisWeek,
	weeklyTasksProgressStore,
} from "./weekly-tasks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const reset = new Date("2026-12-13T00:00:00Z");
const previous: WeeklyTaskProgress = {
	taskId: "altar_of_blood",
	highestStageCleared: 8,
	completedThisWeek: true,
	firstClearStages: [3, 6],
	weekStartIso: "2026-12-06",
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(reset);
	vi.clearAllMocks();
	weeklyTasksProgressStore.set([previous]);
});

afterEach(() => {
	discardPendingSaves();
	vi.useRealTimers();
});

describe("weekly progress mutations", () => {
	it("marks the new week done before the first reset tick, keeping first clears", async () => {
		toggleCompletedThisWeek(previous.taskId);
		await checkWeeklyRollover();
		await flushPendingSaves();
		const expected = {
			...previous,
			highestStageCleared: 0,
			weekStartIso: "2026-12-13",
		};
		expect(get(weeklyTasksProgressStore)).toEqual([expected]);
		expect(invoke).toHaveBeenCalledExactlyOnceWith("save_weekly_tasks", {
			data: { tasks: [expected], lastResetCheck: reset.toISOString() },
		});
	});

	it("keeps a stage entered after reset and resets untouched rows in the same write", async () => {
		const second = { ...previous, taskId: "another_task" };
		weeklyTasksProgressStore.set([previous, second]);
		setHighestStage(previous.taskId, 4);
		await checkWeeklyRollover();
		await flushPendingSaves();
		expect(get(weeklyTasksProgressStore)).toEqual([
			{ ...previous, highestStageCleared: 4, completedThisWeek: false, weekStartIso: "2026-12-13" },
			{ ...second, highestStageCleared: 0, completedThisWeek: false, weekStartIso: "2026-12-13" },
		]);
	});

	it("loads the new week's edit after the 500 ms save without writing a second reset", async () => {
		setHighestStage(previous.taskId, 5);
		await vi.advanceTimersByTimeAsync(499);
		expect(invoke).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(invoke).toHaveBeenCalledTimes(1);
		const [command, args] = vi.mocked(invoke).mock.calls[0];
		expect(command).toBe("save_weekly_tasks");
		const saved = JSON.parse(JSON.stringify(args)).data;

		weeklyTasksProgressStore.set([]);
		vi.mocked(invoke).mockResolvedValueOnce(saved);
		await loadWeeklyTasksProgress();
		expect(invoke).toHaveBeenLastCalledWith("load_weekly_tasks");
		expect(get(weeklyTasksProgressStore)).toEqual([
			{ ...previous, weekStartIso: "2026-12-13", highestStageCleared: 5, completedThisWeek: false },
		]);
		expect(pendingSaveKeys()).not.toContain("weekly-tasks");
	});

	it("preserves the current rows and avoids writes when the requested value is already set", () => {
		const tasks = [{ ...previous, weekStartIso: "2026-12-13" }];
		weeklyTasksProgressStore.set(tasks);
		setHighestStage(previous.taskId, 8);
		markFirstClear(previous.taskId, 3);
		expect(get(weeklyTasksProgressStore)).toBe(tasks);
		expect(pendingSaveKeys()).not.toContain("weekly-tasks");
	});

	it("starts a stage increment from zero after reset and then honors the stage limit", async () => {
		adjustHighestStage(previous.taskId, 1, 2);
		expect(get(weeklyTasksProgressStore)[0].highestStageCleared).toBe(1);
		adjustHighestStage(previous.taskId, 1, 2);
		adjustHighestStage(previous.taskId, 1, 2);
		expect(get(weeklyTasksProgressStore)[0].highestStageCleared).toBe(2);
		await flushPendingSaves();
		expect(invoke).toHaveBeenCalledTimes(1);
	});
});
