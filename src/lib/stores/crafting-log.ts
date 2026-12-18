/**
 * Crafting log store - manages crafting session history with persistence.
 * Sessions are stored in reverse-chronological order.
 */

import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { generateId } from "$lib/utils/id";
import { clampSavedInt } from "$lib/utils/quantity";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { createOwedWrite } from "$lib/services/owed-write";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { renamedRecipeId } from "$lib/services/recipe-renames";

const GUARD_KEY = "crafting-log";

export interface CraftingSession {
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
}

/** Persisted crafting session history */
export const craftingLogStore = writable<CraftingSession[]>([]);
export const craftingLogLoadingStore = writable<boolean>(true);

/** Load crafting log from disk via Tauri command */
export async function loadCraftingLog(): Promise<void> {
	craftingLogLoadingStore.set(true);
	try {
		const sessions = await loadFile<CraftingSession[]>("crafting-log", "load_crafting_log");
		// An entry of a removed recipe row points at the kept one; the name it was saved with stays.
		craftingLogStore.set(sessions.map((s) => ({ ...s, recipeId: renamedRecipeId(s.recipeId) })));
		allowSaves(GUARD_KEY);
	} catch (error) {
		console.error("Failed to load crafting log:", error);
		craftingLogStore.set([]);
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
	await invoke("save_crafting_log", { sessions: get(craftingLogStore) });
});

/**
 * The craft log screen opened. The store already holds the log: startup loads it
 * and this window is the only one that writes the file, so reading it again could
 * only lose a craft that is not on disk yet. The one case left is a file that
 * could not be read: try again, and keep the crafts logged since.
 */
export async function openCraftingLog(): Promise<void> {
	if (!savesBlocked(GUARD_KEY)) return;
	const logged = get(craftingLogStore);
	await loadCraftingLog();
	if (logged.length === 0) return;
	craftingLogStore.update((log) => [...logged, ...log]);
	await saveCraftingLog();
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
	silverEarned?: number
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

	craftingLogStore.update((log) => [session, ...log]);
	saveCraftingLog();
	return session.id;
}

/** Delete a crafting session by ID */
export function deleteCraftingSession(id: string): void {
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
