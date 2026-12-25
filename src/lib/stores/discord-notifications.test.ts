import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { createDefaultDiscordStatus, type DiscordStatus } from "../models/discord.js";
import { createDiscordNotifications } from "./discord-notifications.js";

function status(revision = 0, lastResult: DiscordStatus["lastResult"] = "idle"): DiscordStatus {
	return { ...createDefaultDiscordStatus(), configured: revision > 0, revision, lastResult };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settled) => { resolve = settled; });
	return { promise, resolve };
}

function harness(handler: (command: string, args: Record<string, unknown>) => Promise<unknown>) {
	const channels: { onmessage: (value: DiscordStatus) => void }[] = [];
	const invoke = vi.fn(handler);
	const store = createDiscordNotifications({
		invoke,
		createChannel() {
			const entry = { onmessage: vi.fn() };
			channels.push(entry);
			return entry;
		},
	});
	return { store, invoke, channels };
}

describe("private Discord status channel", () => {
	it("installs the handler before loading and shares one registration", async () => {
		const { store, invoke, channels } = harness(async (_command, args) => {
			if (args.onStatus) channels[0].onmessage(status(2, "cooldown"));
			return status(1);
		});
		const first = store.connect();
		const second = store.connect();
		await first.ready;
		expect(first.ready).toBe(second.ready);
		expect(invoke).toHaveBeenCalledExactlyOnceWith("discord_status", { onStatus: channels[0] });
		expect(get(store.status)).toEqual(status(2, "cooldown"));
		first.disconnect();
		expect(invoke).toHaveBeenCalledTimes(1);
		second.disconnect();
		second.disconnect();
		await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
		expect(invoke).toHaveBeenLastCalledWith("discord_status", { onStatus: null });
	});

	it("ignores older revisions and same-revision replies superseded by channel updates", async () => {
		const reply = deferred<DiscordStatus>();
		const { store, channels } = harness(async (_command, args) => args.onStatus ? status(2) : reply.promise);
		const connection = store.connect();
		await connection.ready;
		const refresh = store.refresh();
		channels[0].onmessage(status(2, "replaceRequired"));
		channels[0].onmessage(status(1, "sent"));
		reply.resolve(status(2, "queued"));
		expect(await refresh).toEqual({ ok: true, status: status(2, "replaceRequired") });
		expect(get(store.status)).toEqual(status(2, "replaceRequired"));
		connection.disconnect();
	});

	it("detaches a pending registration before reconnecting and discards late updates", async () => {
		const firstReply = deferred<DiscordStatus>();
		const { store, invoke, channels } = harness(async (_command, args) => {
			if (args.onStatus && channels.length === 1) return firstReply.promise;
			return status(3);
		});
		const first = store.connect();
		await vi.waitFor(() => expect(channels).toHaveLength(1));
		const deliverAfterClose = channels[0].onmessage;
		first.disconnect();
		const second = store.connect();
		deliverAfterClose(status(9, "sent"));
		firstReply.resolve(status(4, "queued"));
		await second.ready;
		expect(invoke.mock.calls.map(([, args]) => args.onStatus))
			.toEqual([channels[0], null, channels[1]]);
		expect(get(store.status)).toEqual(status(3));
		second.disconnect();
	});

	it("copies only recognized status fields and rejects malformed status without exposing details", async () => {
		const safe = status(1);
		const { store, channels } = harness(async () => ({
			...safe,
			personalData: "fixture-private",
			choices: { ...safe.choices, personalData: "fixture-private", includeReminderTitles: true },
		}));
		const connection = store.connect();
		await connection.ready;
		expect(get(store.status)).toEqual(safe);
		channels[0].onmessage({ ...status(2), revision: -1 });
		expect(get(store.status)).toEqual(safe);
		connection.disconnect();
	});

	it("gives reopened Settings current status while the main window stays subscribed", async () => {
		const { store, invoke, channels } = harness(async () => status(1, "storageUnavailable"));
		const main = store.connect();
		await main.ready;
		channels[0].onmessage(status(2));
		const settings = store.connect();
		expect(await settings.ready).toEqual({ ok: true, status: status(2) });
		settings.disconnect();
		expect(invoke).toHaveBeenCalledTimes(1);
		main.disconnect();
	});

	it("retries a failed first registration when Settings opens", async () => {
		const { store, invoke } = harness(async () => status(2));
		invoke.mockRejectedValueOnce("unavailable");
		const main = store.connect();
		expect(await main.ready).toEqual({ ok: false, error: "unavailable" });
		const settings = store.connect();
		expect(await settings.ready).toEqual({ ok: true, status: status(2) });
		expect(invoke).toHaveBeenCalledTimes(2);
		expect(invoke.mock.calls[1][1]).toHaveProperty("onStatus");
		settings.disconnect();
		main.disconnect();
	});
});

describe("private Discord settings commands", () => {
	it("passes typed automatic alerts and invalidation through the private IPC contract", async () => {
		const { store, invoke } = harness(async () => status(2));
		const candidate = {
			revision: 1, locale: "en", observedMs: 2000,
			data: { kind: "timer", runId: "fixture-run", finishedMs: 2000 },
		} as const;
		await store.enqueue(candidate);
		await store.resetBoss(2);
		expect(invoke.mock.calls).toEqual([
			["discord_enqueue", { payload: JSON.stringify(candidate) }],
			["discord_reset_boss", { payload: JSON.stringify({ revision: 2 }) }],
		]);
	});

	it("passes the masked field through one save command and sends a localized test only on request", async () => {
		const { store, invoke } = harness(async () => status(2));
		await store.saveWebhook(1, "fixture-not-a-webhook");
		expect(invoke).toHaveBeenCalledExactlyOnceWith("discord_save_webhook", {
			payload: JSON.stringify({ revision: 1, webhookUrl: "fixture-not-a-webhook" }),
		});
		expect(get(store.status)).toEqual(status(2));
		await store.sendTest(2, "es");
		expect(invoke).toHaveBeenLastCalledWith("discord_test", {
			payload: JSON.stringify({ revision: 2, locale: "es" }),
		});
	});

	it("connects by login without a link, reports how it ended, and can stop the wait", async () => {
		let ended: "cancelled" | "offline" | null = null;
		const { store, invoke } = harness(async (command) => {
			if (command === "discord_connect" && ended) throw ended;
			return status(3);
		});
		expect(await store.connectWebhook("es")).toEqual({ ok: true, status: status(3) });
		expect(invoke).toHaveBeenCalledExactlyOnceWith("discord_connect", { payload: JSON.stringify({ locale: "es" }) });
		for (ended of ["cancelled", "offline"] as const) {
			expect(await store.connectWebhook("en")).toEqual({ ok: false, error: ended });
		}
		store.cancelConnect();
		expect(invoke).toHaveBeenLastCalledWith("cancel_discord_connect", {});
	});

	it("clears title opt-in when disabling reminders and sends no other preferences", async () => {
		const { store, invoke } = harness(async () => status(2));
		const choices = { bossWarnings: true, reminders: false, timerExpiry: true, includeReminderTitles: true };
		await store.updateChoices(1, choices);
		expect(invoke).toHaveBeenCalledExactlyOnceWith("discord_update_choices", {
			payload: JSON.stringify({ revision: 1, choices: { ...choices, includeReminderTitles: false } }),
		});
	});

	it("exposes safe failures only and supports status recovery and explicit removal", async () => {
		const { store, invoke } = harness(async (command) => {
			if (command === "discord_test") throw "busy";
			if (command === "discord_save_webhook") throw new Error("fixture-private-value");
			return command === "discord_disconnect" ? status(4, "storageUnavailable") : status(4);
		});
		expect(await store.sendTest(2, "en")).toEqual({ ok: false, error: "busy" });
		expect(await store.saveWebhook(2, "fixture-input")).toEqual({ ok: false, error: "unavailable" });
		expect(await store.disconnectWebhook(2)).toEqual({ ok: true, status: status(4, "storageUnavailable") });
		expect(invoke).toHaveBeenLastCalledWith("discord_disconnect", { payload: JSON.stringify({ revision: 2 }) });
		await store.refresh();
		expect(invoke).toHaveBeenLastCalledWith("discord_status", {});
	});
});
