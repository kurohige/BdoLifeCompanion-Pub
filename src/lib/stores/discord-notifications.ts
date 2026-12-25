import { Channel, invoke } from "@tauri-apps/api/core";
import { readonly, writable, type Readable } from "svelte/store";
import type { AlertCandidate, DeliveryState, DiscordChoices, DiscordLocale, DiscordRevision, DiscordStatus } from "../models/discord.js";
import { normalizeDiscordChoices } from "../services/discord-alerts.js";

type ChannelHandler = { onmessage: (status: DiscordStatus) => void };
interface DiscordIpc {
	invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
	createChannel: () => ChannelHandler;
}

const errorCodes = [
	"busy", "invalidInput", "invalidWebhook", "duplicateWebhook", "mainWindowRequired", "staleRevision", "unavailable",
	"cancelled", "timedOut", "offline", "portInUse",
] as const;
export type DiscordCommandError = (typeof errorCodes)[number];
export type DiscordResult = { ok: true; status: DiscordStatus } | { ok: false; error: DiscordCommandError };

export interface DiscordNotificationsController {
	status: Readable<DiscordStatus | null>;
	connect(): { ready: Promise<DiscordResult>; disconnect: () => void };
	refresh(): Promise<DiscordResult>;
	/** Opens Discord in the browser and settles when the user is done there, or after five minutes. */
	connectWebhook(locale: DiscordLocale): Promise<DiscordResult>;
	/** Ends the wait for the browser, for picture channels too. */
	cancelConnect(): void;
	saveWebhook(revision: DiscordRevision, webhookUrl: string): Promise<DiscordResult>;
	updateChoices(revision: DiscordRevision, choices: DiscordChoices): Promise<DiscordResult>;
	disconnectWebhook(revision: DiscordRevision): Promise<DiscordResult>;
	sendTest(revision: DiscordRevision, locale: DiscordLocale): Promise<DiscordResult>;
	enqueue(candidate: AlertCandidate): Promise<DiscordResult>;
	resetBoss(revision: DiscordRevision): Promise<DiscordResult>;
}

const deliveryStates = {
	idle: true, queued: true, sent: true, cooldown: true, uncertain: true, expired: true,
	rejected: true, storageUnavailable: true, replaceRequired: true,
} satisfies Record<DeliveryState, true>;

const unavailable: DiscordResult = { ok: false, error: "unavailable" };
const ignoreMessage = () => {};

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

function isNonnegativeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function sanitize(value: unknown): DiscordStatus | null {
	const entry = object(value);
	if (!entry) return null;
	const { configured, revision, lastResult, retryAtMs } = entry;
	const choices = object(entry.choices);
	if (!choices || typeof configured !== "boolean" || !isNonnegativeInteger(revision) ||
		typeof lastResult !== "string" || !Object.hasOwn(deliveryStates, lastResult) ||
		(retryAtMs !== undefined && !isNonnegativeInteger(retryAtMs))) return null;
	const { bossWarnings, reminders, timerExpiry, includeReminderTitles } = choices;
	if (typeof bossWarnings !== "boolean" || typeof reminders !== "boolean" ||
		typeof timerExpiry !== "boolean" || typeof includeReminderTitles !== "boolean") return null;
	const status: DiscordStatus = {
		configured,
		revision,
		lastResult: lastResult as DeliveryState,
		choices: normalizeDiscordChoices({ bossWarnings, reminders, timerExpiry, includeReminderTitles }),
	};
	if (retryAtMs !== undefined) status.retryAtMs = retryAtMs;
	return status;
}

export function createDiscordNotifications(ipc: DiscordIpc): DiscordNotificationsController {
	const status = writable<DiscordStatus | null>(null);
	let current: DiscordStatus | null = null;
	let published = 0;
	let consumers = 0;
	type Subscription = {
		channel: ChannelHandler | null;
		ready: Promise<DiscordResult>;
		loading: boolean;
		registered: boolean;
	};
	let subscription: Subscription | null = null;
	let lifecycle = Promise.resolve();

	function accept(next: DiscordStatus, startedAt?: number): DiscordStatus {
		if (current && (next.revision < current.revision ||
			next.revision === current.revision && startedAt !== undefined && published !== startedAt)) {
			return current;
		}
		published += 1;
		current = next;
		status.set(next);
		return next;
	}

	async function call(
		command: string,
		args: Record<string, unknown>,
		isCurrent: () => boolean = () => true,
	): Promise<DiscordResult> {
		const startedAt = published;
		try {
			const next = sanitize(await ipc.invoke(command, args));
			if (!next || !isCurrent()) return unavailable;
			return { ok: true, status: accept(next, startedAt) };
		} catch (error) {
			if (errorCodes.some((code) => code === error)) {
				return { ok: false, error: error as DiscordCommandError };
			}
			return unavailable;
		}
	}

	function loadStatus(entry: Subscription): Promise<DiscordResult> {
		if (entry.loading) return entry.ready;
		entry.loading = true;
		entry.ready = lifecycle.then(async () => {
			if (subscription !== entry) return unavailable;
			try {
				if (!entry.channel) {
					entry.channel = ipc.createChannel();
					entry.channel.onmessage = (update) => {
						if (subscription !== entry) return;
						const next = sanitize(update);
						if (next) accept(next);
					};
				}
				const args = entry.registered ? {} : { onStatus: entry.channel };
				const result = await call("discord_status", args, () => subscription === entry);
				if (result.ok) entry.registered = true;
				return result;
			} catch {
				return unavailable;
			}
		}).finally(() => { entry.loading = false; });
		lifecycle = entry.ready.then(ignoreMessage);
		return entry.ready;
	}

	function connect() {
		consumers += 1;
		subscription ??= { channel: null, ready: Promise.resolve(unavailable), loading: false, registered: false };
		const entry = subscription;
		const ready = !entry.loading && entry.registered && current && current.lastResult !== "storageUnavailable"
			? Promise.resolve({ ok: true, status: current } as const)
			: loadStatus(entry);

		let connected = true;
		return {
			ready,
			disconnect() {
				if (!connected) return;
				connected = false;
				consumers -= 1;
				if (consumers !== 0 || !subscription) return;
				const entry = subscription;
				subscription = null;
				if (entry.channel) entry.channel.onmessage = ignoreMessage;
				lifecycle = lifecycle.then(async () => {
					if (!entry.channel) return;
					try {
						// Rust drops its Channel and Tauri releases the client callback.
						await ipc.invoke("discord_status", { onStatus: null });
					} catch {
						// The webview may already have closed.
					}
				});
			},
		};
	}

	function mutate(command: string, payload: Record<string, unknown>) {
		return call(command, { payload: JSON.stringify(payload) });
	}

	return {
		status: readonly(status),
		connect,
		refresh: () => subscription && (subscription.loading || !subscription.registered)
			? loadStatus(subscription)
			: call("discord_status", {}),
		connectWebhook: (locale) => mutate("discord_connect", { locale }),
		cancelConnect: () => void ipc.invoke("cancel_discord_connect", {}).catch(ignoreMessage),
		saveWebhook: (revision, webhookUrl) => mutate("discord_save_webhook", { revision, webhookUrl }),
		updateChoices: (revision, choices) => mutate("discord_update_choices", {
			revision,
			choices: normalizeDiscordChoices(choices),
		}),
		disconnectWebhook: (revision) => mutate("discord_disconnect", { revision }),
		sendTest: (revision, locale) => mutate("discord_test", { revision, locale }),
		enqueue: (candidate) => mutate("discord_enqueue", { ...candidate }),
		resetBoss: (revision) => mutate("discord_reset_boss", { revision }),
	};
}

export const discordNotifications = createDiscordNotifications({
	invoke,
	createChannel: () => new Channel<DiscordStatus>(),
});
