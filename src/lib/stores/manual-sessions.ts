import { invoke } from "@tauri-apps/api/core";
import { get, writable } from "svelte/store";
import {
	checkedSessionSum, isFishingFile, isGatheringFile,
	type FishCatch, type FishingDraft, type FishingEntry, type GatheringDraft,
	type GatheringEntry, type RecordedOutput, type RecordingCheckpoint,
} from "$lib/models/session-sharing";
import type { FishingFish } from "$lib/models/fishing";
import { m } from "$lib/paraglide/messages";
import { loadFile } from "$lib/services/disk-wait";
import type { ItemIndex } from "$lib/services/item-usage";
import { allowSaves, blockSaves, savesBlocked } from "$lib/services/load-guard";
import { createOwedWrite } from "$lib/services/owed-write";
import { captureBeforePendingSaveFlush, discardPendingSaves } from "$lib/services/pending-saves";
import { pendingSaveLabel } from "$lib/services/save-failure";
import { invalidateSessionPictures } from "$lib/services/session-picture-invalidation";
import { generateId } from "$lib/utils/id";
import { fishingDataStore } from "./fishing";
import { itemIndexStore } from "./item-info";
import { showToast } from "./toast";

type SessionEntry = { id: string; elapsedMs?: number };
type SessionDraft = SessionEntry & RecordingCheckpoint;
type SessionFile<Draft, Entry> = { version: 1; draft: Draft | null; history: Entry[] };
type SessionWriteState = "idle" | "saving" | "failed";
type ManualActivity = "fishing" | "gathering";
const CHECKPOINT_INTERVAL_MS = 60_000;

export interface ManualSessionOptions<Draft, Entry> {
	/** Atomically persist this snapshot. The final entry keeps its ID during retries. */
	commit: (file: SessionFile<Draft, Entry>, entryId: string) => Promise<void>;
	persistence?: { key: string; load: () => Promise<unknown> };
	monotonicNow?: () => number;
	wallNow?: () => number;
	makeId?: () => string;
}

function isQuantity(count: number): boolean {
	return Number.isSafeInteger(count) && count > 0;
}

/** Freeze JSON history once so checkpoint IPC can share the trusted entries. */
function freezeHistoryValue<T>(value: T): T {
	if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) freezeHistoryValue(child);
		Object.freeze(value);
	}
	return value;
}

/** Both editors keep the first recorded name and position for an existing identity. */
function quantityEditor<Row extends { count: number }, Key>(keyOf: (row: Row) => Key) {
	function edit(rows: Row[], key: Key, count: number | null, add?: Row): Row[] {
		const at = rows.findIndex((row) => keyOf(row) === key);
		if (count === null) return at < 0 ? rows : rows.filter((_, index) => index !== at);
		if (!isQuantity(count)) return rows;
		try {
			const total = add && at >= 0 ? checkedSessionSum([rows[at].count, count]) : count;
			const next = rows.slice();
			if (at >= 0) next[at] = { ...rows[at], count: total };
			else if (add) next.push(add);
			else return rows;
			checkedSessionSum(next.map((row) => row.count));
			return next;
		} catch (error) {
			if (error instanceof RangeError) return rows;
			throw error;
		}
	}
	return {
		add: (rows: Row[], row: Row) => edit(rows, keyOf(row), row.count, row),
		set: (rows: Row[], key: Key, count: number) => edit(rows, key, count),
		remove: (rows: Row[], key: Key) => edit(rows, key, null),
	};
}

function createManualSession<Draft extends SessionDraft, Entry extends SessionEntry>(
	activity: ManualActivity,
	options: ManualSessionOptions<Draft, Entry>,
	validFile: (value: unknown) => value is SessionFile<Draft, Entry>,
	toEntry: (draft: Draft) => Entry,
) {
	const now = options.monotonicNow ?? (() => performance.now());
	const wallNow = options.wallNow ?? Date.now;
	const makeId = options.makeId ?? generateId;
	const disk = options.persistence;
	let draft: Draft | null = null;
	let lastPublishedDraft: Draft | null = null;
	let visibleDraft: Draft | null = null;
	let history: Entry[] = freezeHistoryValue([]);
	let startedAt = 0;
	let checkpointTimer: ReturnType<typeof setInterval> | undefined;
	let removeFlushCapture: (() => void) | undefined;
	let initialized = !disk;
	let watching = false;
	let loading: Promise<void> | undefined;
	let generation = 0;
	let revision = 0;
	let savedRevision = 0;
	let writeState: SessionWriteState = "idle";
	type Transaction = { id: string; history: Entry[]; removeDraft: boolean };
	let writing: { transaction: Transaction; done: Promise<boolean> } | null = null;
	let pending: Transaction | null = null;
	const state = writable<{ draft: Draft | null; history: readonly Entry[]; write: SessionWriteState }>({
		draft: null, history, write: "idle",
	});

	function publish(write = writeState) {
		writeState = write;
		if (draft !== lastPublishedDraft) {
			lastPublishedDraft = draft;
			visibleDraft = structuredClone(draft);
		}
		state.set({ draft: visibleDraft, history, write });
	}

	function elapsedMs(): number | undefined {
		if (draft?.state !== "running") return draft?.elapsedMs;
		return checkedSessionSum([draft.elapsedMs ?? 0, Math.max(0, Math.floor(now() - startedAt))]);
	}

	function checkpoint(historySnapshot = history): SessionFile<Draft, Entry> {
		const active = draft?.state === "running"
			? { ...draft, elapsedMs: elapsedMs(), checkpointAtMs: wallNow() }
			: draft;
		return { version: 1, draft: active, history: historySnapshot };
	}

	function canChange() {
		return initialized && (!disk || !savesBlocked(disk.key));
	}

	async function writeSnapshot(): Promise<void> {
		if (!canChange() || revision === savedRevision) return;
		const epoch = generation;
		const writtenRevision = revision;
		const transaction = pending;
		const entryId = transaction?.id ?? draft?.id ?? "";
		const file = transaction?.removeDraft
			? { version: 1 as const, draft: null, history: transaction.history }
			: checkpoint(transaction?.history);
		publish("saving");
		try {
			await options.commit(disk ? file : structuredClone(file), entryId);
		} catch (error) {
			if (epoch === generation) publish("failed");
			throw error;
		}
		if (epoch !== generation) return;
		savedRevision = writtenRevision;
		if (transaction) {
			history = transaction.history;
			if (transaction.removeDraft) draft = null;
			pending = null;
			if (!transaction.removeDraft) invalidateSessionPictures([activity], transaction.id);
		}
		publish("idle");
	}

	const writeOwed = disk && createOwedWrite(disk.key, writeSnapshot);

	function captureRunning(queue: boolean) {
		if (draft?.state !== "running" || !writeOwed) return;
		revision++;
		if (queue) writeOwed.queue();
		else void writeOwed();
	}

	function stopCheckpointing() {
		clearInterval(checkpointTimer);
		checkpointTimer = undefined;
		removeFlushCapture?.();
		removeFlushCapture = undefined;
	}

	function syncCheckpointing() {
		if (!watching || !disk || draft?.state !== "running") stopCheckpointing();
		else if (checkpointTimer === undefined) {
			checkpointTimer = setInterval(() => captureRunning(false), CHECKPOINT_INTERVAL_MS);
			removeFlushCapture = captureBeforePendingSaveFlush(disk.key, () => captureRunning(true));
		}
	}

	function changed() {
		revision++;
		syncCheckpointing();
		publish();
		void writeOwed?.();
	}

	function edit(update: (value: Draft) => Draft): boolean {
		if (!canChange() || !draft || pending?.removeDraft) return false;
		const next = update(draft);
		if (next === draft || !validFile({ version: 1, draft: next, history: [] })) return false;
		draft = next;
		changed();
		return true;
	}

	function begin(setup: (id: string, timestamp: number) => Draft): boolean {
		if (!canChange() || draft || pending?.removeDraft) return false;
		const id = makeId();
		if (history.some((entry) => entry.id === id)) return false;
		const next = setup(id, wallNow());
		if (!validFile({ version: 1, draft: next, history: [] })) return false;
		startedAt = now();
		draft = next;
		changed();
		return true;
	}

	function freeze(target: "paused" | "review"): boolean {
		const elapsed = elapsedMs();
		return edit((value) => {
			if (value.state === target || value.state === "review") return value;
			return { ...value, state: target, elapsedMs: elapsed, checkpointAtMs: wallNow() };
		});
	}

	function resume(): boolean {
		return edit((value) => {
			if (value.state === "running" || value.elapsedMs === undefined) return value;
			const next = { ...value, state: "running" as const, checkpointAtMs: wallNow() };
			startedAt = now();
			return next;
		});
	}

	function writeTransaction(): Promise<boolean> {
		const transaction = pending;
		if (!transaction || !canChange()) return Promise.resolve(false);
		if (writing?.transaction === transaction) return writing.done;
		const epoch = generation;
		let settle: (worked: boolean) => void = () => undefined;
		const done = new Promise<boolean>((resolve) => { settle = resolve; });
		writing = { transaction, done };
		publish("saving");
		if (epoch !== generation) {
			settle(false);
			return done;
		}
		const attempt = writeOwed ? writeOwed() : writeSnapshot().catch(() => undefined);
		void attempt.then(() => {
			if (writing?.done === done) writing = null;
			settle(epoch === generation && pending !== transaction);
		});
		return done;
	}

	function save(): Promise<boolean> {
		if (!canChange()) return Promise.resolve(false);
		if (!pending) {
			if (draft?.state !== "review") return Promise.resolve(false);
			const entry = toEntry(draft);
			if (!validFile({ version: 1, draft: null, history: [entry] })) return Promise.resolve(false);
			pending = { id: draft.id, history: freezeHistoryValue([entry, ...history]), removeDraft: true };
			revision++;
		}
		return pending.removeDraft ? writeTransaction() : Promise.resolve(false);
	}

	function restore(value: SessionFile<Draft, Entry>) {
		const restored = structuredClone(value);
		draft = restored.draft;
		history = freezeHistoryValue(restored.history);
		if (draft?.state === "running") draft.state = "paused";
		syncCheckpointing();
		publish("idle");
	}

	function init(): Promise<void> {
		watching = true;
		syncCheckpointing();
		if (!disk || initialized) return Promise.resolve();
		if (loading) return loading;
		const epoch = generation;
		const attempt = Promise.resolve().then(disk.load).then((value) => {
			if (epoch !== generation) return;
			if (!validFile(value)) throw new TypeError("Invalid manual session file");
			allowSaves(disk.key);
			initialized = true;
			restore(value);
			if (draft) showToast(m.toast_manual_session_recovered({ label: pendingSaveLabel(disk.key) }), "info", 10_000);
		}).catch((error) => {
			if (epoch !== generation) return;
			blockSaves(disk.key);
			console.error(`Failed to load ${disk.key}:`, error);
			showToast(m.toast_manual_session_load_failed({ label: pendingSaveLabel(disk.key) }), "error", 10_000);
		}).finally(() => { if (loading === attempt) loading = undefined; });
		loading = attempt;
		return attempt;
	}

	return {
		subscribe: state.subscribe, begin, edit, checkpoint: () => structuredClone(checkpoint()), elapsedMs,
		pause: () => freeze("paused"),
		stop: () => freeze("review"),
		resume,
		save,
		retry(): Promise<boolean> {
			if (pending) return writeTransaction();
			if (writeState === "failed" && writeOwed) return writeOwed();
			if (disk && savesBlocked(disk.key)) return init().then(canChange);
			return Promise.resolve(false);
		},
		discard(confirmed: boolean): boolean {
			if (confirmed !== true || !canChange() || !draft || pending?.removeDraft) return false;
			draft = null;
			changed();
			return true;
		},
		deleteHistory(id: string, confirmed: boolean): Promise<boolean> {
			if (confirmed !== true || !canChange() || pending || !history.some((entry) => entry.id === id)) return Promise.resolve(false);
			pending = {
				id, history: freezeHistoryValue(history.filter((entry) => entry.id !== id)), removeDraft: false,
			};
			revision++;
			invalidateSessionPictures([activity], id);
			return writeTransaction();
		},
		restore(value: unknown, replaceDraft = false): boolean {
			if (disk || pending || (draft && !replaceDraft) || !validFile(value)) return false;
			restore(value);
			return true;
		},
		init,
		cleanup() {
			watching = false;
			stopCheckpointing();
			if (!initialized) {
				generation++;
				loading = undefined;
			}
		},
		resetAfterClear() {
			generation++;
			if (disk) {
				discardPendingSaves((key) => key === disk.key);
				allowSaves(disk.key);
			}
			initialized = true;
			savedRevision = revision;
			pending = writing = null;
			draft = null;
			history = freezeHistoryValue([]);
			stopCheckpointing();
			invalidateSessionPictures([activity]);
			publish("idle");
		},
	};
}

const fishQuantities = quantityEditor((row: FishCatch) => row.fishId);
const gatheringQuantities = quantityEditor((row: RecordedOutput) => row.itemId);

type FishingOptions = ManualSessionOptions<FishingDraft, FishingEntry> & {
	fishById?: (id: number) => FishingFish | undefined;
};

export function createFishingSessionStore(options: FishingOptions) {
	const fishById = options.fishById ?? ((id) => get(fishingDataStore)?.fishById.get(id));
	const { begin, edit, ...session } = createManualSession("fishing", options, isFishingFile, (draft): FishingEntry => ({
		id: draft.id, startedAtMs: draft.startedAtMs, endedAtMs: draft.checkpointAtMs,
		elapsedMs: draft.elapsedMs, catches: draft.catches,
		...(draft.zone === undefined ? {} : { zone: draft.zone }),
		...(draft.silverReceived === undefined ? {} : { silverReceived: draft.silverReceived }),
	}));
	function editCatches(update: (rows: FishCatch[]) => FishCatch[]) {
		return edit((draft) => {
			const catches = update(draft.catches);
			return catches === draft.catches ? draft : { ...draft, catches };
		});
	}
	return {
		...session,
		start: () => begin((id, timestamp) => ({
			id, startedAtMs: timestamp, checkpointAtMs: timestamp, elapsedMs: 0, state: "running", catches: [],
		})),
		addCatch(fishId: number | null, count: number): boolean {
			return editCatches((rows) => {
				const name = rows.find((row) => row.fishId === fishId)?.name
					?? (fishId === null ? "Other fish" : fishById(fishId)?.en);
				return name === undefined ? rows : fishQuantities.add(rows, { fishId, name, count });
			});
		},
		setCatchCount: (fishId: number | null, count: number) => editCatches((rows) => fishQuantities.set(rows, fishId, count)),
		removeCatch: (fishId: number | null) => editCatches((rows) => fishQuantities.remove(rows, fishId)),
		setZone: (zone: FishingDraft["zone"]) => edit((draft) => ({
			...draft, zone: zone && { key: zone.key, name: zone.name },
		})),
		setSilverReceived: (silverReceived: FishingDraft["silverReceived"]) => edit((draft) => ({ ...draft, silverReceived })),
	};
}

type GatheringOptions = ManualSessionOptions<GatheringDraft, GatheringEntry> & {
	itemIndex?: () => ItemIndex | null;
};

export function createGatheringSessionStore(options: GatheringOptions) {
	const itemIndex = options.itemIndex ?? (() => get(itemIndexStore));
	const { begin, edit, ...session } = createManualSession("gathering", options, isGatheringFile, (draft): GatheringEntry => ({
		id: draft.id, items: draft.items, ...(draft.elapsedMs === undefined ? {} : { elapsedMs: draft.elapsedMs }),
	}));
	function editItems(update: (rows: RecordedOutput[]) => RecordedOutput[]) {
		return edit((draft) => {
			const items = update(draft.items);
			return items === draft.items ? draft : { ...draft, items };
		});
	}
	return {
		...session,
		start: (timed = true) => begin((id, timestamp) => ({
			id, checkpointAtMs: timestamp, items: [],
			...(timed ? { elapsedMs: 0, state: "running" } : { state: "review" }),
		})),
		addItem(itemId: string, count: number): boolean {
			return editItems((rows) => {
				const existing = rows.find((row) => row.itemId === itemId);
				const item = itemIndex()?.usage.get(itemId);
				const name = existing?.name ?? (!item?.isGroup ? item?.name : undefined);
				return name === undefined ? rows : gatheringQuantities.add(rows, { itemId, name, count });
			});
		},
		setItemCount: (itemId: string, count: number) => editItems((rows) => gatheringQuantities.set(rows, itemId, count)),
		removeItem: (itemId: string) => editItems((rows) => gatheringQuantities.remove(rows, itemId)),
	};
}

export const fishingSessionStore = createFishingSessionStore({
	persistence: { key: "fishing-sessions", load: () => loadFile("fishing-sessions", "load_fishing_sessions") },
	commit: (data) => invoke("save_fishing_sessions", { data }),
});
export const gatheringSessionStore = createGatheringSessionStore({
	persistence: { key: "gathering-sessions", load: () => loadFile("gathering-sessions", "load_gathering_sessions") },
	commit: (data) => invoke("save_gathering_sessions", { data }),
});

export async function initManualSessions(): Promise<void> {
	await Promise.all([fishingSessionStore.init(), gatheringSessionStore.init()]);
}

export function cleanupManualSessions(): void {
	fishingSessionStore.cleanup();
	gatheringSessionStore.cleanup();
}
