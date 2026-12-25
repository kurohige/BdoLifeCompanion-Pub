import type { BossId, Region } from "../constants/boss-data.js";

export type DiscordLocale = "en" | "es";

/** Process-local revision of the private alert policy. */
export type DiscordRevision = number;

export interface DiscordChoices {
	bossWarnings: boolean;
	reminders: boolean;
	timerExpiry: boolean;
	includeReminderTitles: boolean;
}

export type DeliveryState =
	| "idle"
	| "queued"
	| "sent"
	| "cooldown"
	| "uncertain"
	| "expired"
	| "rejected"
	| "storageUnavailable"
	| "replaceRequired";

export interface DiscordStatus {
	configured: boolean;
	choices: DiscordChoices;
	revision: DiscordRevision;
	lastResult: DeliveryState;
	retryAtMs?: number;
}

export type AlertData =
	| { kind: "boss"; region: Region; bossIds: BossId[]; spawnMs: number }
	| { kind: "reminder"; occurrence: string; dueMs: number; title?: string }
	| { kind: "reminderBatch"; items: { occurrence: string; dueMs: number }[] }
	| { kind: "timer"; runId: string; finishedMs: number };

/** Millisecond fields are UTC epoch times. Opaque keys identify occurrences. */
export interface AlertCandidate {
	revision: DiscordRevision;
	locale: DiscordLocale;
	observedMs: number;
	data: AlertData;
}

export function createDefaultDiscordStatus(): DiscordStatus {
	return {
		configured: false,
		choices: {
			bossWarnings: false,
			reminders: false,
			timerExpiry: false,
			includeReminderTitles: false,
		},
		revision: 0,
		lastResult: "idle",
	};
}
