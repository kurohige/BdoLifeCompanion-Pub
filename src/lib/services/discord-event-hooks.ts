import type { BossId } from "../constants/boss-data.js";
import type { AlertCandidate, DiscordLocale, DiscordStatus } from "../models/discord.js";
import type { DiscordNotificationsController } from "../stores/discord-notifications.js";
import { generateId } from "../utils/id.js";
import {
	decideBossAlert, decideReminderAlert, decideTimerAlert,
	type BossObservation, type ReminderAlertState, type ReminderOccurrence, type ReminderTick,
	type TimerAlertState, type TimerSignal,
} from "./discord-alerts.js";

type BossSchedule = Pick<BossObservation, "observedMs" | "monotonicMs" | "region" | "leadMinutes" | "group"> & {
	hiddenBosses: readonly BossId[];
};

function available(status: DiscordStatus | null): status is DiscordStatus {
	return !!status?.configured && status.lastResult !== "storageUnavailable" && status.lastResult !== "replaceRequired";
}

/** One main-window consumer. The local stores own the clocks and latches. */
export function connectDiscordEventHooks(
	controller: Pick<DiscordNotificationsController, "status" | "connect" | "enqueue" | "resetBoss" | "refresh">,
	locale: () => DiscordLocale,
	now = Date.now,
	monotonicNow = () => performance.now(),
) {
	const namespace = generateId();
	let live = true;
	let status: DiscordStatus | null = null;
	let remindersSince: number | null = null;
	let titlesSince: number | null = null;
	let reminderState: ReminderAlertState = { nextId: 1, seen: new Map() };
	let batch: { tick: ReminderTick; items: ReminderOccurrence[] } | null = null;
	let timerState: TimerAlertState = { runsStarted: 0, active: null };
	let boss: BossObservation | null = null;
	let latestBoss: Omit<BossSchedule, "hiddenBosses"> | null = null;
	let scheduleKey: string | null = null;
	let filterRevision = 0;
	let bossResetRevision: number | null = null;
	let bossResetFailures = 0;
	let bossResetRetryAt = 0;
	let bossResetPending = false;

	function updateStatus(next: DiscordStatus | null) {
		const reseed = status?.revision !== next?.revision || available(status) !== available(next);
		if (next?.revision !== bossResetRevision) bossResetRevision = null;
		if (available(next) && next.choices.reminders) {
			remindersSince ??= now();
			titlesSince = next.choices.includeReminderTitles ? titlesSince ?? now() : null;
		} else {
			remindersSince = null;
			titlesSince = null;
		}
		status = next;
		if (reseed) {
			// Use the schedule's group, but the time consent was observed. This captures
			// a first crossing between ticks without reviving an already-due warning.
			boss = available(next) && next.choices.bossWarnings && latestBoss ? {
				...latestBoss, observedMs: now(), monotonicMs: monotonicNow(),
				revision: next.revision, locale: locale(), enabled: true, filterRevision,
			} : null;
		}
	}

	const connection = controller.connect();
	// A cached value from a previous mount is refreshed by this connection.
	let subscribed = false;
	const unwatch = controller.status.subscribe((next) => {
		if (subscribed) updateStatus(next);
	});
	subscribed = true;
	void connection.ready.then((result) => {
		if (live && result.ok && status === null) updateStatus(result.status);
	});

	function enqueue(candidate: AlertCandidate | undefined) {
		if (!live || !candidate || !available(status) || candidate.revision !== status.revision) return;
		const { data } = candidate;
		// Keep keys unique across a main webview reload while the native process survives.
		switch (data.kind) {
			case "reminder": data.occurrence = `${namespace}-${data.occurrence}`; break;
			case "reminderBatch":
				for (const item of data.items) item.occurrence = `${namespace}-${item.occurrence}`;
				break;
			case "timer": data.runId = `${namespace}-${data.runId}`; break;
		}
		void controller.enqueue(candidate);
	}

	async function resetBoss(revision: number) {
		bossResetPending = true;
		try {
			const result = await controller.resetBoss(revision);
			if (live && bossResetRevision === revision && !result.ok && result.error === "staleRevision") {
				await controller.refresh();
			}
			if (!live || bossResetRevision !== revision) return;
			// Observe again after a bounded backoff if native has yet to confirm invalidation.
			const delay = Math.min(30_000, 1000 * 2 ** Math.min(bossResetFailures, 5));
			bossResetFailures += 1;
			bossResetRetryAt = monotonicNow() + delay;
		} finally {
			bossResetPending = false;
		}
	}

	return {
		observeBoss({ hiddenBosses, ...observation }: BossSchedule) {
			if (!live) return;
			const repeatedTick = latestBoss?.observedMs === observation.observedMs;
			latestBoss = observation;
			const key = JSON.stringify([observation.region, observation.leadMinutes, [...new Set(hiddenBosses)].sort()]);
			if (scheduleKey !== key) {
				if (scheduleKey !== null && available(status) && status.choices.bossWarnings && bossResetRevision !== status.revision) {
					bossResetRevision = status.revision;
					bossResetFailures = 0;
					bossResetRetryAt = 0;
				}
				scheduleKey = key;
				filterRevision += 1;
				boss = null;
			}
			if (!available(status) || !status.choices.bossWarnings) return;
			if (bossResetRevision === status.revision) {
				if (!bossResetPending && monotonicNow() >= bossResetRetryAt) void resetBoss(status.revision);
				return;
			}
			if (repeatedTick && boss) return;
			const current: BossObservation = {
				...observation, revision: status.revision, locale: locale(), enabled: true, filterRevision,
			};
			const candidate = decideBossAlert(boss, current);
			boss = current;
			enqueue(candidate);
		},
		reminderFired(note: { id: string; when: number | null; title: string }, observedMs: number, startup: boolean) {
			if (!live || startup || note.when === null || !available(status) || remindersSince === null) return;
			if (!batch) {
				batch = {
					tick: {
						observedMs, startup, revision: status.revision, locale: locale(),
						enabledSinceMs: remindersSince, includeReminderTitles: titlesSince !== null,
					},
					items: [],
				};
				queueMicrotask(() => {
					const pending = batch;
					batch = null;
					if (!live || !pending || !available(status) || pending.tick.revision !== status.revision) return;
					const result = decideReminderAlert(pending.tick, pending.items, reminderState);
					reminderState = result.state;
					enqueue(result.candidate);
				});
			}
			batch.items.push({
				noteId: note.id, dueMs: note.when,
				title: titlesSince !== null && note.when > titlesSince ? note.title : undefined,
			});
		},
		timerChanged(event: TimerSignal) {
			if (!live) return;
			const result = decideTimerAlert(timerState, event.kind === "naturalExpiry" ? {
				...event, observedMs: now(), revision: status?.revision ?? 0, locale: locale(),
				enabled: available(status) && status.choices.timerExpiry,
			} : event);
			timerState = result.state;
			enqueue(result.candidate);
		},
		stop() {
			if (!live) return;
			live = false;
			batch = null;
			unwatch();
			connection.disconnect();
		},
	};
}
