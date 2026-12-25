import { invalidatePictureChannel } from "./session-picture-invalidation";
import { invoke } from "@tauri-apps/api/core";
import { isSharingChannel, type SharingChannel } from "$lib/models/session-sharing";

const errors = ["invalidLabel", "invalidWebhook", "duplicateLabel", "duplicateWebhook", "stale", "unavailable", "forbidden",
	"cancelled", "timedOut", "offline", "portInUse"] as const;
export type PictureChannelError = (typeof errors)[number];
type Result = { ok: true; channels: SharingChannel[] } | { ok: false; error: PictureChannelError };
type ChannelVersion = Pick<SharingChannel, "id" | "revision">;
type Native = (command: string, args: Record<string, unknown>) => Promise<unknown>;

const link = /[\/\\]|www\.|\b[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/i;

function normalizedLabel(value: string): string | null {
	const trimmed = value.trim();
	const length = [...trimmed].length;
	return length > 0 && length <= 64 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value)
		&& !link.test(trimmed) ? trimmed : null;
}

function safeChannels(value: unknown): value is SharingChannel[] {
	if (!Array.isArray(value)) return false;
	const ids = new Set<string>();
	for (const channel of value) {
		if (!isSharingChannel(channel) || !/^[a-f0-9]{32}$/.test(channel.id) || ids.has(channel.id)) return false;
		if (channel.state === "unavailable" ? channel.label !== "Unavailable" || channel.revision !== 0
			: channel.revision === 0 || normalizedLabel(channel.label) !== channel.label) return false;
		ids.add(channel.id);
	}
	return true;
}

export function createPictureChannels(native: Native = invoke) {
	async function command(name: string, args: Record<string, unknown>): Promise<Result> {
		try {
			const channels = await native(name, args);
			if (typeof args.id === "string") invalidatePictureChannel(args.id);
			if (safeChannels(channels)) return { ok: true, channels };
		} catch (error) {
			if (error === "stale" && typeof args.id === "string") invalidatePictureChannel(args.id);
			for (const code of errors) {
				if (error === code) return { ok: false, error: code };
			}
		}
		return { ok: false, error: "unavailable" };
	}

	async function saveLabel(name: string, label: string, args: Record<string, unknown>): Promise<Result> {
		const trimmed = normalizedLabel(label);
		if (trimmed === null) return { ok: false, error: "invalidLabel" };
		return command(name, { ...args, label: trimmed });
	}

	return {
		list: () => command("list_picture_channels", {}),
		add: (label: string, url: string) => saveLabel("add_picture_channel", label, { url }),
		/** Opens Discord in the browser and settles when the user is done there, or after five minutes. */
		connect: (label: string, locale: "en" | "es") => saveLabel("connect_picture_channel", label, { locale }),
		rename: ({ id, revision }: ChannelVersion, label: string) => saveLabel("rename_picture_channel", label, { id, revision }),
		replace: ({ id, revision }: ChannelVersion, url: string) => command("replace_picture_channel", { id, revision, url }),
		remove: ({ id, revision }: ChannelVersion) => command("remove_picture_channel", { id, revision }),
	};
}

export const pictureChannels = createPictureChannels();
