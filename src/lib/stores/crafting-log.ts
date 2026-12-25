/**
 * Crafting log store - manages crafting session history with persistence.
 * Sessions are stored in reverse-chronological order.
 */

import { writable, get, readonly } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { generateId } from "$lib/utils/id";
import { clampSavedInt } from "$lib/utils/quantity";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { createOwedWrite } from "$lib/services/owed-write";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { renamedRecipeId } from "$lib/services/recipe-renames";
import {
	checkedSessionSum,
	isAdditionalOutputs,
	isRecipeClock,
	isRecipeTiming,
	type CraftExtras,
	type RecipeClock,
	type RecipeTiming,
} from "$lib/models/session-sharing";

const GUARD_KEY = "crafting-log";

export interface CraftingSession extends CraftExtras {
	id: string;
	timestamp: string;
	recipeId: string;
	recipeName: string;
	category: string;
	mastery: number;
	crafted: number;
	yielded: number;
	canCraft: number;
	silverEarned?: number;
	timing?: RecipeTiming;
}

/** Check the persisted sharing fields without resolving any recipe or item catalog. */
export function validateCraftingSharingFields(sessions: readonly CraftingSession[]): void {
	const ids = new Set<string>();
	const timers = new Map<string, {
		recipeId: string;
		category: string;
		final: RecipeTiming["final"];
		rows: number;
		yielded: number;
		extras: Map<string, number>;
	}>();
	for (const session of sessions) {
		if (ids.has(session.id)) throw new TypeError("Duplicate crafting entry ID");
		ids.add(session.id);
		const { timing, additionalOutputs } = session;
		if (additionalOutputs !== undefined && !isAdditionalOutputs(additionalOutputs)) {
			throw new TypeError("Invalid crafting outputs");
		}
		if (timing === undefined) continue;
		if (!isRecipeTiming(timing) || !isRecipeClock({
			category: session.category, recipeId: session.recipeId, timerId: timing.timerId, mixed: false,
		})) {
			throw new TypeError("Invalid craft timer");
		}
		const { timerId, final } = timing;
		const timer = timers.get(timerId) ?? {
			recipeId: session.recipeId, category: session.category, final, rows: 0, yielded: 0, extras: new Map<string, number>(),
		};
		if (timer.recipeId !== session.recipeId || timer.category !== session.category
			|| timer.final?.elapsedMs !== final?.elapsedMs || timer.final?.originalRows !== final?.originalRows
			|| timer.final?.originalYield !== final?.originalYield) {
			throw new TypeError("Inconsistent craft timer membership");
		}
		timer.rows += 1;
		timer.yielded = checkedSessionSum([timer.yielded, session.yielded]);
		for (const output of additionalOutputs ?? []) {
			timer.extras.set(output.itemId, checkedSessionSum([timer.extras.get(output.itemId) ?? 0, output.count]));
		}
		timers.set(timerId, timer);
	}
	for (const { final, rows, yielded } of timers.values()) {
		// Deletions can leave a strict subset of the original timer rows.
		if (final && (rows > final.originalRows || yielded > final.originalYield
			|| (rows === final.originalRows && yielded !== final.originalYield))) {
			throw new TypeError("Invalid recorded craft timer totals");
		}
	}
}

type CraftLogChange = { timerId?: string };
export interface PendingCraftSharing {
	entries: ReadonlyMap<string, CraftLogChange>;
	timers: ReadonlySet<string>;
}

const pendingSharing = writable<PendingCraftSharing>({ entries: new Map(), timers: new Set() });
export const pendingCraftSharingStore = readonly(pendingSharing);
interface CraftFinalization {
	clock: RecipeClock;
	final: NonNullable<RecipeTiming["final"]>;
	memberIds: ReadonlySet<string>;
}
const finalizations = new Map<string, CraftFinalization>();

const log = writable<CraftingSession[]>([]);
let logRevision = 0;
let writtenRevision = 0;

function replaceLog(sessions: CraftingSession[]): void {
	logRevision++;
	log.set(sessions);
}

/** Persisted crafting session history. Replacing it resets any pending timing from the previous history. */
export const craftingLogStore = {
	subscribe: log.subscribe,
	set(sessions: CraftingSession[]) {
		finalizations.clear();
		replaceLog(sessions);
		pendingSharing.set({ entries: new Map(), timers: new Set() });
	},
	update(change: (sessions: CraftingSession[]) => CraftingSession[]) {
		replaceLog(change(get(log)));
	},
};
export const craftingLogLoadingStore = writable<boolean>(true);

/** Load crafting log from disk via Tauri command */
export function loadCraftingLog(): Promise<void> {
	return readCraftingLog(false);
}

async function readCraftingLog(recovering: boolean): Promise<void> {
	craftingLogLoadingStore.set(true);
	try {
		const sessions = await loadFile<CraftingSession[]>("crafting-log", "load_crafting_log");
		validateCraftingSharingFields(sessions);
		// An entry of a removed recipe row points at the kept one; the name it was saved with stays.
		const loaded = sessions.map((s) => ({ ...s, recipeId: renamedRecipeId(s.recipeId) }));
		if (!recovering) {
			craftingLogStore.set(loaded);
			allowSaves(GUARD_KEY);
			return;
		}
		// Another recovery or a clear may have finished while the read was in progress.
		if (!savesBlocked(GUARD_KEY)) return;
		const buffered = get(log);
		replaceLog([...buffered, ...loaded]);
		allowSaves(GUARD_KEY);
		if (buffered.length > 0) await saveCraftingLog();
	} catch (error) {
		console.error("Failed to load crafting log:", error);
		if (!recovering) craftingLogStore.set([]);
		if (recovering && !savesBlocked(GUARD_KEY)) return;
		blockSaves(GUARD_KEY);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_crafting_log() }), "error", 10000);
	} finally {
		craftingLogLoadingStore.set(false);
	}
}

export const CRAFTING_LOG_PENDING_KEY = "crafting-log";

const saveCraftingLog = createOwedWrite(CRAFTING_LOG_PENDING_KEY, async () => {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(GUARD_KEY)) return;
	const finishing = [...finalizations.values()];
	// A member must be on disk before we attach the frozen duration.
	if (finishing.length && writtenRevision !== logRevision) await writeCraftingLog();
	applyCraftFinalizations(finishing);
	if (writtenRevision !== logRevision) await writeCraftingLog();
});

async function writeCraftingLog(): Promise<void> {
	const sessions = get(log);
	const revision = logRevision;
	const written = get(pendingSharing).entries;
	validateCraftingSharingFields(sessions);
	await invoke("save_crafting_log", { sessions });
	writtenRevision = revision;
	pendingSharing.update((state) => {
		const entries = new Map(state.entries);
		for (const [id, change] of written) {
			// A later edit to the same entry is still owed.
			if (entries.get(id) === change) entries.delete(id);
		}
		return { ...state, entries };
	});
}

function trackCraftChanges(changed: readonly CraftingSession[]): void {
	pendingSharing.update((state) => {
		const entries = new Map(state.entries);
		for (const row of changed) entries.set(row.id, { timerId: row.timing?.timerId });
		return { ...state, entries };
	});
}

function updateFinalizingTimers(): void {
	pendingSharing.update((state) => ({ ...state, timers: new Set(finalizations.keys()) }));
}

function applyCraftFinalizations(finishing: readonly CraftFinalization[]): void {
	const changed: CraftingSession[] = [];
	const activeFinals = new Set(finishing.filter((timer) => finalizations.get(timer.clock.timerId) === timer));
	if (activeFinals.size === 0) return;
	const sessions = get(log).map((row) => {
		const finishingTimer = row.timing && finalizations.get(row.timing.timerId);
		if (!finishingTimer || !activeFinals.has(finishingTimer) || !finishingTimer.memberIds.has(row.id)) return row;
		const { clock, final } = finishingTimer;
		if (row.category !== clock.category || row.recipeId !== clock.recipeId) return row;
		const updated = { ...row, timing: { timerId: clock.timerId, final } };
		changed.push(updated);
		return updated;
	});
	if (changed.length) {
		trackCraftChanges(changed);
		replaceLog(sessions);
	}
	for (const { clock } of activeFinals) finalizations.delete(clock.timerId);
	updateFinalizingTimers();
}

export function finalizeCraftingTimer(
	clock: RecipeClock,
	elapsedMs: number,
	members: readonly { logId: string; yielded: number }[],
): void {
	if (clock.mixed || members.length === 0 || finalizations.has(clock.timerId)) return;
	finalizations.set(clock.timerId, {
		clock,
		final: {
			elapsedMs,
			originalRows: members.length,
			originalYield: checkedSessionSum(members.map(({ yielded }) => yielded)),
		},
		memberIds: new Set(members.map(({ logId }) => logId)),
	});
	updateFinalizingTimers();
	void saveCraftingLog();
}

/** Retry the existing owed log write, including any queued timer finalization. */
export function retryCraftingLogSave(): Promise<boolean> {
	if (savesBlocked(GUARD_KEY)) return Promise.resolve(false);
	const { entries, timers } = get(pendingSharing);
	return entries.size || timers.size ? saveCraftingLog() : Promise.resolve(true);
}

/**
 * The craft log screen opened. The store already holds the log: startup loads it
 * and this window is the only one that writes the file, so reading it again could
 * only lose a craft that is not on disk yet. The one case left is a file that
 * could not be read: try again, and keep the crafts logged since.
 */
export function openCraftingLog(): Promise<void> {
	return savesBlocked(GUARD_KEY) ? readCraftingLog(true) : Promise.resolve();
}

/** Add a new crafting session and persist to disk. Returns the new row's id. */
export function addCraftingSession(
	recipeId: string,
	recipeName: string,
	category: string,
	mastery: number,
	crafted: number,
	yielded: number,
	canCraft: number,
	/** Estimated market silver of the craft, whole and >= 1; absent when the craft had no price. */
	silverEarned?: number,
	sharing?: CraftExtras & { timing?: RecipeTiming },
): string {
	const session: CraftingSession = {
		id: generateId(),
		timestamp: new Date().toISOString(),
		recipeId,
		recipeName,
		category,
		// Saved as i32: whole numbers in range.
		mastery: clampSavedInt(mastery),
		crafted: clampSavedInt(crafted),
		yielded: clampSavedInt(yielded),
		canCraft: clampSavedInt(canCraft),
	};
	// Not clampSavedInt: that stops at i32, and silver goes far past it (Rust stores i64).
	// No price means the field is absent, never 0.
	if (typeof silverEarned === "number" && Number.isFinite(silverEarned) && silverEarned >= 1) {
		session.silverEarned = Math.min(Math.round(silverEarned), Number.MAX_SAFE_INTEGER);
	}

	if (sharing?.additionalOutputs !== undefined) {
		if (!isAdditionalOutputs(sharing.additionalOutputs)) throw new TypeError("Invalid crafting outputs");
		session.additionalOutputs = sharing.additionalOutputs.map((output) => ({ ...output }));
	}
	if (sharing?.timing !== undefined) {
		session.timing = { ...sharing.timing };
		validateCraftingSharingFields([session, ...get(log).filter((row) => row.timing?.timerId === session.timing?.timerId)]);
	}
	trackCraftChanges([session]);
	craftingLogStore.update((log) => [session, ...log]);
	saveCraftingLog();
	return session.id;
}

/** Delete a crafting session by ID */
export function deleteCraftingSession(id: string): void {
	trackCraftChanges(get(log).filter((row) => row.id === id));
	craftingLogStore.update((log) => log.filter((s) => s.id !== id));
	saveCraftingLog();
}

/** Clear all crafting sessions */
export function clearCraftingLog(): void {
	craftingLogStore.set([]);
	saveCraftingLog();
}

/** Get aggregate stats from the crafting log */
export function getCraftingStats(): {
	totalSessions: number;
	totalCrafted: number;
	totalYielded: number;
	avgYieldRate: number;
} {
	const sessions = get(craftingLogStore);

	if (sessions.length === 0) {
		return {
			totalSessions: 0,
			totalCrafted: 0,
			totalYielded: 0,
			avgYieldRate: 0,
		};
	}

	const totalSessions = sessions.length;
	const totalCrafted = sessions.reduce((sum, s) => sum + s.crafted, 0);
	const totalYielded = sessions.reduce((sum, s) => sum + s.yielded, 0);
	// Workshop crafts have no procs (yield always equals crafted), so they would only pull the
	// average toward 1.00x: furniture sessions are left out of it (owner, 2026-12-13).
	const yieldSessions = sessions.filter((s) => s.category.toLowerCase() !== "furniture");
	const rateCrafted = yieldSessions.reduce((sum, s) => sum + s.crafted, 0);
	const rateYielded = yieldSessions.reduce((sum, s) => sum + s.yielded, 0);
	const avgYieldRate = rateCrafted > 0 ? rateYielded / rateCrafted : 0;

	return {
		totalSessions,
		totalCrafted,
		totalYielded,
		avgYieldRate,
	};
}
