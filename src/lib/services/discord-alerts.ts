import type { BossId, Region } from "../constants/boss-data.js";
import type { AlertCandidate, AlertData, DiscordChoices } from "../models/discord.js";

const FRESH_MS = 60_000;
const MAX_REMINDERS = 256;
const MAX_BOSS_TICK_GAP_MS = 10_000;
const WALL_CLOCK_TOLERANCE_MS = 2_000;

type Capture = Pick<AlertCandidate, "revision" | "locale" | "observedMs">;

function candidate({ revision, locale, observedMs }: Capture, data: AlertData): AlertCandidate {
	return { revision, locale, observedMs, data };
}

export interface BossObservation extends Capture {
	enabled: boolean;
	monotonicMs: number;
	region: Region;
	leadMinutes: number;
	/** Changes when any schedule filter changes, including filters outside this group. */
	filterRevision: number;
	group: { spawnMs: number; visibleBossIds: readonly BossId[] } | null;
}

/** Call with null on startup. A new schedule, opt-in or time discontinuity seeds a new baseline. */
export function decideBossAlert(
	previous: BossObservation | null,
	current: BossObservation,
): AlertCandidate | undefined {
	if (!previous?.enabled || !current.enabled || !previous.group || !current.group) return;
	const { region, leadMinutes, group, observedMs } = current;
	const bossIds = [...new Set(group.visibleBossIds)];
	const previousBosses = new Set(previous.group.visibleBossIds);
	if (previous.revision !== current.revision || previous.region !== region ||
		previous.leadMinutes !== leadMinutes || previous.filterRevision !== current.filterRevision ||
		previous.group.spawnMs !== group.spawnMs || previousBosses.size !== bossIds.length ||
		bossIds.some((id) => !previousBosses.has(id))) return;
	const elapsed = current.monotonicMs - previous.monotonicMs;
	const wallElapsed = observedMs - previous.observedMs;
	if (!Number.isFinite(elapsed) || !Number.isFinite(wallElapsed) ||
		elapsed <= 0 || elapsed > MAX_BOSS_TICK_GAP_MS || wallElapsed <= 0 ||
		Math.abs(wallElapsed - elapsed) > WALL_CLOCK_TOLERANCE_MS) return;

	const remaining = group.spawnMs - observedMs;
	const lead = leadMinutes * 60_000;
	if (!Number.isInteger(leadMinutes) || !Number.isSafeInteger(group.spawnMs) ||
		leadMinutes < 1 || leadMinutes > 30 || remaining <= 0 || remaining > lead ||
		group.spawnMs - previous.observedMs <= lead || bossIds.length === 0) return;
	return candidate(current, {
		kind: "boss",
		region,
		bossIds,
		spawnMs: group.spawnMs,
	});
}

export function normalizeDiscordChoices(choices: DiscordChoices): DiscordChoices {
	return { ...choices, includeReminderTitles: choices.reminders && choices.includeReminderTitles };
}

export interface ReminderTick extends Capture {
	startup: boolean;
	enabledSinceMs: number | null;
	includeReminderTitles: boolean;
}

/** Project only these fields after the local latch update. */
export interface ReminderOccurrence {
	noteId: string;
	dueMs: number;
	title?: string;
}

export interface ReminderAlertState {
	nextId: number;
	seen: ReadonlyMap<string, number>;
}

export function decideReminderAlert(
	tick: ReminderTick,
	occurrences: readonly ReminderOccurrence[],
	previous: ReminderAlertState,
): { state: ReminderAlertState; candidate?: AlertCandidate } {
	if (tick.startup || tick.enabledSinceMs === null || !Number.isSafeInteger(tick.enabledSinceMs) ||
		!Number.isSafeInteger(tick.observedMs)) return { state: previous };

	const seen = new Map([...previous.seen].filter(([, dueMs]) => tick.observedMs - dueMs < FRESH_MS));
	let nextId = previous.nextId;
	const items: { occurrence: string; dueMs: number }[] = [];
	let singleTitle: string | undefined;
	for (const { noteId, dueMs, title } of occurrences) {
		const age = tick.observedMs - dueMs;
		if (!noteId || !Number.isSafeInteger(dueMs) || dueMs <= tick.enabledSinceMs ||
			age < 0 || age >= FRESH_MS) continue;
		const key = JSON.stringify([noteId, dueMs]);
		if (seen.has(key)) continue;
		seen.set(key, dueMs);
		if (items.length === MAX_REMINDERS) continue;
		if (items.length === 0 && tick.includeReminderTitles) singleTitle = title;
		items.push({ occurrence: String(nextId++), dueMs });
	}

	const state = { nextId, seen };
	if (items.length === 0) return { state };
	if (items.length > 1) {
		return { state, candidate: candidate(tick, { kind: "reminderBatch", items }) };
	}
	const data: AlertData = { kind: "reminder", ...items[0] };
	if (singleTitle !== undefined) data.title = singleTitle;
	return { state, candidate: candidate(tick, data) };
}

export interface TimerAlertState {
	runsStarted: number;
	active: "running" | "paused" | null;
}

export type TimerSignal =
	| { kind: "start" | "pause" | "stop" | "reset" | "log" | "restore" | "edit" }
	| { kind: "resume"; remainingSeconds: number }
	| { kind: "naturalExpiry"; finishedMs: number };

export type TimerAlertEvent =
	| Exclude<TimerSignal, { kind: "naturalExpiry" }>
	| (Extract<TimerSignal, { kind: "naturalExpiry" }> & { enabled: boolean } & Capture);

export function decideTimerAlert(
	state: TimerAlertState,
	event: TimerAlertEvent,
): { state: TimerAlertState; candidate?: AlertCandidate } {
	switch (event.kind) {
		case "start":
			return { state: state.active ? state : { runsStarted: state.runsStarted + 1, active: "running" } };
		case "pause":
			return { state: state.active === "running" ? { ...state, active: "paused" } : state };
		case "resume": {
			if (state.active !== "paused") return { state };
			const running = Number.isFinite(event.remainingSeconds) && event.remainingSeconds > 0;
			return { state: { ...state, active: running ? "running" : null } };
		}
		case "edit":
			return { state };
		case "naturalExpiry": {
			if (state.active !== "running") return { state };
			const stopped: TimerAlertState = { ...state, active: null };
			const age = event.observedMs - event.finishedMs;
			if (!event.enabled || !Number.isSafeInteger(event.finishedMs) ||
				!Number.isSafeInteger(event.observedMs) || age < 0 || age >= FRESH_MS) return { state: stopped };
			return {
				state: stopped,
				candidate: candidate(event, {
					kind: "timer",
					runId: String(state.runsStarted),
					finishedMs: event.finishedMs,
				}),
			};
		}
		case "stop":
		case "reset":
		case "log":
		case "restore":
			return { state: { ...state, active: null } };
	}
}
