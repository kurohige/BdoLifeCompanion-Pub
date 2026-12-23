import { m } from "$lib/paraglide/messages";
import { formatNumber } from "./format";

/**
 * Counts outside the notes screens, with a singular for one (the notes ones are in
 * `components/note-labels.ts`). A text that holds two counts is two short parts joined by
 * the caller, so each part takes its own singular.
 */

const n = formatNumber;

export function unreadableInventoryRowsText(rows: number[]): string {
	return rows.length === 1
		? m.inventory_import_unreadable_one({ line: String(rows[0]) })
		: m.inventory_import_unreadable({ count: n(rows.length), lines: rows.join(", ") });
}

/** "1 stop" / "14 stops" */
export function stopsText(count: number): string {
	return count === 1 ? m.bartering_logs_stops_count_one() : m.bartering_logs_stops_count({ count: n(count) });
}

/** "1 item" / "14 items" */
export function itemsText(count: number): string {
	return count === 1 ? m.bartering_inv_items_count_one() : m.bartering_inv_items_count({ count: n(count) });
}

/** "1 island" / "14 islands" */
export function islandsText(count: number): string {
	return count === 1 ? m.bartering_search_region_count_one() : m.bartering_search_region_count({ count: n(count) });
}

export function routeMapAria(stops: number): string {
	return stops === 1 ? m.route_map_aria_one() : m.route_map_aria({ stops: n(stops) });
}

export function massProcessText(args: { batch: number; amount: number; extra: string; batches: number }): string {
	const { batches, ...rest } = args;
	return batches === 1 ? m.bartering_ships_recipe_mass_process_one(rest) : m.bartering_ships_recipe_mass_process({ ...rest, batches: n(batches) });
}

/** "1 batch" / "3 batches" */
export function queueBatchesText(count: number): string {
	return count === 1 ? m.crafting_queue_batches_one() : m.crafting_queue_batches({ count: n(count) });
}

/** "1 craft" / "3 crafts" */
export function queueCraftsText(count: number): string {
	return count === 1 ? m.crafting_queue_crafts_one() : m.crafting_queue_crafts({ count: n(count) });
}

export function otherMethodsMatchText(count: number): string {
	return count === 1 ? m.processing_empty_other_methods_one() : m.processing_empty_other_methods({ count: n(count) });
}

/** The noun is the total's: "Showing 1 of 1 session", "Showing 3 of 20 sessions". */
export function showingSessionsText(shown: number, total: number): string {
	return total === 1 ? m.log_showing_summary_one({ shown: n(shown) }) : m.log_showing_summary({ shown: n(shown), total: n(total) });
}

export function exportedSessionsText(count: number, type: string, format: string): string {
	return count === 1 ? m.dashboard_toast_exported_one({ type, format }) : m.dashboard_toast_exported({ count: n(count), type, format });
}

export function craftedCountText(count: number): string {
	return count === 1 ? m.strip_crafted_count_one() : m.strip_crafted_count({ count: n(count) });
}

export function lootExportedRowsText(count: number): string {
	return count === 1 ? m.loot_toast_export_success_one() : m.loot_toast_export_success({ count: n(count) });
}

export function lootDiagExportedText(count: number): string {
	return count === 1 ? m.loot_toast_diag_success_one() : m.loot_toast_diag_success({ count: n(count) });
}

export function lootPreviewLinesText(count: number): string {
	return count === 1 ? m.loot_setup_preview_lines_one() : m.loot_setup_preview_lines({ count: n(count) });
}

/** "Saved 8 rows to logs." */
export function lootLoggedText(rows: number): string {
	return rows === 1 ? m.loot_toast_logged_one() : m.loot_toast_logged({ count: n(rows) });
}

/** "Merged 5 items into inventory." After a save the toast is this after `lootLoggedText`. */
export function lootMergedText(items: number): string {
	return items === 1 ? m.loot_toast_merged_items_one() : m.loot_toast_merged_items({ merged: n(items) });
}

/** "Re-merged 5 items into inventory." */
export function lootRemergedText(items: number): string {
	return items === 1 ? m.loot_logs_remerge_done_one() : m.loot_logs_remerge_done({ merged: n(items) });
}

/** "3/12 entries"; the noun follows the total. */
export function lootScanLogCountText(shown: number, total: number): string {
	return total === 1 ? m.loot_scanlog_count_one({ shown: n(shown), total: n(total) }) : m.loot_scanlog_count({ shown: n(shown), total: n(total) });
}
