import { describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { createDefaultDiscordStatus, type DiscordStatus } from "../models/discord.js";
import type { DiscordNotificationsController, DiscordResult } from "../stores/discord-notifications.js";
import { connectDiscordEventHooks } from "./discord-event-hooks.js";

const START = 1_800_000_000_000;
const consent: DiscordStatus = {
	...createDefaultDiscordStatus(), configured: true, revision: 1,
	choices: { bossWarnings: true, reminders: true, includeReminderTitles: false, timerExpiry: true },
};

function harness(initial: DiscordStatus | null = consent) {
	const status = writable(initial);
	const disconnect = vi.fn();
	const enqueue = vi.fn<DiscordNotificationsController["enqueue"]>().mockResolvedValue({ ok: false, error: "unavailable" });
	const resetBoss = vi.fn<DiscordNotificationsController["resetBoss"]>().mockResolvedValue({ ok: true, status: consent });
	const refresh = vi.fn<DiscordNotificationsController["refresh"]>().mockResolvedValue({ ok: true, status: consent });
	const ready = Promise.resolve<DiscordResult>(initial ? { ok: true, status: initial } : { ok: false, error: "unavailable" });
	let now = START;
	const hooks = connectDiscordEventHooks({ status, connect: () => ({ ready, disconnect }), enqueue, resetBoss, refresh },
		() => "es", () => now, () => now - START);
	type Schedule = Parameters<typeof hooks.observeBoss>[0];
	const group = { spawnMs: START + 301_000, visibleBossIds: ["kzarka", "karanda"] } as const;
	function observe(offset: number, change: Partial<Schedule> = {}) {
		hooks.observeBoss({
			observedMs: START + offset, monotonicMs: offset, leadMinutes: 5, region: "NA",
			hiddenBosses: [], group, ...change,
		});
	}
	return { hooks, status, enqueue, resetBoss, refresh, disconnect, ready, group, observe, time: (offset: number) => { now = START + offset; } };
}

describe("main-window Discord event hooks", () => {
	it("warns for the first observed crossing after asynchronous status initialization", async () => {
		const app = harness();
		app.observe(500);
		app.time(500);
		await app.ready;
		app.observe(1500);
		app.observe(2500);
		expect(app.enqueue).toHaveBeenCalledExactlyOnceWith({
			revision: 1, locale: "es", observedMs: START + 1500,
			data: { kind: "boss", region: "NA", bossIds: ["kzarka", "karanda"], spawnMs: app.group.spawnMs },
		});
	});

	it("seeds on each generation without backfilling a warning at startup or opt-in", async () => {
		const app = harness(null);
		app.observe(500);
		app.time(1200);
		app.status.set(consent);
		app.observe(500); // A settings-only update reuses the previous tick's time.
		app.observe(1500);
		expect(app.enqueue).not.toHaveBeenCalled();

		const next = { ...app.group, spawnMs: START + 601_000 };
		app.observe(300_000, { group: next });
		app.time(300_100);
		app.status.set({ ...consent, revision: 2, choices: { ...consent.choices, reminders: false } });
		app.observe(301_000, { group: next });
		expect(app.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revision: 2 }));
	});

	it("invalidates a changed schedule once and uses the next visible group after rollover", async () => {
		const app = harness();
		await app.ready;
		app.observe(0);
		app.observe(1000);
		const filtered = { ...app.group, visibleBossIds: ["kzarka"] } as const;
		app.time(2000);
		app.observe(2000, { group: filtered, hiddenBosses: ["karanda"] });
		app.observe(2000, { group: filtered, hiddenBosses: ["karanda"] });
		expect(app.resetBoss).toHaveBeenCalledExactlyOnceWith(1);
		app.status.set({ ...consent, revision: 2 });
		app.observe(3000, { group: filtered, hiddenBosses: ["karanda"] });
		expect(app.enqueue).toHaveBeenCalledTimes(1);

		const upcoming = { ...filtered, spawnMs: START + 605_000 };
		app.observe(304_000, { group: upcoming, hiddenBosses: ["karanda"] });
		app.observe(305_000, { group: upcoming, hiddenBosses: ["karanda"] });
		expect(app.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ data: {
			kind: "boss", bossIds: ["kzarka"], region: "NA", spawnMs: upcoming.spawnMs,
		} }));
		expect(app.resetBoss).toHaveBeenCalledTimes(1);
	});

	it("uses only post-consent fresh occurrences and caps a wake batch at 256 opaque keys", async () => {
		const app = harness(null);
		const note = { id: "fixture-note-id", when: START + 1000, title: "fixture-title", body: "fixture-body" };
		app.hooks.reminderFired(note, START + 1000, false);
		app.time(2000);
		app.status.set({ ...consent, choices: { ...consent.choices, includeReminderTitles: true } });
		app.hooks.reminderFired(note, START + 3000, true);
		app.hooks.reminderFired(note, START + 3000, false);
		await Promise.resolve();
		expect(app.enqueue).not.toHaveBeenCalled();
		app.hooks.reminderFired({ ...note, when: START + 3000 }, START + 100_000, false);
		for (let index = 0; index < 280; index++) {
			app.hooks.reminderFired({ ...note, id: `fixture-note-${index}`, when: START + 80_000 }, START + 100_000, false);
		}
		expect(app.enqueue).not.toHaveBeenCalled();
		await Promise.resolve();
		expect(app.enqueue).toHaveBeenCalledTimes(1);
		const sent = app.enqueue.mock.calls[0][0];
		expect(sent.data).toMatchObject({ kind: "reminderBatch", items: expect.any(Array) });
		if (sent.data.kind !== "reminderBatch") throw new Error("Expected a reminder batch");
		expect(sent.data.items).toHaveLength(256);
		expect(new Set(sent.data.items.map((item) => item.occurrence)).size).toBe(256);
		expect(JSON.stringify(sent)).not.toContain("fixture-");
	});

	it("recovers after consecutive schedule-reset failures without retrying every tick", async () => {
		const app = harness();
		await app.ready;
		app.observe(0);
		app.resetBoss.mockResolvedValueOnce({ ok: false, error: "staleRevision" })
			.mockResolvedValueOnce({ ok: false, error: "unavailable" });
		const schedule = { hiddenBosses: ["karanda"] } as const;
		const tick = (offset: number) => { app.time(offset); app.observe(offset, schedule); };
		tick(500);
		await Promise.resolve();
		await Promise.resolve();
		expect(app.refresh).toHaveBeenCalledTimes(1);
		tick(1000);
		expect(app.resetBoss).toHaveBeenCalledTimes(1);
		tick(1500);
		await Promise.resolve();
		expect(app.resetBoss).toHaveBeenCalledTimes(2);
		tick(2500);
		expect(app.resetBoss).toHaveBeenCalledTimes(2);
		tick(3500);
		expect(app.resetBoss).toHaveBeenCalledTimes(3);
		app.status.set({ ...consent, revision: 2 });
		tick(4500);
		expect(app.enqueue).not.toHaveBeenCalled();
	});

	it("drops a batched reminder on revision change or teardown and protects older titles", async () => {
		const app = harness();
		await app.ready;
		const note = { id: "fixture-note", when: START + 1000, title: "fixture-private" };
		app.hooks.reminderFired(note, START + 2000, false);
		app.time(1500);
		app.status.set({ ...consent, revision: 2, choices: { ...consent.choices, includeReminderTitles: true } });
		await Promise.resolve();
		expect(app.enqueue).not.toHaveBeenCalled();
		app.hooks.reminderFired(note, START + 2000, false);
		await Promise.resolve();
		expect(app.enqueue.mock.calls[0][0].data).not.toHaveProperty("title");
		app.hooks.reminderFired({ ...note, when: START + 2500 }, START + 3000, false);
		await Promise.resolve();
		expect(app.enqueue.mock.calls[1][0].data).toHaveProperty("title", "fixture-private");
		app.hooks.reminderFired({ ...note, when: START + 3500 }, START + 4000, false);
		app.hooks.stop();
		await Promise.resolve();
		expect(app.enqueue).toHaveBeenCalledTimes(2);
		expect(app.disconnect).toHaveBeenCalledTimes(1);
	});

	it("permits natural expiry after opt-in during a run with one ID per start", async () => {
		const app = harness(null);
		app.hooks.timerChanged({ kind: "start" });
		app.hooks.timerChanged({ kind: "pause" });
		app.hooks.timerChanged({ kind: "resume", remainingSeconds: 10 });
		app.status.set(consent);
		app.hooks.timerChanged({ kind: "naturalExpiry", finishedMs: START });
		app.hooks.timerChanged({ kind: "naturalExpiry", finishedMs: START });
		app.hooks.timerChanged({ kind: "start" });
		app.hooks.timerChanged({ kind: "naturalExpiry", finishedMs: START });
		app.status.set({ ...consent, revision: 2, lastResult: "storageUnavailable" });
		app.hooks.timerChanged({ kind: "start" });
		app.hooks.timerChanged({ kind: "naturalExpiry", finishedMs: START });
		expect(app.enqueue).toHaveBeenCalledTimes(2);
		const [first, second] = app.enqueue.mock.calls.map(([candidate]) => candidate.data);
		expect(first).toMatchObject({ kind: "timer", runId: expect.any(String), finishedMs: START });
		expect(second).not.toEqual(first);
	});
});
