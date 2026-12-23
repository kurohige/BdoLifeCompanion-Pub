import { describe, it, expect } from "vitest";
import { getCurrentWeekStartIso, getNextWeeklyReset } from "$lib/utils/reset";
import { rollWeeklyProgress } from "./weekly-rollover";
import type { WeeklyTaskProgress } from "$lib/models/weekly-tasks";

const d = (iso: string) => new Date(iso);

function entry(weekStartIso: string): WeeklyTaskProgress {
	return {
		taskId: "altar_of_blood",
		highestStageCleared: 12,
		completedThisWeek: true,
		firstClearStages: [3, 6],
		weekStartIso,
	};
}

describe("week key boundary (Sunday 00:00 UTC)", () => {
	it("flips exactly at Sunday 00:00 UTC, not Monday", () => {
		expect(getCurrentWeekStartIso(d("2026-12-12T23:59:59Z"))).toBe("2026-12-06");
		expect(getCurrentWeekStartIso(d("2026-12-13T00:00:00Z"))).toBe("2026-12-13");
		expect(getCurrentWeekStartIso(d("2026-12-13T00:01:00Z"))).toBe("2026-12-13");
		expect(getCurrentWeekStartIso(d("2026-12-14T00:01:00Z"))).toBe("2026-12-13");
		expect(getCurrentWeekStartIso(d("2026-12-19T23:59:59Z"))).toBe("2026-12-13");
	});

	it("agrees with the countdown on every tested instant", () => {
		for (const iso of ["2026-12-12T23:59:59Z", "2026-12-13T00:00:00Z", "2026-12-14T00:00:00Z", "2026-12-09T10:00:00Z"]) {
			const now = d(iso);
			const next = getNextWeeklyReset(now);
			expect(next.getTime()).toBeGreaterThan(now.getTime());
			expect(next.getUTCDay()).toBe(0);
			expect(getCurrentWeekStartIso(next)).not.toBe(getCurrentWeekStartIso(now));
			expect(getCurrentWeekStartIso(new Date(next.getTime() - 1))).toBe(getCurrentWeekStartIso(now));
		}
	});
});

describe("rollWeeklyProgress", () => {
	it("keeps an entry on the current key", () => {
		const tasks = [entry("2026-12-13")];
		const r = rollWeeklyProgress(tasks, d("2026-12-15T10:00:00Z"));
		expect(r.tasks).toBe(tasks);
		expect(r.changed).toBe(false);
		expect(r.tasks[0].highestStageCleared).toBe(12);
	});

	it("rolls over while open when the week changes, keeping first clears", () => {
		const tasks = [entry("2026-12-06")];
		expect(rollWeeklyProgress(tasks, d("2026-12-12T23:59:59Z")).changed).toBe(false);
		const r = rollWeeklyProgress(tasks, d("2026-12-13T00:00:00Z"));
		expect(r.tasks).not.toBe(tasks);
		expect(tasks[0]).toEqual(entry("2026-12-06"));
		expect(r.changed).toBe(true);
		expect(r.tasks[0]).toMatchObject({
			highestStageCleared: 0,
			completedThisWeek: false,
			firstClearStages: [3, 6],
			weekStartIso: "2026-12-13",
		});
	});

	it("resets an empty or unknown key", () => {
		expect(rollWeeklyProgress([entry("")], d("2026-12-15T00:00:00Z")).tasks[0].highestStageCleared).toBe(0);
	});

	describe("legacy Monday key 2026-12-07 (old week Mon 12-07 .. Sun 12-13)", () => {
		const old = [entry("2026-12-07")];
		it("save Mon-Sat, loaded the same real week: kept and re-keyed", () => {
			for (const saved of ["2026-12-07T08:00:00Z", "2026-12-09T20:00:00Z", "2026-12-12T23:00:00Z"]) {
				const r = rollWeeklyProgress(old, d("2026-12-12T23:30:00Z"), saved);
				expect(r.tasks[0].highestStageCleared).toBe(12);
				expect(r.tasks[0].weekStartIso).toBe("2026-12-06");
			}
		});
		it("save Mon-Sat, loaded after the Sunday reset: reset (progress of a finished week)", () => {
			const r = rollWeeklyProgress(old, d("2026-12-13T00:30:00Z"), "2026-12-09T20:00:00Z");
			expect(r.tasks[0].highestStageCleared).toBe(0);
			expect(r.tasks[0].weekStartIso).toBe("2026-12-13");
		});
		it("save on the Sunday itself, loaded that Sunday or Monday: kept", () => {
			for (const now of ["2026-12-13T06:00:00Z", "2026-12-14T09:00:00Z"]) {
				const r = rollWeeklyProgress(old, d(now), "2026-12-13T05:00:00Z");
				expect(r.tasks[0].highestStageCleared).toBe(12);
				expect(r.tasks[0].weekStartIso).toBe("2026-12-13");
			}
		});
		it("save on the Sunday, loaded a week later: reset", () => {
			expect(rollWeeklyProgress(old, d("2026-12-20T06:00:00Z"), "2026-12-13T05:00:00Z").tasks[0].highestStageCleared).toBe(0);
		});
		it("does not revive an earlier row when the file contains a newer legacy entry", () => {
			const newer = { ...entry("2026-12-14"), taskId: "another_task" };
			const r = rollWeeklyProgress([...old, newer], d("2026-12-15T10:00:00Z"), "2026-12-15T09:00:00Z");
			expect(r.tasks.map((task) => task.highestStageCleared)).toEqual([0, 12]);
			expect(r.tasks[0].firstClearStages).toEqual([3, 6]);
		});
		it("no lastResetCheck: key M is taken as week M-1", () => {
			expect(rollWeeklyProgress(old, d("2026-12-10T00:00:00Z")).tasks[0].highestStageCleared).toBe(12);
			expect(rollWeeklyProgress(old, d("2026-12-13T00:00:00Z")).tasks[0].highestStageCleared).toBe(0);
		});
	});
});
