import { describe, expect, it, vi } from "vitest";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
// Every message answers with its own key and its parameters, so the test sees which key was chosen.
vi.mock("$lib/paraglide/messages", () => ({
	m: new Proxy({}, { get: (_t, key: string) => (params?: object) => `${key}${params ? JSON.stringify(params) : ""}` }),
}));

import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import * as labels from "./count-labels";

describe("count labels", () => {
	it("pick the singular key for one and the plural for every other count", () => {
		expect(labels.stopsText(1)).toBe("bartering_logs_stops_count_one");
		expect(labels.stopsText(0)).toBe('bartering_logs_stops_count{"count":"0"}');
		expect(labels.stopsText(2)).toBe('bartering_logs_stops_count{"count":"2"}');
		expect(labels.itemsText(1)).toBe("bartering_inv_items_count_one");
		expect(labels.itemsText(1234)).toBe('bartering_inv_items_count{"count":"1,234"}');
		expect(labels.islandsText(1)).toBe("bartering_search_region_count_one");
		expect(labels.routeMapAria(1)).toBe("route_map_aria_one");
		expect(labels.routeMapAria(5)).toBe('route_map_aria{"stops":"5"}');
		expect(labels.queueBatchesText(1)).toBe("crafting_queue_batches_one");
		expect(labels.queueCraftsText(3)).toBe('crafting_queue_crafts{"count":"3"}');
		expect(labels.otherMethodsMatchText(1)).toBe("processing_empty_other_methods_one");
		expect(labels.craftedCountText(1)).toBe("strip_crafted_count_one");
		expect(labels.lootExportedRowsText(1)).toBe("loot_toast_export_success_one");
		expect(labels.lootDiagExportedText(1)).toBe("loot_toast_diag_success_one");
		expect(labels.lootPreviewLinesText(1)).toBe("loot_setup_preview_lines_one");
		expect(labels.lootLoggedText(1)).toBe("loot_toast_logged_one");
		expect(labels.lootMergedText(1)).toBe("loot_toast_merged_items_one");
		expect(labels.lootMergedText(7)).toBe('loot_toast_merged_items{"merged":"7"}');
		expect(labels.lootRemergedText(1)).toBe("loot_logs_remerge_done_one");
	});

	it("make the noun follow the total when a text reads 'x of y' or 'x/y'", () => {
		expect(labels.showingSessionsText(1, 1)).toBe('log_showing_summary_one{"shown":"1"}');
		expect(labels.showingSessionsText(1, 20)).toBe('log_showing_summary{"shown":"1","total":"20"}');
		expect(labels.lootScanLogCountText(0, 1)).toBe('loot_scanlog_count_one{"shown":"0","total":"1"}');
		expect(labels.lootScanLogCountText(1, 12)).toBe('loot_scanlog_count{"shown":"1","total":"12"}');
	});

	it("give each count of a two-count text its own singular", () => {
		expect(labels.massProcessText({ batch: 5, amount: 1, extra: "X", batches: 1 })).toBe('bartering_ships_recipe_mass_process_one{"batch":5,"amount":1,"extra":"X"}');
		expect(labels.massProcessText({ batch: 5, amount: 1, extra: "X", batches: 4 })).toBe('bartering_ships_recipe_mass_process{"batch":5,"amount":1,"extra":"X","batches":"4"}');
		expect(labels.exportedSessionsText(1, "t", "CSV")).toBe('dashboard_toast_exported_one{"type":"t","format":"CSV"}');
		expect(labels.exportedSessionsText(3, "t", "CSV")).toBe('dashboard_toast_exported{"count":"3","type":"t","format":"CSV"}');
	});
});

describe("the catalogues behind the count labels", () => {
	const keys = ["bartering_logs_stops_count", "bartering_inv_items_count", "bartering_search_region_count", "route_map_aria", "bartering_ships_recipe_mass_process", "toast_legacy_migrated", "crafting_queue_batches", "crafting_queue_crafts", "processing_empty_other_methods", "log_showing_summary", "dashboard_toast_exported", "strip_crafted_count", "loot_toast_export_success", "loot_toast_diag_success", "loot_setup_preview_lines", "loot_toast_logged", "loot_toast_merged_items", "loot_logs_remerge_done", "loot_scanlog_count"];
	it("carry a singular and a plural in both languages", () => {
		for (const catalogue of [en, es] as Record<string, string>[]) {
			for (const key of keys) {
				expect(catalogue[key], key).toBeTruthy();
				expect(catalogue[`${key}_one`], `${key}_one`).toBeTruthy();
			}
		}
	});
});
