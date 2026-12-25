import type { DiscordLocale } from "./discord.js";
import type { RecipeCategory } from "./recipe.js";

export type CraftKind = RecipeCategory;
export type RecipeKey = { category: CraftKind; recipeId: string };
export type RecipeClock = RecipeKey & { timerId: string; mixed: boolean };
export type RecordedOutput = { itemId: string; name: string; count: number };
export type CraftExtras = { additionalOutputs?: RecordedOutput[] };
export type RecipeTiming = {
	timerId: string;
	final?: { elapsedMs: number; originalRows: number; originalYield: number };
};

export type RecordingState = "running" | "paused" | "review";
/** Wall-clock timestamp of the last checkpoint. The saved elapsedMs is the active time at that point. */
export type RecordingCheckpoint = { state: RecordingState; checkpointAtMs: number };
export type GatheringEntry = { id: string; elapsedMs?: number; items: RecordedOutput[] };
export type GatheringDraft = GatheringEntry & RecordingCheckpoint;
export type GatheringFile = { version: 1; draft: GatheringDraft | null; history: GatheringEntry[] };

export type FishCatch = { fishId: number | null; name: string; count: number };
export type FishingResult = {
	id: string;
	startedAtMs: number;
	elapsedMs: number;
	catches: FishCatch[];
	zone?: { key: string; name: string };
	silverReceived?: number;
};
export type FishingDraft = FishingResult & RecordingCheckpoint;
export type FishingEntry = FishingResult & { endedAtMs: number };
export type FishingFile = { version: 1; draft: FishingDraft | null; history: FishingEntry[] };

export type PictureSource =
	| ({ kind: "recipe" } & RecipeKey)
	| ({ kind: "craft"; entryId: string } & RecipeKey)
	| ({ kind: "timedRecipe"; timerId: string } & RecipeKey)
	| { kind: "gathering" | "fishing" | "grinding" | "hunting" | "barter"; entryId: string };

/** A temporary correction referring to a catalog item. Names are resolved separately. */
export type PreviewItem = { itemId: string; count: number };
export type PictureRequest = {
	source: PictureSource;
	locale: DiscordLocale;
	includeLocation: boolean;
	includeSilver: boolean;
	previewItems?: PreviewItem[];
};
export type PicturePreview = {
	previewId: string;
	description: string;
	png: Uint8Array;
	expiresAtMs: number;
};
/** Ordinary JSON serializes Rust's Vec<u8> as an array. */
export type PicturePreviewWire = Omit<PicturePreview, "png"> & { png: number[] };
export type SharingChannel = {
	id: string;
	label: string;
	revision: number;
	state: "ready" | "unavailable" | "cooldown";
	retryAtMs?: number;
};
export type SendChoice = { previewId: string; channelId: string; revision: number };
/** One-use handle issued for the selected preview and channel revision. */
export type SendAuthorization = { ticket: string; label: string; expiresAtMs: number };
export type PictureOutcome = "saved" | "cancelled" | "sent" | "stale" | "invalid"
	| "unavailable" | "cooldown" | "offline" | "rejected" | "unconfirmed" | "saveFailed";

const craftKinds = ["cooking", "alchemy", "draughts", "processing", "furniture"];
const states = ["running", "paused", "review"];
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fields(value: Record<string, unknown>, ...allowed: string[]): boolean {
	return Object.keys(value).every((key) => allowed.includes(key));
}

function nonBlank(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function safeInteger(value: unknown, min = 0): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

export function checkedSessionSum(values: Iterable<number>): number {
	let total = 0;
	for (const value of values) {
		if (!safeInteger(value) || value > Number.MAX_SAFE_INTEGER - total) {
			throw new RangeError("Invalid or overflowing session total");
		}
		total += value;
	}
	return total;
}

function validList<T>(
	value: unknown,
	valid: (entry: unknown) => entry is T,
	key: (entry: T) => string | number | null,
	count?: (entry: T) => number,
): value is T[] {
	if (!Array.isArray(value)) return false;
	const keys = new Set<string | number | null>();
	let total = 0;
	for (const entry of value) {
		if (!valid(entry)) return false;
		const id = key(entry);
		if (keys.has(id)) return false;
		keys.add(id);
		if (count) {
			const quantity = count(entry);
			if (quantity > Number.MAX_SAFE_INTEGER - total) return false;
			total += quantity;
		}
	}
	return true;
}

function recipeKey(value: Record<string, unknown>): boolean {
	return typeof value.category === "string" && craftKinds.includes(value.category) && nonBlank(value.recipeId);
}

export function isRecipeClock(value: unknown): value is RecipeClock {
	return record(value) && fields(value, "category", "recipeId", "timerId", "mixed")
		&& recipeKey(value) && nonBlank(value.timerId) && typeof value.mixed === "boolean";
}

export function isPictureSource(value: unknown): value is PictureSource {
	if (!record(value)) return false;
	switch (value.kind) {
		case "recipe":
			return fields(value, "kind", "category", "recipeId") && recipeKey(value);
		case "craft":
			return fields(value, "kind", "category", "recipeId", "entryId") && recipeKey(value) && nonBlank(value.entryId);
		case "timedRecipe":
			return fields(value, "kind", "category", "recipeId", "timerId") && recipeKey(value) && nonBlank(value.timerId);
		case "gathering":
		case "fishing":
		case "grinding":
		case "hunting":
		case "barter":
			return fields(value, "kind", "entryId") && nonBlank(value.entryId);
		default:
			return false;
	}
}

function isPreviewItem(value: unknown): value is PreviewItem {
	return record(value) && fields(value, "itemId", "count") && nonBlank(value.itemId) && safeInteger(value.count, 1);
}

export function isPictureRequest(value: unknown): value is PictureRequest {
	return record(value) && fields(value, "source", "locale", "includeLocation", "includeSilver", "previewItems")
		&& isPictureSource(value.source) && (value.locale === "en" || value.locale === "es")
		&& typeof value.includeLocation === "boolean" && typeof value.includeSilver === "boolean"
		&& (value.previewItems === undefined
			|| validList(value.previewItems, isPreviewItem, (item) => item.itemId));
}

export function decodePicturePreview(value: unknown): PicturePreview {
	if (!record(value) || !fields(value, "previewId", "description", "png", "expiresAtMs")
		|| !nonBlank(value.previewId) || !nonBlank(value.description) || !safeInteger(value.expiresAtMs)
		|| !Array.isArray(value.png) || value.png.length === 0 || value.png.length > MAX_PREVIEW_BYTES) {
		throw new TypeError("Invalid picture preview");
	}
	for (const byte of value.png) {
		if (!safeInteger(byte) || byte > 255) throw new TypeError("Invalid picture byte");
	}
	return {
		previewId: value.previewId,
		description: value.description,
		png: Uint8Array.from(value.png),
		expiresAtMs: value.expiresAtMs,
	};
}

export function isSharingChannel(value: unknown): value is SharingChannel {
	return record(value) && fields(value, "id", "label", "revision", "state", "retryAtMs")
		&& nonBlank(value.id) && nonBlank(value.label) && safeInteger(value.revision)
		&& (value.state === "ready" || value.state === "unavailable" || value.state === "cooldown")
		&& (value.retryAtMs === undefined || safeInteger(value.retryAtMs));
}

export function isSendChoice(value: unknown): value is SendChoice {
	return record(value) && fields(value, "previewId", "channelId", "revision")
		&& nonBlank(value.previewId) && nonBlank(value.channelId) && safeInteger(value.revision);
}

export function isSendAuthorization(value: unknown): value is SendAuthorization {
	return record(value) && fields(value, "ticket", "label", "expiresAtMs")
		&& nonBlank(value.ticket) && nonBlank(value.label) && safeInteger(value.expiresAtMs);
}

export function isPictureOutcome(value: unknown): value is PictureOutcome {
	return value === "saved" || value === "cancelled" || value === "sent" || value === "stale"
		|| value === "invalid" || value === "unavailable" || value === "cooldown" || value === "offline" || value === "rejected"
		|| value === "unconfirmed" || value === "saveFailed";
}

function isRecordedOutput(value: unknown): value is RecordedOutput {
	return record(value) && fields(value, "itemId", "name", "count")
		&& nonBlank(value.itemId) && nonBlank(value.name) && safeInteger(value.count, 1);
}

export function isAdditionalOutputs(value: unknown): value is RecordedOutput[] {
	return validList(value, isRecordedOutput, (item) => item.itemId);
}

export function isRecipeTiming(value: unknown): value is RecipeTiming {
	if (!record(value) || !fields(value, "timerId", "final") || !nonBlank(value.timerId)) return false;
	const final = value.final;
	return final === undefined || (record(final) && fields(final, "elapsedMs", "originalRows", "originalYield")
		&& safeInteger(final.elapsedMs) && safeInteger(final.originalRows, 1) && safeInteger(final.originalYield));
}

function isCheckpoint(value: Record<string, unknown>): boolean {
	return typeof value.state === "string" && states.includes(value.state) && safeInteger(value.checkpointAtMs);
}

function gatheringItems(value: Record<string, unknown>): value is Record<string, unknown> & GatheringEntry {
	return nonBlank(value.id) && (value.elapsedMs === undefined || safeInteger(value.elapsedMs))
		&& validList(value.items, isRecordedOutput, (item) => item.itemId, (item) => item.count);
}

function isGatheringEntry(value: unknown): value is GatheringEntry {
	return record(value) && fields(value, "id", "elapsedMs", "items") && gatheringItems(value) && value.items.length > 0;
}

function isGatheringDraft(value: unknown): value is GatheringDraft {
	return record(value) && fields(value, "id", "elapsedMs", "items", "state", "checkpointAtMs")
		&& gatheringItems(value) && isCheckpoint(value)
		&& (value.state === "review" || value.elapsedMs !== undefined);
}

function isFishCatch(value: unknown): value is FishCatch {
	return record(value) && fields(value, "fishId", "name", "count")
		&& (value.fishId === null || safeInteger(value.fishId, 1))
		&& nonBlank(value.name) && safeInteger(value.count, 1);
}

function fishingResult(value: Record<string, unknown>): boolean {
	const zone = value.zone;
	return nonBlank(value.id) && safeInteger(value.startedAtMs) && safeInteger(value.elapsedMs)
		&& validList(value.catches, isFishCatch, (item) => item.fishId, (item) => item.count)
		&& (zone === undefined || (record(zone) && fields(zone, "key", "name") && nonBlank(zone.key) && nonBlank(zone.name)))
		&& (value.silverReceived === undefined || safeInteger(value.silverReceived));
}

function isFishingEntry(value: unknown): value is FishingEntry {
	return record(value) && fields(value, "id", "startedAtMs", "elapsedMs", "catches", "zone", "silverReceived", "endedAtMs")
		&& fishingResult(value) && safeInteger(value.endedAtMs);
}

function isFishingDraft(value: unknown): value is FishingDraft {
	return record(value) && fields(value, "id", "startedAtMs", "elapsedMs", "catches", "zone", "silverReceived", "state", "checkpointAtMs")
		&& fishingResult(value) && isCheckpoint(value);
}

function isSessionFile<Entry extends { id: string }, Draft extends { id: string }>(
	value: unknown,
	isEntry: (entry: unknown) => entry is Entry,
	isDraft: (draft: unknown) => draft is Draft,
): value is { version: 1; draft: Draft | null; history: Entry[] } {
	if (!record(value) || !fields(value, "version", "draft", "history") || value.version !== 1
		|| !validList(value.history, isEntry, (entry) => entry.id)) return false;
	const draft = value.draft;
	return draft === null || (isDraft(draft) && !value.history.some((entry) => entry.id === draft.id));
}

export function isGatheringFile(value: unknown): value is GatheringFile {
	return isSessionFile(value, isGatheringEntry, isGatheringDraft);
}

export function isFishingFile(value: unknown): value is FishingFile {
	return isSessionFile(value, isFishingEntry, isFishingDraft);
}
