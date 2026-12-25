/**
 * "Clear All Data" (the Settings panel asks, this does it).
 *
 * Order: write everything that is waiting, delete, then reset only what is
 * really gone. Rust tries every file and returns the ones it could not delete;
 * those stay on screen, keep their owed writes, and are named in a toast.
 * Writing first (not dropping) is what makes that safe: if a file stays, the
 * last change to it is in it, and no timer is left that could write after the
 * delete. A save that does not end is not waited for forever: nothing is deleted
 * then, because it could land after the delete and bring its data back. A save
 * that starts during the delete waits until the clear is over, and Rust ends the
 * delete after 10 seconds: a file that did not answer by then counts as not deleted.
 *
 * Settings (the boss sound too) and loot data are never touched.
 */
import { invoke } from "@tauri-apps/api/core";
import { m } from "$lib/paraglide/messages";
import { BARTER_MAP_LAYOUT_SCHEMA_VERSION } from "$lib/models/bartering";
import { showToast, dismissToast } from "$lib/stores/toast";
import { inventoryStore } from "$lib/stores/inventory";
import { craftingLogStore } from "$lib/stores/crafting-log";
import { resetCraftingSessionsAfterClear } from "$lib/stores/crafting-session";
import { fishingSessionStore, gatheringSessionStore } from "$lib/stores/manual-sessions";
import { grindingLogStore } from "$lib/stores/grinding";
import { huntingLogStore } from "$lib/stores/hunting";
import {
	barterLogStore,
	barterInventoryStore,
	shipProgressStore,
	shipIngredientsStore,
	sailorRosterStore,
} from "$lib/stores/bartering";
import { currentRouteStore, routeLogsStore, barterMapLayoutStore } from "$lib/stores/bartering-routes";
import { treasureProgressStore } from "$lib/stores/treasure";
import { weeklyTasksProgressStore } from "$lib/stores/weekly-tasks";
import { marketPricesStore, pauseMarketPriceRefresh, resumeMarketPriceRefresh } from "$lib/stores/market-prices";
import { plannerPlansStore, activePlanIdStore } from "$lib/stores/planner";
import { craftQueueStore, craftQueueSecPerCraftStore } from "$lib/stores/craft-queue";
import { resetNotesAfterClear } from "$lib/stores/notes";
import { clearFavorites } from "$lib/stores/settings";
import { flushChildWindowsForBackup } from "./app-exit";
import { allowSaves } from "./load-guard";
import { announceDataClear, survivesClear } from "./data-clear-sync";
import {
	SAVE_WAIT_MS,
	discardPendingSaves,
	flushPendingSaves,
	holdWrites,
	releaseWrites,
	runningSaveKeys,
} from "./pending-saves";
import { holdSaveFailures, pendingSaveLabel, releaseSaveFailures } from "./save-failure";
import { invalidateSessionPictures } from "./session-picture-invalidation";

/** Longer than a save failure: this one can list several names. */
export const CLEAR_FAILURE_TOAST_MS = 20_000;

interface ClearPart {
	/** The file as Rust names it. */
	file: string;
	/** Its keys in services/pending-saves; the first one gives the label. */
	keys: string[];
	/**
	 * Empty the screen; only called once the file is gone. Sets the store without
	 * saving: no file already means empty, and a failed save would say "kept".
	 */
	reset?: () => void | Promise<void>;
	/** Only where no pending-save key names it. */
	label?: () => string;
	/**
	 * The save guard (services/load-guard) of the stores that read this file.
	 * A file that could not be read at startup blocks saving it; once the clear
	 * has deleted the file, nothing is left to protect and the block lifts.
	 * Notes are not listed: their reset reads the file again, which lifts it.
	 */
	guards?: string[];
}

/**
 * KEEP IN SYNC with CLEAR_ALL_DATA_FILES in lib.rs + the notes (the test
 * compares them) and with the confirm text `settings_data_clear_confirm` (which
 * leaves out the map layout: no screen edits it).
 */
export const CLEAR_PARTS: ClearPart[] = [
	{ file: "inventory.csv", keys: ["inventory"], guards: ["inventory"], reset: () => inventoryStore.set(new Map()) },
	{
		file: "crafting_log.json", keys: ["crafting-log"], guards: ["crafting-log"], reset: () => {
			resetCraftingSessionsAfterClear();
			craftingLogStore.set([]);
			invalidateSessionPictures(["craft", "timedRecipe"]);
		},
	},
	{ file: "fishing_sessions.json", keys: ["fishing-sessions"], reset: fishingSessionStore.resetAfterClear },
	{ file: "gathering_sessions.json", keys: ["gathering-sessions"], reset: gatheringSessionStore.resetAfterClear },
	{
		file: "grinding_log.json", keys: ["grinding-log"], guards: ["grinding-log"], reset: () => {
			grindingLogStore.set([]);
			invalidateSessionPictures(["grinding"]);
		},
	},
	{
		file: "hunting_log.json", keys: ["hunting-log"], guards: ["hunting-log"], reset: () => {
			huntingLogStore.set([]);
			invalidateSessionPictures(["hunting"]);
		},
	},
	{
		file: "planner.json",
		keys: ["planner"],
		guards: ["planner"],
		reset: () => {
			plannerPlansStore.set([]);
			activePlanIdStore.set(null);
		},
	},
	{
		file: "craft_queue.json",
		keys: ["craft-queue"],
		guards: ["craft-queue"],
		reset: () => {
			craftQueueStore.set([]);
			craftQueueSecPerCraftStore.set(10);
		},
	},
	{ file: "treasure_progress.json", keys: ["treasure-progress"], guards: ["treasure"], reset: () => treasureProgressStore.set([]) },
	{
		file: "barter_inventory.json",
		keys: ["bartering:barter inventory"],
		guards: ["barter-inventory"],
		reset: () => barterInventoryStore.set({ items: {}, crowCoins: 0, lastUpdated: "" }),
	},
	{ file: "barter_log.json", keys: ["bartering:barter log"], guards: ["barter-log"], reset: () => barterLogStore.set([]) },
	// Set aside by the old log's migration and never read again: nothing on screen.
	{ file: "barter_log.legacy.json", keys: [], label: () => m.settings_data_clear_label_old_barter_log() },
	{ file: "barter_route_current.json", keys: ["bartering-routes:current route"], guards: ["barter-route-current"], reset: () => currentRouteStore.set(null) },
	{
		file: "barter_route_log.json", keys: ["bartering-routes:route log"], guards: ["barter-route-log"], reset: () => {
			routeLogsStore.set([]);
			invalidateSessionPictures(["barter"]);
		},
	},
	{
		file: "barter_map_layout.json",
		keys: ["bartering-routes:map layout"],
		guards: ["barter-map-layout"],
		// Without the version, the next start takes the layout for an old one and wipes the moved islands.
		reset: () =>
			barterMapLayoutStore.set({
				schemaVersion: BARTER_MAP_LAYOUT_SCHEMA_VERSION,
				positionOverrides: {},
				customNodes: [],
			}),
	},
	{
		file: "ship_progress.json",
		keys: ["bartering:ship progress"],
		guards: ["ship-progress"],
		// One file holds both: ingredients left here would come back with the next ship save.
		reset: () => {
			shipProgressStore.set([]);
			shipIngredientsStore.set({});
		},
	},
	{ file: "sailor_roster.json", keys: ["bartering:sailor roster"], guards: ["sailor-roster"], reset: () => sailorRosterStore.set([]) },
	{ file: "weekly_tasks.json", keys: ["weekly-tasks"], guards: ["weekly-tasks"], reset: () => weeklyTasksProgressStore.set([]) },
	// Left by a feature that is gone: no name in the app, nothing on screen.
	{ file: "announcements_cache.json", keys: [] },
	{ file: "market_prices.json", keys: ["market-prices"], reset: () => marketPricesStore.set({ version: 1, regions: {} }) },
	{ file: "notes.json", keys: ["notes", "note-editor:drafts"], reset: resetNotesAfterClear },
];
const NOTES_FILE = "notes.json";

function partLabel(file: string): string {
	const part = CLEAR_PARTS.find((p) => p.file === file);
	if (part?.label) return part.label();
	return part?.keys.length ? pendingSaveLabel(part.keys[0]) : file;
}

let failureToastId: string | null = null;

function showClearFailure(message: string): void {
	dismissClearFailure();
	failureToastId = showToast(message, "error", CLEAR_FAILURE_TOAST_MS);
}

/**
 * The failure message stays 20 s in the bottom-right corner, where Settings puts the
 * "Yes, clear data" button of the next try. Opening that panel again means the
 * message was read: take it away so it does not cover the button.
 */
export function dismissClearFailure(): void {
	if (failureToastId) dismissToast(failureToastId);
	failureToastId = null;
}

/** Delete the user's data. Never throws: every failure is a toast. */
export async function clearAllData(includeNotes: boolean): Promise<void> {
	/** Pending-save keys whose write failed just before the delete. */
	const failed: string[] = [];
	/** Keys a message of the clear itself names as still being saved. */
	const named: string[] = [];
	let deleted: (key: string) => boolean = () => false;
	// "Could not save Inventory. It is kept..." must not show for data that then goes.
	holdSaveFailures();
	try {
		deleted = await deleteAndReset(includeNotes, failed, named);
	} finally {
		releaseWrites();
		resumeMarketPriceRefresh();
		releaseSaveFailures(deleted, failed, named);
	}
}

/** Returns which pending-save keys belong to data that is gone now. */
async function deleteAndReset(
	includeNotes: boolean,
	failed: string[],
	named: string[],
): Promise<(key: string) => boolean> {
	const nothing = () => false;
	let kept: string[];
	try {
		if (includeNotes) {
			// The scratchpad and the note editor hold notes only. One that does not
			// answer may still hold a note nobody saved: delete nothing.
			const children = await flushChildWindowsForBackup();
			failed.push(...children.failed);
			if (children.silent.length > 0) {
				showClearFailure(m.settings_data_clear_silent());
				return nothing;
			}
		}
		// A price refresh would write the file again and mark the category fresh.
		// After the wait above, which can stop the clear and is long enough to start one.
		await pauseMarketPriceRefresh();
		// A write that fails here stays owed; below it is dropped or kept with its file.
		const unsaved = await flushPendingSaves({ limitMs: SAVE_WAIT_MS });
		holdWrites();
		const saving = runningSaveKeys();
		failed.push(...unsaved.filter((key) => !saving.includes(key)));
		const inTheWay = saving.filter((key) => !survivesClear(key, includeNotes));
		if (inTheWay.length > 0) {
			named.push(...inTheWay);
			showClearFailure(m.settings_data_clear_saving({ labels: [...new Set(inTheWay.map(pendingSaveLabel))].join(", ") }));
			return nothing;
		}
		kept = await invoke<string[]>("clear_all_data", { includeNotes });
	} catch (error) {
		// The call itself did not work: Rust names a file it cannot delete, it does not fail on it.
		console.error("Failed to clear data:", error);
		showClearFailure(m.settings_data_clear_failed());
		return nothing;
	}

	const notesDeleted = includeNotes && !kept.includes(NOTES_FILE);
	const keptKeys = new Set(CLEAR_PARTS.filter((p) => kept.includes(p.file)).flatMap((p) => p.keys));
	const deleted = (key: string) => !survivesClear(key, notesDeleted, keptKeys);
	discardPendingSaves(deleted);
	// Only when the notes are gone: the other windows then drop what they still wait to save.
	if (notesDeleted) await announceDataClear();

	for (const part of CLEAR_PARTS) {
		if (kept.includes(part.file) || (part.file === NOTES_FILE && !notesDeleted)) continue;
		try {
			// Note synchronization or a preceding reset can yield while writes are held.
			discardPendingSaves((key) => part.keys.includes(key));
			await part.reset?.();
		} catch (error) {
			console.error(`Failed to reset ${part.file} after the clear:`, error);
		}
	}
	// A file that could not be read at startup blocked its saves. It is gone now,
	// so the next save writes new data instead of being refused until a restart.
	// Only for files the clear really deleted; notes lift it by reading again.
	for (const part of CLEAR_PARTS) {
		if (!kept.includes(part.file)) for (const guard of part.guards ?? []) allowSaves(guard);
	}
	// Favorites live in the settings file. Through the setter, so the cleared list is saved.
	clearFavorites();

	if (kept.length > 0) {
		const labels = [...new Set(kept.map(partLabel))].join(", ");
		showClearFailure(m.settings_data_clear_partial({ labels }));
	}
	return deleted;
}
