import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rollWeeklyProgress } from "./weekly-rollover";
import type { WeeklyTaskProgress, WeeklyTasksData } from "$lib/models/weekly-tasks";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const data = JSON.parse(fs.readFileSync(path.join(dir, "weekly-tasks/weekly-tasks.json"), "utf8")) as WeeklyTasksData;
const altar = data.tasks.find((t) => t.id === "altar_of_blood")!;

describe("Altar of Blood stages", () => {
	it("has 24 stages, numbered 1 to 24 with no gap", () => {
		expect(altar.stages.map((s) => s.stage)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
	});

	it("carries the three new stages", () => {
		const s = (n: number) => altar.stages.find((x) => x.stage === n)!;
		expect(s(22)).toEqual({ stage: 22, category: "normal", apRequired: 405, dpRequired: 465 });
		expect(s(23)).toEqual({ stage: 23, category: "normal", apRequired: 410, dpRequired: 470 });
		expect(s(24)).toEqual({ stage: 24, category: "boss", apRequired: 415, dpRequired: 475 });
	});

	it("keeps every boss stage on every third stage and requirements rising", () => {
		for (const s of altar.stages) expect(s.category === "boss", String(s.stage)).toBe(s.stage % 3 === 0);
		for (let i = 1; i < altar.stages.length; i++) {
			expect(altar.stages[i].apRequired).toBeGreaterThan(altar.stages[i - 1].apRequired);
			expect(altar.stages[i].dpRequired).toBeGreaterThanOrEqual(altar.stages[i - 1].dpRequired);
		}
	});

	it("loads progress saved with 21 stages unchanged, still within range", () => {
		const old: WeeklyTaskProgress = {
			taskId: "altar_of_blood",
			highestStageCleared: 21,
			completedThisWeek: true,
			firstClearStages: [3, 6, 21],
			weekStartIso: "2026-12-13",
		};
		const r = rollWeeklyProgress([old], new Date("2026-12-15T10:00:00Z"));
		expect(r.changed).toBe(false);
		expect(r.tasks[0]).toEqual(old);
		expect(old.highestStageCleared).toBeLessThan(altar.stages.length);
		expect(old.firstClearStages.every((n) => altar.stages.some((s) => s.stage === n))).toBe(true);
	});
});
