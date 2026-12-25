/**
 * Looks for a new public version (docs/UPDATE_CHECK_DESIGN.md). The answer is kept in the
 * settings, so the notice is back on a start that does not ask again.
 */
import { get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isNewerVersion, isUpdateCheckDue, parseVersion, releasePageUrl } from "$lib/services/update-check";
import { appVersionStore } from "./app-version";
import { settingsStore, updateSetting } from "./settings";

export type UpdateResult = { kind: "newer"; version: string } | { kind: "current" } | { kind: "failed" };

let running: Promise<UpdateResult> | null = null;

async function askGitHub(): Promise<UpdateResult> {
	try {
		const installed = get(appVersionStore);
		const latest = await invoke<string>("latest_release_version");
		if (!parseVersion(installed) || !parseVersion(latest)) return { kind: "failed" };
		updateSetting("update_latest", latest);
		updateSetting("update_checked_at", Date.now());
		return isNewerVersion(latest, installed) ? { kind: "newer", version: latest } : { kind: "current" };
	} catch (error) {
		console.warn("Update check failed:", error);
		return { kind: "failed" };
	}
}

/** One request at a time: a second caller gets the answer of the first. */
export function checkForUpdate(): Promise<UpdateResult> {
	running ??= askGitHub().finally(() => (running = null));
	return running;
}

/** At start: only with the switch on, and at most once a day. A failure stays silent. */
export async function checkForUpdateOnStart(): Promise<void> {
	const { update_check, update_checked_at } = get(settingsStore);
	if (update_check && isUpdateCheckDue(update_checked_at, Date.now())) await checkForUpdate();
}

export function dismissUpdate(version: string): void {
	updateSetting("update_dismissed", version);
}

export async function openReleasePage(version: string): Promise<void> {
	const url = releasePageUrl(version);
	if (!url) return;
	try {
		await openUrl(url);
	} catch (error) {
		console.warn("Could not open the release page:", error);
	}
}
