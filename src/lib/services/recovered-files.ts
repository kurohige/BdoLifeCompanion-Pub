import { invoke } from "@tauri-apps/api/core";
import { m } from "$lib/paraglide/messages";
import { showToast } from "$lib/stores/toast";
import { baseName, buildRecoveredMessage, type RecoveredFileInfo } from "./recovered-files-message";

/**
 * Main window only, once, after every store has loaded: tell the user which
 * data files were unreadable and set aside. Notes are excluded (the notes
 * store drains and reports its own).
 */
export async function notifyRecoveredFiles(): Promise<void> {
	const files = await invoke<RecoveredFileInfo[]>("take_all_recovered_files").catch(() => []);
	const labels: Record<string, string> = {
		settings: m.toast_label_settings(),
		planner: m.toast_label_planner(),
		"craft queue": m.toast_label_craft_queue(),
		"crafting log": m.recovered_label_crafting_log(),
		"fishing sessions": m.recovered_label_fishing_sessions(),
		"gathering sessions": m.recovered_label_gathering_sessions(),
		"grinding log": m.recovered_label_grinding_log(),
		"treasure progress": m.recovered_label_treasure_progress(),
		"hunting log": m.recovered_label_hunting_log(),
		"barter inventory": m.recovered_label_barter_inventory(),
		"barter log": m.recovered_label_barter_log(),
		"current route": m.recovered_label_current_route(),
		"route log": m.recovered_label_route_log(),
		"map layout": m.recovered_label_map_layout(),
		"ship progress": m.recovered_label_ship_progress(),
		"sailor roster": m.recovered_label_sailor_roster(),
		"weekly tasks": m.recovered_label_weekly_tasks(),
		"market prices": m.recovered_label_market_prices(),
		"loot settings": m.recovered_label_loot_settings(),
		"loot current session": m.recovered_label_loot_current_session(),
		"loot log": m.recovered_label_loot_log(),
	};
	for (const f of files) {
		const args = { label: m.toast_label_inventory(), file: baseName(f.backup) };
		if (f.label === "inventory") showToast(m.toast_recovered_inventory(args), "error", 15000);
		if (f.label === "inventory case clashes") showToast(m.toast_recovered_inventory_case_clashes(args), "info", 15000);
	}
	const setAside = files.filter((f) => f.label !== "inventory" && f.label !== "inventory case clashes");
	const text = buildRecoveredMessage(setAside, labels, {
		one: (a) => m.toast_recovered_one(a),
		many: (a) => m.toast_recovered_many(a),
	});
	if (text) showToast(text, "error", 15000);
}
