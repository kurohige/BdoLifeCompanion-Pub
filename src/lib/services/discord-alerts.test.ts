import { describe, expect, it } from "vitest";
import {
	decideBossAlert,
	decideReminderAlert,
	decideTimerAlert,
	normalizeDiscordChoices,
} from "./discord-alerts.js";
import type { BossObservation, ReminderAlertState, ReminderTick, TimerAlertEvent, TimerAlertState } from "./discord-alerts.js";

const now = 1_800_000_000_000;
const capture = { revision: 3, locale: "es", observedMs: now } as const;
const boss: BossObservation = {
	...capture,
	enabled: true,
	region: "EU",
	leadMinutes: 5,
	monotonicMs: 42_000,
	filterRevision: 7,
	group: { spawnMs: now + 300_000, visibleBossIds: ["kzarka", "karanda"] },
};
const before: BossObservation = { ...boss, observedMs: now - 1_000, monotonicMs: 41_000 };

describe("boss alert decisions", () => {
	it("captures the crossing for the whole visible group", () => {
		expect(decideBossAlert(before, boss)).toEqual({
			...capture,
			data: { kind: "boss", region: "EU", bossIds: ["kzarka", "karanda"], spawnMs: now + 300_000 },
		});
		expect(decideBossAlert(boss, { ...boss, observedMs: now + 1_000, monotonicMs: 43_000 })).toBeUndefined();
	});

	it("seeds on startup, opt-in and schedule changes", () => {
		expect(decideBossAlert(null, boss)).toBeUndefined();
		for (const change of [
			{ enabled: false },
			{ revision: 2 },
			{ region: "NA" } as const,
			{ filterRevision: 6 },
			{ leadMinutes: 4 },
			{ group: null },
			{ group: { spawnMs: now + 90_000, visibleBossIds: ["kzarka"] } } as const,
			{ group: { spawnMs: now + 300_000, visibleBossIds: ["kzarka"] } } as const,
		]) expect(decideBossAlert({ ...before, ...change }, boss)).toBeUndefined();
	});

	it("excludes elapsed or hidden spawns, wake gaps and time jumps", () => {
		const hidden = { spawnMs: now + 300_000, visibleBossIds: [] };
		const elapsed = { spawnMs: now, visibleBossIds: ["kzarka"] } as const;
		expect(decideBossAlert({ ...before, group: hidden }, { ...boss, group: hidden })).toBeUndefined();
		expect(decideBossAlert({ ...before, group: elapsed }, { ...boss, group: elapsed })).toBeUndefined();
		for (const older of [
			{ observedMs: now - 12_000, monotonicMs: 30_000 },
			{ observedMs: now - 20_000 },
			{ observedMs: now + 1_000 },
			{ monotonicMs: NaN },
		]) expect(decideBossAlert({ ...before, ...older }, boss)).toBeUndefined();
	});
});

const reminderTick: ReminderTick = {
	...capture, startup: false, enabledSinceMs: now - 120_000, includeReminderTitles: false,
};
const newReminders = (): ReminderAlertState => ({ nextId: 1, seen: new Map() });
const reminder = { noteId: "fixture-private-note-id", dueMs: now - 1, title: "fixture-private-title" };

describe("Scratchpad alert decisions", () => {
	it("omits startup, overdue, pre-opt-in and future events", () => {
		for (const tick of [
			{ ...reminderTick, startup: true },
			{ ...reminderTick, enabledSinceMs: null },
			{ ...reminderTick, enabledSinceMs: reminder.dueMs },
			{ ...reminderTick, observedMs: reminder.dueMs + 60_000 },
			{ ...reminderTick, observedMs: reminder.dueMs - 1 },
		]) expect(decideReminderAlert(tick, [reminder], newReminders()).candidate).toBeUndefined();
	});

	it("uses an opaque identity, deduplicates across ticks and treats rescheduling as distinct", () => {
		const notes = [{ ...reminder, body: "fixture-note-body" }, reminder];
		const first = decideReminderAlert(reminderTick, notes, newReminders());
		expect(first.candidate?.data).toEqual({ kind: "reminder", occurrence: "1", dueMs: reminder.dueMs });
		const later = { ...reminderTick, observedMs: now + 30_000 };
		expect(decideReminderAlert(later, notes, first.state).candidate).toBeUndefined();
		const rescheduled = { ...reminder, dueMs: now + 10_000 };
		expect(decideReminderAlert(later, [rescheduled], first.state).candidate?.data).toEqual({
			kind: "reminder", occurrence: "2", dueMs: rescheduled.dueMs,
		});
	});

	it("allows only an opted-in single title and clears title consent when reminders are disabled", () => {
		const enabled = { ...reminderTick, includeReminderTitles: true };
		expect(decideReminderAlert(enabled, [reminder], newReminders()).candidate?.data)
			.toHaveProperty("title", reminder.title);
		const batch = decideReminderAlert(enabled, [reminder, { ...reminder, noteId: "fixture-second" }], newReminders());
		expect(batch.candidate?.data).toEqual({
			kind: "reminderBatch",
			items: [{ occurrence: "1", dueMs: reminder.dueMs }, { occurrence: "2", dueMs: reminder.dueMs }],
		});
		expect(normalizeDiscordChoices({
			bossWarnings: true, reminders: false, includeReminderTitles: true, timerExpiry: true,
		})).toEqual({ bossWarnings: true, reminders: false, includeReminderTitles: false, timerExpiry: true });
	});

	it("keeps the first 256 eligible reminders from a large tick", () => {
		const burst = Array.from({ length: 270 }, (_, index) => ({ ...reminder, noteId: String(index) }));
		const result = decideReminderAlert(reminderTick, burst, newReminders());
		const data = result.candidate?.data;
		expect(data?.kind).toBe("reminderBatch");
		if (data?.kind !== "reminderBatch") throw new Error("expected a batch");
		expect(data.items).toHaveLength(256);
		expect(data.items.at(-1)).toEqual({ occurrence: "256", dueMs: reminder.dueMs });
		expect(decideReminderAlert(reminderTick, burst, result.state).candidate).toBeUndefined();
	});
});

const idle: TimerAlertState = { runsStarted: 0, active: null };
const naturalExpiry: TimerAlertEvent = { ...capture, kind: "naturalExpiry", enabled: true, finishedMs: now };

describe("shared Grinding / Hunting timer alert decisions", () => {
	it("preserves the run identity through pause, retyping and resume, then fires once", () => {
		const running = decideTimerAlert(idle, { kind: "start" });
		const paused = decideTimerAlert(running.state, { kind: "pause" });
		expect(decideTimerAlert(paused.state, naturalExpiry).candidate).toBeUndefined();
		const edited = decideTimerAlert(paused.state, { kind: "edit" });
		expect(edited).toEqual(paused);
		const resumed = decideTimerAlert(edited.state, { kind: "resume", remainingSeconds: 30 });
		const ended = decideTimerAlert(resumed.state, naturalExpiry);
		expect(ended.candidate?.data).toEqual({ kind: "timer", runId: "1", finishedMs: now });
		expect(decideTimerAlert(ended.state, naturalExpiry).candidate).toBeUndefined();
		const restart = decideTimerAlert(ended.state, { kind: "start" });
		expect(decideTimerAlert(restart.state, naturalExpiry).candidate?.data)
			.toEqual({ kind: "timer", runId: "2", finishedMs: now });
	});

	it("keeps non-natural transitions and disabled or stale expiries silent", () => {
		const running = decideTimerAlert(idle, { kind: "start" }).state;
		for (const kind of ["stop", "reset", "log", "restore"] as const) {
			const ended = decideTimerAlert(running, { kind });
			expect(ended.candidate).toBeUndefined();
			expect(decideTimerAlert(ended.state, naturalExpiry).candidate).toBeUndefined();
		}
		const paused = decideTimerAlert(running, { kind: "pause" }).state;
		const zero = decideTimerAlert(paused, { kind: "resume", remainingSeconds: 0 });
		expect(decideTimerAlert(zero.state, naturalExpiry).candidate).toBeUndefined();
		expect(decideTimerAlert(running, { ...naturalExpiry, enabled: false }).candidate).toBeUndefined();
		expect(decideTimerAlert(running, { ...naturalExpiry, observedMs: now + 60_000 }).candidate).toBeUndefined();
	});
});
