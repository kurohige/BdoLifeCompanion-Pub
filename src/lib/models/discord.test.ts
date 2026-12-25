import { describe, expect, it } from "vitest";
import fixtures from "../../../src-tauri/tests/fixtures/discord-private-alerts.json";
import { BOSSES, REGION_ZONES } from "../constants/boss-data.js";
import { createDefaultDiscordStatus } from "./index.js";
import type { AlertCandidate, DeliveryState, DiscordStatus } from "./index.js";

const observedMs = 1_800_000_000_000;

const candidates = {
	bossGroup: {
		revision: 2,
		locale: "en",
		observedMs,
		data: { kind: "boss", region: "EU", bossIds: ["kzarka", "karanda"], spawnMs: observedMs + 300_000 },
	},
	genericReminder: {
		revision: 2,
		locale: "en",
		observedMs,
		data: { kind: "reminder", occurrence: "fixture-reminder-a", dueMs: observedMs },
	},
	titledReminder: {
		revision: 2,
		locale: "es",
		observedMs,
		data: { kind: "reminder", occurrence: "fixture-reminder-b", dueMs: observedMs, title: "Preparar la poción" },
	},
	blankTitleReminder: {
		revision: 2,
		locale: "es",
		observedMs,
		data: { kind: "reminder", occurrence: "fixture-reminder-c", dueMs: observedMs, title: "" },
	},
	reminderBatch: {
		revision: 2,
		locale: "es",
		observedMs,
		data: {
			kind: "reminderBatch",
			items: [
				{ occurrence: "fixture-reminder-d", dueMs: observedMs - 200 },
				{ occurrence: "fixture-reminder-e", dueMs: observedMs - 100 },
			],
		},
	},
	firstTimer: {
		revision: 2,
		locale: "en",
		observedMs,
		data: { kind: "timer", runId: "fixture-run-a", finishedMs: observedMs },
	},
	restartedTimer: {
		revision: 2,
		locale: "es",
		observedMs: observedMs + 5_000,
		data: { kind: "timer", runId: "fixture-run-b", finishedMs: observedMs + 5_000 },
	},
} satisfies Record<keyof typeof fixtures.candidates, AlertCandidate>;

describe("private Discord notification models", () => {
	it("matches the en/es wire fixture for every candidate", () => {
		expect(JSON.parse(JSON.stringify(candidates))).toEqual(fixtures.candidates);
	});

	it("starts disconnected with independent, disabled choices", () => {
		const status = createDefaultDiscordStatus();
		expect(JSON.parse(JSON.stringify(status))).toEqual(fixtures.freshStatus);
		status.choices.reminders = true;
		expect(createDefaultDiscordStatus()).toEqual(fixtures.freshStatus);
	});

	it("round trips sanitized delivery status and its outcomes", () => {
		const cooldown: DiscordStatus = {
			configured: true,
			choices: { bossWarnings: true, reminders: true, timerExpiry: true, includeReminderTitles: false },
			revision: 2,
			lastResult: "cooldown",
			retryAtMs: observedMs + 3_000,
		};
		const outcomes = {
			idle: true,
			queued: true,
			sent: true,
			cooldown: true,
			uncertain: true,
			expired: true,
			rejected: true,
			storageUnavailable: true,
			replaceRequired: true,
		} satisfies Record<DeliveryState, true>;
		expect(JSON.parse(JSON.stringify(cooldown))).toEqual(fixtures.cooldownStatus);
		expect(Object.keys(outcomes)).toEqual(fixtures.deliveryStates);
	});

	it("keeps the shared catalog aligned with TypeScript boss and region identifiers", () => {
		expect(new Set(Object.keys(BOSSES))).toEqual(new Set(fixtures.bossIds));
		expect(Object.fromEntries(Object.values(BOSSES).map(({ id, name }) => [id, name])))
			.toEqual(fixtures.bossNames);
		expect(new Set(Object.keys(REGION_ZONES))).toEqual(new Set(fixtures.regions));
	});
});
