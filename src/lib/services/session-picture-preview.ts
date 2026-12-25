import { get, writable } from "svelte/store";
import {
	decodePicturePreview, isPictureRequest, isSendAuthorization, isSharingChannel,
	type PictureOutcome, type PicturePreview, type PictureRequest, type PictureSource,
	type PreviewItem, type SendAuthorization, type SendChoice, type SharingChannel,
} from "$lib/models/session-sharing";
import { craftingLogStore, pendingCraftSharingStore } from "$lib/stores/crafting-log";
import { selectCraftResult } from "./craft-session-result";
import { trackSessionPicture, watchPictureChannels } from "./session-picture-invalidation";

type CraftSource = Extract<PictureSource, { kind: "craft" | "timedRecipe" }>;
type PreviewStatus = "closed" | "idle" | "preparing" | "ready" | "unavailable" | "error";
type PreviewAction = "authorizing" | "saving" | "sending";
type PictureLocale = PictureRequest["locale"];
type DeliveryOutcome = Exclude<PictureOutcome, "saved" | "saveFailed">;
/** Copying never leaves this window, so its results are not part of the native outcome list. */
type CopyOutcome = "copied" | "copyFailed" | "stale" | "unavailable";

export interface PicturePreviewState {
	status: PreviewStatus;
	problem?: "tooLarge" | "logTooLarge" | "missing";
	generation: number;
	request: PictureRequest | null;
	preview: PicturePreview | null;
	channel: SharingChannel | null;
	consent: SendAuthorization | null;
	pendingAction: PreviewAction | null;
	outcome: PictureOutcome | CopyOutcome | null;
	deliveryOutcome: DeliveryOutcome | null;
	sendAttempted: boolean;
}

export interface PicturePreviewDependencies {
	/** Accepts an S1 request and resolves with an S1 JSON-wire preview. */
	prepare(request: PictureRequest, signal: AbortSignal): Promise<unknown>;
	prepareTest?(locale: PictureLocale): Promise<unknown>;
	disposePreview?(previewId: string): void | Promise<void>;
	authorize?(choice: SendChoice, signal: AbortSignal): Promise<unknown>;
	revokeConsent?(ticket: string): void | Promise<void>;
	/** Observe changes to the chosen saved source or recipe catalog while the preview is open. */
	watchSource?(source: PictureSource, invalidate: () => void): () => void;
	/** Tests and alternative main-window integrations can supply the same guarded result projection. */
	craftSource?: {
		read(source: CraftSource): unknown;
		watch(change: () => void): () => void;
	};
	now?: () => number;
}

const MAX_LIFETIME_MS = 5 * 60 * 1000;
const liveCraftSource = {
	read: (source: CraftSource) => selectCraftResult(get(craftingLogStore), source, get(pendingCraftSharingStore)),
	watch(change: () => void) {
		// The initial signature was just read. Skip both synchronous subscription
		// snapshots, which would otherwise re-scan the whole log on open.
		let subscribed = false;
		const changed = () => { if (subscribed) change(); };
		const detachLog = craftingLogStore.subscribe(changed);
		const detachPending = pendingCraftSharingStore.subscribe(changed);
		subscribed = true;
		return () => { detachLog(); detachPending(); };
	},
};

function isCraftSource(source: PictureSource): source is CraftSource {
	return source.kind === "craft" || source.kind === "timedRecipe";
}

function deliveryOutcome(value: unknown, fallback: DeliveryOutcome): DeliveryOutcome {
	switch (value) {
		case "cancelled": case "sent": case "stale": case "invalid": case "unavailable":
		case "offline": case "cooldown": case "rejected": case "unconfirmed":
			return value;
		default:
			return fallback;
	}
}

/** Create one controller in the main window, with native work injected by the caller. */
export function createPicturePreviewController(dependencies: PicturePreviewDependencies) {
	const now = dependencies.now ?? Date.now;
	const craftSource = dependencies.craftSource ?? liveCraftSource;
	let current: PicturePreviewState = {
		status: "closed", generation: 0, request: null, preview: null, channel: null,
		consent: null, pendingAction: null, outcome: null, deliveryOutcome: null, sendAttempted: false,
	};
	const state = writable(current);
	let preparation: AbortController | null = null;
	let authorization: AbortController | null = null;
	let saveAction: AbortController | null = null;
	let sendAction: { ticket: string } | null = null;
	let expiration: ReturnType<typeof setTimeout> | null = null;
	let consentExpiration: ReturnType<typeof setTimeout> | null = null;
	let detachSource: (() => void) | undefined;
	let watchId = 0;
	let testLocale: PictureLocale | null = null;

	function publish(update: Partial<PicturePreviewState>) {
		current = { ...current, ...update };
		state.set(current);
	}

	function release(callback: ((value: string) => void | Promise<void>) | undefined, id: string | undefined) {
		if (callback && id !== undefined) void Promise.resolve().then(() => callback(id)).catch(() => undefined);
	}

	function stopConsentTimer() {
		if (consentExpiration !== null) clearTimeout(consentExpiration);
		consentExpiration = null;
	}

	function reset(request: PictureRequest | null, status: PreviewStatus): number {
		const generation = current.generation + 1;
		const oldPreview = current.preview?.previewId;
		const oldConsent = current.consent?.ticket;
		preparation?.abort();
		authorization?.abort();
		saveAction?.abort();
		preparation = authorization = saveAction = null;
		if (expiration !== null) clearTimeout(expiration);
		expiration = null;
		stopConsentTimer();
		const keepDelivery = status === "idle" && current.sendAttempted;
		publish({ generation, request, status, problem: undefined, preview: null, channel: null, consent: null,
			pendingAction: sendAction ? "sending" : null, outcome: null,
			deliveryOutcome: keepDelivery ? current.deliveryOutcome : null, sendAttempted: keepDelivery });
		release(dependencies.disposePreview, oldPreview);
		release(dependencies.revokeConsent, oldConsent);
		return generation;
	}

	function invalidate() {
		if (current.request) {
			const { source, locale } = current.request;
			reset({ source, locale, includeLocation: false, includeSilver: false }, "idle");
		}
	}

	function close() {
		watchId++;
		detachSource?.();
		detachSource = undefined;
		testLocale = null;
		release(dependencies.revokeConsent, sendAction?.ticket);
		sendAction = null;
		reset(null, "closed");
	}

	function watchSource(source?: PictureSource) {
		const id = ++watchId;
		const changed = () => { if (id === watchId) invalidate(); };
		detachSource?.();
		const detachWatch = source && dependencies.watchSource?.(structuredClone(source), changed);
		let detachCraft: (() => void) | undefined;
		if (source && isCraftSource(source)) {
			let signature = JSON.stringify(craftSource.read(source));
			detachCraft = craftSource.watch(() => {
				const next = JSON.stringify(craftSource.read(source));
				if (next !== signature) {
					signature = next;
					changed();
				}
			});
		}
		const untrack = source && trackSessionPicture(source, close);
		const unwatchChannel = watchPictureChannels((id) => {
			if (current.channel?.id === id && !current.sendAttempted) clearSelection("stale");
		});
		detachSource = () => { untrack?.(); unwatchChannel(); detachWatch?.(); detachCraft?.(); };
	}

	async function prepare(request: PictureRequest | null): Promise<boolean> {
		if (!canPrepare()) return false;
		const generation = reset(request, "preparing");
		if (current.generation !== generation) return false;
		if (request && isCraftSource(request.source) && !craftSource.read(request.source)) {
			publish({ status: "unavailable" });
			return false;
		}
		const task = preparation = new AbortController();
		try {
			const reply = request ? await dependencies.prepare(structuredClone(request), task.signal)
				: testLocale && await dependencies.prepareTest?.(testLocale);
			if (generation !== current.generation || task.signal.aborted) {
				// Do not decode or copy a superseded PNG just to dispose of its handle.
				const id = reply && typeof reply === "object" && "previewId" in reply ? reply.previewId : null;
				if (typeof id === "string" && id.trim() && id.length <= 64 && id !== current.preview?.previewId) {
					release(dependencies.disposePreview, id);
				}
				return false;
			}
			const preview = decodePicturePreview(reply);
			preview.expiresAtMs = Math.min(now() + MAX_LIFETIME_MS, preview.expiresAtMs);
			const remaining = preview.expiresAtMs - now();
			if (remaining <= 0) {
				release(dependencies.disposePreview, preview.previewId);
				publish({ status: "idle" });
				return false;
			}
			expiration = setTimeout(() => {
				if (generation === current.generation) reset(request, "idle");
			}, remaining);
			publish({ status: "ready", preview });
			return true;
		} catch (error) {
			if (generation === current.generation) publish({
				status: "error",
				problem: error === "pictureLogTooLarge" ? "logTooLarge"
					: error === "pictureTooLarge" ? "tooLarge"
					: error === "pictureUnavailable" ? "missing" : undefined,
			});
			return false;
		} finally {
			if (preparation === task) preparation = null;
		}
	}

	function ready(): PicturePreview | null {
		const { preview, request } = current;
		if (!preview) return null;
		if (preview.expiresAtMs <= now()) {
			reset(request, "idle");
			return null;
		}
		if (request && isCraftSource(request.source) && !craftSource.read(request.source)) {
			invalidate();
			return null;
		}
		return preview;
	}

	function clearSelection(outcome: DeliveryOutcome | null = null, channel: SharingChannel | null = null) {
		authorization?.abort();
		authorization = null;
		stopConsentTimer();
		release(dependencies.revokeConsent, current.consent?.ticket);
		publish({ channel, consent: null, deliveryOutcome: outcome, pendingAction: saveAction ? "saving" : null });
	}

	async function selectChannel(channel: SharingChannel | null): Promise<boolean> {
		if (current.sendAttempted || saveAction) return false;
		if (channel === null) {
			clearSelection();
			return true;
		}
		const preview = ready();
		if (!preview) return false;
		const selected = isSharingChannel(channel) ? structuredClone(channel) : null;
		const generation = current.generation;
		clearSelection(null, selected);
		if (!selected || selected.state !== "ready" || !dependencies.authorize
			|| generation !== current.generation || current.channel !== selected) return false;
		const task = authorization = new AbortController();
		publish({ pendingAction: "authorizing" });
		if (task.signal.aborted) return false;
		try {
			const choice = { previewId: preview.previewId, channelId: selected.id, revision: selected.revision };
			const consent = await dependencies.authorize(choice, task.signal);
			if (!isSendAuthorization(consent)) {
				if (authorization === task) clearSelection("unavailable");
				return false;
			}
			if (task.signal.aborted || generation !== current.generation || consent.expiresAtMs <= now()
				|| consent.label !== selected.label
				|| !ready()) {
				release(dependencies.revokeConsent, consent.ticket);
				if (authorization === task) clearSelection("stale");
				return false;
			}
			const expiresAtMs = Math.min(consent.expiresAtMs, preview.expiresAtMs);
			consentExpiration = setTimeout(() => clearSelection("stale"), Math.max(0, expiresAtMs - now()));
			publish({ consent: { ...consent, expiresAtMs }, pendingAction: null });
			return true;
		} catch (error) {
			if (authorization === task) {
				const outcome = deliveryOutcome(error, "unavailable");
				clearSelection(outcome === "sent" || outcome === "unconfirmed" ? "unavailable" : outcome);
			}
			return false;
		} finally {
			if (authorization === task) {
				authorization = null;
				if (current.pendingAction === "authorizing") publish({ pendingAction: null });
			}
		}
	}

	function canPrepare() {
		return !sendAction && !(current.sendAttempted && current.deliveryOutcome === "unconfirmed");
	}

	return {
		subscribe: state.subscribe,
		open(source: PictureSource, locale: PictureLocale): Promise<boolean> {
			const request = { source, locale, includeLocation: false, includeSilver: false };
			if (!canPrepare() || !isPictureRequest(request)) return Promise.resolve(false);
			testLocale = null;
			const selected = structuredClone(request);
			watchSource(selected.source);
			return prepare(selected);
		},
		openTest(locale: PictureLocale): Promise<boolean> {
			if (!canPrepare() || !dependencies.prepareTest) return Promise.resolve(false);
			testLocale = locale;
			watchSource();
			return prepare(null);
		},
		refresh: () => current.request || testLocale ? prepare(current.request) : Promise.resolve(false),
		setOptions(includeLocation: boolean, includeSilver: boolean): Promise<boolean> {
			if (!current.request) return Promise.resolve(false);
			const request = { ...current.request, includeLocation, includeSilver: includeSilver && !current.request.previewItems };
			return isPictureRequest(request) ? prepare(request) : Promise.resolve(false);
		},
		editItems(previewItems?: PreviewItem[]): Promise<boolean> {
			if (!current.request) return Promise.resolve(false);
			// Full-session silver must not be attributed to an item subset.
			const request = { ...current.request, previewItems, includeSilver: previewItems ? false : current.request.includeSilver };
			return isPictureRequest(request) ? prepare(structuredClone(request)) : Promise.resolve(false);
		},
		setLocale(locale: PictureRequest["locale"]): Promise<boolean> {
			if (!current.request || current.request.locale === locale) return Promise.resolve(false);
			const request = { ...current.request, locale };
			return isPictureRequest(request) ? prepare(request) : Promise.resolve(false);
		},
		invalidate,
		close,
		dispose: close,
		selectChannel,
		async send(sendPrepared: (ticket: string) => Promise<unknown>): Promise<DeliveryOutcome> {
			const preview = ready();
			const consent = current.consent;
			if (!preview || !consent || current.sendAttempted || saveAction) return "stale";
			if (consent.expiresAtMs <= now()) {
				clearSelection("stale");
				return "stale";
			}
			const task = sendAction = { ticket: consent.ticket };
			stopConsentTimer();
			publish({ consent: null, pendingAction: "sending", deliveryOutcome: null, sendAttempted: true });
			// A synchronous state subscriber could close or invalidate the preview before IPC.
			if (sendAction !== task || current.preview !== preview) {
				if (sendAction === task) {
					sendAction = null;
					release(dependencies.revokeConsent, task.ticket);
					publish({ pendingAction: null, deliveryOutcome: "stale" });
				}
				return "stale";
			}
			let outcome: DeliveryOutcome;
			try {
				outcome = deliveryOutcome(await sendPrepared(task.ticket), "unconfirmed");
			} catch (error) {
				outcome = deliveryOutcome(error, "unconfirmed");
				if (outcome === "sent") outcome = "unconfirmed";
			}
			if (sendAction === task) {
				sendAction = null;
				publish({ pendingAction: null, deliveryOutcome: outcome });
			}
			return outcome;
		},
		/** `copyPrepared` runs before the first await: a clipboard write must happen inside the click. */
		async copy(copyPrepared: () => Promise<unknown>): Promise<CopyOutcome> {
			if (!ready()) return "stale";
			if (saveAction || authorization || sendAction) return "unavailable";
			const { generation } = current;
			publish({ outcome: null });
			let outcome: CopyOutcome = "copied";
			try {
				await copyPrepared();
			} catch {
				outcome = "copyFailed";
			}
			// The preview was replaced, expired or closed meanwhile. Its new state has its own message.
			if (generation !== current.generation) return "stale";
			publish({ outcome });
			return outcome;
		},
		async save(savePrepared: (previewId: string, signal: AbortSignal) => Promise<unknown>): Promise<PictureOutcome> {
			const preview = ready();
			if (!preview) return "stale";
			if (saveAction || authorization || sendAction) return "unavailable";
			const task = saveAction = new AbortController();
			publish({ pendingAction: "saving", outcome: null });
			if (task.signal.aborted) return "stale";
			let outcome: PictureOutcome;
			try {
				const result = await savePrepared(preview.previewId, task.signal);
				switch (result) {
					case "saved": case "cancelled": case "stale": case "invalid": case "unavailable":
						outcome = result;
						break;
					default:
						outcome = "saveFailed";
				}
			} catch {
				outcome = "saveFailed";
			}
			if (saveAction !== task || task.signal.aborted || !ready()) return "stale";
			saveAction = null;
			publish({ pendingAction: null, outcome });
			return outcome;
		},
	};
}
