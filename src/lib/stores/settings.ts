/**
 * Settings store - manages app settings with persistence
 */

import { writable, get } from "svelte/store";
import { loadSettingsSynced, updateSettings, DEFAULT_SETTINGS, UI_SCALE_STEPS, isMarketRegion, type AppSettings, type FontFamily, type FontSize, type Locale, type WindowState, type StripSlot, type CraftingLead, type CraftingDensity } from "$lib/services/persistence";
import { remapFavorites } from "$lib/services/recipe-renames";
import { normalizeThemePreference, type ThemePreference } from "$lib/services/theme";
import { locale as osLocale } from "@tauri-apps/plugin-os";
import { setCurrentLocale } from "$lib/i18n/locale.svelte";
import {
	createSyncState,
	markLoaded,
	markDirty,
	beginSave,
	endSave,
	endSaveKeyed,
	isRejection,
	splitPatch,
	type KeyOutcome,
	applyRemote,
	type RemoteChange,
	type SettingsRecord,
} from "$lib/services/settings-sync";
import { registerPendingSave, clearPendingSave } from "$lib/services/pending-saves";
import { withWorkshopLevel } from "$lib/services/my-workshops";
import { normalizeLedgerPx } from "$lib/services/barter-ledger-split";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure, pendingSaveLabel, tellWhenSlow } from "$lib/services/save-failure";

/**
 * Resolve the user's preferred locale. Empty string in settings.locale means
 * "never resolved yet" — query the OS via tauri-plugin-os and pick "es" if
 * the system locale starts with es, else fall back to "en". The result gets
 * persisted in the same initSettings pass so the empty branch only fires once
 * per install.
 */
async function resolveSystemLocale(): Promise<Locale> {
	try {
		const sys = await osLocale();
		if (sys && sys.toLowerCase().startsWith("es")) return "es";
	} catch (error) {
		console.warn("Failed to read system locale, defaulting to en:", error);
	}
	return "en";
}

// Settings store
export const settingsStore = writable<AppSettings>(DEFAULT_SETTINGS);

// Loading state
export const settingsLoadingStore = writable<boolean>(true);

// ─────────── persistence + cross-window sync ───────────
// Every webview (main, detached scratchpad, note editor) runs its own copy of
// this store. A window saves only the keys it changed; Rust merges them into
// settings.json and emits `settings-changed`, which the other windows fold in
// without saving again. Rules and tests: services/settings-sync.ts.

const PENDING_KEY = "settings";
const sync = createSyncState();
let saveTimeout: ReturnType<typeof setTimeout> | null = null;
/** Saves run one after another; each takes whatever is dirty when it starts. */
let saveChain: Promise<void> = Promise.resolve();
let listening = false;
/** The user was told the last save failed; set again after a save worked. */
let failureShown = false;

/**
 * A save failed for a reason other than Rust refusing a value (a disk problem):
 * the changed keys stay dirty and registered, so say so once per run of failures.
 * (A refused value has its own message, `toast_settings_not_saved`.)
 */
function reportSaveFailure(): void {
	if (failureShown) return;
	failureShown = true;
	showSaveFailure(m.toast_save_failed({ label: pendingSaveLabel(PENDING_KEY) }), PENDING_KEY);
}

/** The settings' own timer starts this, not pending-saves, so it asks for the "too slow" message itself. */
function writePatch(patch: SettingsRecord): Promise<number> {
	return tellWhenSlow(PENDING_KEY, () => updateSettings(patch as Partial<AppSettings>));
}

async function runSave(): Promise<void> {
	const patch = beginSave(sync, get(settingsStore) as unknown as SettingsRecord);
	if (!patch) return;
	let revision: number | null = null;
	let batchError: unknown = null;
	try {
		revision = await writePatch(patch);
	} catch (error) {
		batchError = error;
		console.error("Failed to save settings:", error);
	}
	if (revision === null && isRejection(batchError) && Object.keys(patch).length > 1) {
		// Rust refused the whole patch because of (at least) one key. Retry the
		// keys one at a time so the good ones are not held back by the bad one.
		await finishKeyByKey(patch);
		return;
	}
	if (revision === null && isRejection(batchError)) {
		// A single key it refuses: drop it rather than resend it forever.
		await finishKeyByKey(patch, { [Object.keys(patch)[0]]: "rejected" });
		return;
	}
	if (revision === null) reportSaveFailure();
	else failureShown = false;
	for (const held of endSave(sync, revision)) applyRemoteChange(held);
	// Keys changed while this save ran get their own save. A FAILED save does
	// not reschedule itself (no retry loop on a broken disk): its keys stay
	// dirty and go with the next change or the exit flush.
	if (revision !== null && sync.dirty.size > 0) debouncedSave();
}

/** Close a save that was retried per key (see settings-sync `endSaveKeyed`). */
async function finishKeyByKey(patch: SettingsRecord, known: Record<string, KeyOutcome> = {}): Promise<void> {
	const outcomes: Record<string, KeyOutcome> = { ...known };
	for (const single of splitPatch(patch)) {
		const key = Object.keys(single)[0];
		if (key in outcomes) continue;
		try {
			outcomes[key] = await writePatch(single);
		} catch (error) {
			console.error(`Failed to save setting "${key}":`, error);
			outcomes[key] = isRejection(error) ? "rejected" : "failed";
		}
	}
	const { held, rejected, revert } = endSaveKeyed(sync, outcomes);
	if (Object.values(outcomes).includes("failed")) reportSaveFailure();
	else if (Object.values(outcomes).some((o) => typeof o === "number")) failureShown = false;
	if (rejected.length > 0) {
		if (Object.keys(revert).length > 0) settingsStore.update((s) => ({ ...s, ...(revert as Partial<AppSettings>) }));
		showSaveFailure(m.toast_settings_not_saved(), PENDING_KEY);
	}
	for (const h of held) applyRemoteChange(h);
	// No reschedule when every key failed transiently (no retry loop on a broken disk).
	if (sync.dirty.size > 0 && Object.values(outcomes).some((o) => typeof o === "number" || o === "rejected")) debouncedSave();
}

function enqueueSave(): Promise<void> {
	saveChain = saveChain.then(runSave, runSave).then(afterSave);
	return saveChain;
}

/**
 * The entry in pending-saves stays until the change is on disk, not just until
 * the timer runs: the backup and the exit then wait for a save on its way. A
 * failed save leaves its keys dirty with no timer (no retry loop on a broken
 * disk); they stay registered, so the next flush retries them.
 */
function afterSave(): void {
	if (saveTimeout) return; // a newer change waits for its own save
	if (sync.loaded && sync.dirty.size > 0) registerPendingSave(PENDING_KEY, flushSettingsStrict);
	else clearPendingSave(PENDING_KEY);
}

/** Flush for the backup: same write as `flushSettings`, but reports keys still unsaved. */
async function flushSettingsStrict(): Promise<void> {
	await flushSettings();
	if (sync.dirty.size > 0) throw new Error("settings could not be saved");
}

function applyRemoteChange(change: RemoteChange): void {
	const before = get(settingsStore);
	const { next, changed } = applyRemote(sync, before as unknown as SettingsRecord, change);
	if (!changed) return;
	const after = next as unknown as AppSettings;
	settingsStore.set(after);
	if (after.locale !== before.locale && (after.locale === "en" || after.locale === "es")) {
		setCurrentLocale(after.locale);
	}
}

/** Subscribe BEFORE loading, so no change lands in the gap (held until load). */
async function listenForRemoteChanges(): Promise<void> {
	if (listening) return;
	listening = true;
	try {
		const { listen } = await import("@tauri-apps/api/event");
		const { getCurrentWebview } = await import("@tauri-apps/api/webview");
		const myLabel = getCurrentWebview().label;
		await listen<{ source: string; revision: number; patch: SettingsRecord }>("settings-changed", (e) => {
			const p = e.payload;
			if (!p || p.source === myLabel) return;
			applyRemoteChange({ revision: p.revision, patch: p.patch });
		});
	} catch (error) {
		console.warn("Settings sync unavailable in this window:", error);
	}
}

/**
 * The settings file does not answer: the loading screen says so, in the language
 * a first run would pick. The saved one takes over when the file arrives.
 */
function useSystemLocaleUntilLoaded(): void {
	void resolveSystemLocale().then((locale) => {
		if (!sync.loaded) setCurrentLocale(locale);
	});
}

/**
 * Initialize settings - load from disk
 */
export async function initSettings(): Promise<void> {
	settingsLoadingStore.set(true);
	try {
		await listenForRemoteChanges();
		const { settings, revision } = await loadSettingsSynced(useSystemLocaleUntilLoaded);
		settings.theme = normalizeThemePreference(settings.theme);
		const onDisk = { ...settings } as unknown as SettingsRecord;
		const migrated: (keyof AppSettings)[] = [];
		// Normalize fields to their defaults so UI consumers can read the store
		// without `??` fallbacks everywhere. Serde fills defaults only when a
		// field is MISSING — older settings.json files can contain empty strings
		// that would otherwise break dropdowns. Boolean fields that come back as
		// `undefined` (never saved before) also need defaulting here.
		if (!settings.server_region) settings.server_region = "NA";
		if (!settings.market_region) {
			settings.market_region = isMarketRegion(settings.server_region)
				? settings.server_region
				: DEFAULT_SETTINGS.market_region;
		}
		if (!settings.font_family) settings.font_family = "system";
		if (!settings.font_size) settings.font_size = "default";
		if (typeof settings.always_on_top !== "boolean") settings.always_on_top = true;
		if (typeof settings.font_bold !== "boolean") settings.font_bold = false;
		if (typeof settings.boss_sound_custom_name !== "string") settings.boss_sound_custom_name = "";
		if (typeof settings.mini_show_clocks !== "boolean") settings.mini_show_clocks = true;
		if (typeof settings.clock_format_24h !== "boolean") settings.clock_format_24h = true;
		if (typeof settings.scratchpad_open !== "boolean") settings.scratchpad_open = true;
		if (
			!settings.scratchpad_pos ||
			typeof settings.scratchpad_pos.x !== "number" ||
			typeof settings.scratchpad_pos.y !== "number"
		) {
			settings.scratchpad_pos = null;
		}
		if (typeof settings.scratchpad_detached !== "boolean") settings.scratchpad_detached = true;
		// One-time v2.8.2 migration (Part B6, user-approved): detached-by-default
		// reaches EXISTING installs once — their settings.json already holds
		// explicit false values a defaults change can't touch. Anyone closing
		// the pad afterwards keeps their choice; the marker never re-fires.
		if (settings.scratchpad_default_migrated !== true) {
			settings.scratchpad_open = true;
			settings.scratchpad_detached = true;
			settings.scratchpad_default_migrated = true;
			migrated.push("scratchpad_open", "scratchpad_detached", "scratchpad_default_migrated");
		}
		if (settings.strip_slot !== "bottom" && settings.strip_slot !== "hidden") settings.strip_slot = "top";
		if (settings.crafting_lead !== "detail") settings.crafting_lead = "list";
		if (settings.crafting_density !== "compact") settings.crafting_density = "comfortable";
		if (typeof settings.show_last_kill !== "boolean") settings.show_last_kill = true;
		if (typeof settings.show_used_in !== "boolean") settings.show_used_in = true;
		if (!UI_SCALE_STEPS.includes(settings.ui_scale as (typeof UI_SCALE_STEPS)[number])) settings.ui_scale = 100;
		if (
			!settings.scratchpad_win ||
			typeof settings.scratchpad_win.x !== "number" ||
			typeof settings.scratchpad_win.y !== "number" ||
			typeof settings.scratchpad_win.w !== "number" ||
			typeof settings.scratchpad_win.h !== "number"
		) {
			settings.scratchpad_win = null;
		}
		if (
			!settings.note_win ||
			typeof settings.note_win.x !== "number" ||
			typeof settings.note_win.y !== "number" ||
			typeof settings.note_win.w !== "number" ||
			typeof settings.note_win.h !== "number"
		) {
			settings.note_win = null;
		}
		if (typeof settings.note_editing_id !== "string") settings.note_editing_id = null;
		if (
			!settings.full_window_size ||
			typeof settings.full_window_size.width !== "number" ||
			typeof settings.full_window_size.height !== "number"
		) {
			settings.full_window_size = null;
		}
		if (!settings.my_workshops || typeof settings.my_workshops !== "object" || Array.isArray(settings.my_workshops)) {
			settings.my_workshops = {};
		}
		settings.barter_ledger_px = normalizeLedgerPx(settings.barter_ledger_px);
		if (typeof settings.update_check !== "boolean") settings.update_check = true;
		if (!Number.isFinite(settings.update_checked_at)) settings.update_checked_at = 0;
		if (typeof settings.update_latest !== "string") settings.update_latest = "";
		if (typeof settings.update_dismissed !== "string") settings.update_dismissed = "";
		// Favorites that point at a removed recipe row move to the kept one.
		if (Array.isArray(settings.favorites)) {
			const moved = remapFavorites(settings.favorites);
			if (moved.length !== settings.favorites.length || moved.some((id, i) => id !== settings.favorites[i])) {
				settings.favorites = moved;
				migrated.push("favorites");
			}
		}
		// First-run locale detection: empty string from Rust means never set.
		// Resolve from OS, persist immediately, and apply to the reactive
		// locale signal before any component renders a translated string.
		if (settings.locale !== "en" && settings.locale !== "es") {
			settings.locale = await resolveSystemLocale();
			migrated.push("locale");
		}
		setCurrentLocale(settings.locale);
		settingsStore.set(settings);
		// Only the keys this load decided are written back (never the whole
		// normalised snapshot); marked before the held changes replay so a
		// migration is not undone by them.
		for (const key of migrated) markDirty(sync, key);
		for (const held of markLoaded(sync, revision, onDisk)) applyRemoteChange(held);
		if (migrated.length > 0) await enqueueSave();
	} catch (error) {
		console.error("Failed to initialize settings:", error);
		// Partial saves are safe without a load (they merge into the file), so
		// a failed init must not leave this window unable to save at all.
		if (!sync.loaded) for (const held of markLoaded(sync, -1)) applyRemoteChange(held);
	} finally {
		settingsLoadingStore.set(false);
	}
}

/**
 * Save settings with debounce
 */
function debouncedSave() {
	if (saveTimeout) {
		clearTimeout(saveTimeout);
	}
	saveTimeout = setTimeout(() => {
		saveTimeout = null;
		void enqueueSave(); // afterSave clears the entry
	}, 500);
	registerPendingSave(PENDING_KEY, flushSettingsStrict);
}

/**
 * Cancel any pending debounced save and write the changed keys now (waiting
 * for a save already running). Writes nothing when nothing changed here, so
 * an exiting window cannot put back values another window changed.
 *
 * Must be awaited before the window closes — the debounced save's 500ms
 * timer is killed when the process dies, so a pending write would be lost.
 */
export async function flushSettings(): Promise<void> {
	if (saveTimeout) {
		clearTimeout(saveTimeout);
		saveTimeout = null;
	}
	try {
		await enqueueSave();
	} catch (error) {
		console.error("Failed to flush settings:", error);
	}
}

/** Change one key in the store, mark it as changed here, schedule its save. */
function commit<K extends keyof AppSettings>(key: K, next: (current: AppSettings[K]) => AppSettings[K]): void {
	settingsStore.update((s) => ({ ...s, [key]: next(s[key]) }));
	markDirty(sync, key);
	debouncedSave();
}

/**
 * Update a single setting
 */
export function updateSetting<K extends keyof AppSettings>(
	key: K,
	value: AppSettings[K]
): void {
	commit(key, () => value);
}

/**
 * Set transparency
 */
export function setTransparency(value: number): void {
	updateSetting("transparency", Math.max(0.2, Math.min(1, value)));
}

/**
 * Set cooking total mastery level (0-3000)
 */
export function setCookingTotalMastery(value: number): void {
	updateSetting("cooking_total_mastery", Math.max(0, Math.min(3000, value)));
}

/**
 * Set alchemy total mastery level (0-3000)
 */
export function setAlchemyTotalMastery(value: number): void {
	updateSetting("alchemy_total_mastery", Math.max(0, Math.min(3000, value)));
}

/**
 * Set server region (NA/EU/SEA/SA/MENA) — drives boss schedule, node/conquest war times
 */
export function setServerRegion(value: string): void {
	updateSetting("server_region", value);
}

/**
 * Set the market region used for Central Market price requests.
 */
export function setMarketRegion(value: string): void {
	updateSetting("market_region", value);
}

/**
 * Set boss spawn alert sound enabled/disabled
 */
export function setBossSoundEnabled(value: boolean): void {
	updateSetting("boss_sound_enabled", value);
}

/**
 * Set timer completion sound enabled/disabled
 */
export function setTimerSoundEnabled(value: boolean): void {
	updateSetting("timer_sound_enabled", value);
}

/**
 * Set boss alert threshold in minutes (1-30)
 */
export function setBossAlertMinutes(value: number): void {
	updateSetting("boss_alert_minutes", Math.max(1, Math.min(30, value)));
}

/**
 * Set the basename of the user's imported custom boss alert sound.
 * Empty string falls back to the built-in synth beep.
 */
export function setBossSoundCustomName(value: string): void {
	updateSetting("boss_sound_custom_name", value);
}

/**
 * Save window state (size, position, view mode)
 */
export function saveWindowState(state: WindowState): void {
	updateSetting("window_state", state);
}

/** Only explicit selections are persisted. Windows changes affect rendering alone. */
export function setThemePreference(value: ThemePreference): void {
	updateSetting("theme", value);
}

/**
 * Set font bold
 */
export function setFontBold(value: boolean): void {
	updateSetting("font_bold", value);
}

/**
 * Set font size
 */
export function setFontSize(value: FontSize): void {
	updateSetting("font_size", value);
}

export function setBarterLevel(value: string): void {
	updateSetting("barter_level", value);
}

export function setValuePack(value: boolean): void {
	updateSetting("has_value_pack", value);
}

export function setAlwaysOnTop(value: boolean): void {
	updateSetting("always_on_top", value);
}

/** Toggle the local + server time cluster in the mini mode bar. */
export function setMiniShowClocks(value: boolean): void {
	updateSetting("mini_show_clocks", value);
}

/** Choose 24-hour (true) or 12-hour AM/PM (false) display for clock readouts. */
export function setClockFormat24h(value: boolean): void {
	updateSetting("clock_format_24h", value);
}

/** Scratchpad panel open/closed. Persists across launches. */
export function setScratchpadOpen(value: boolean): void {
	updateSetting("scratchpad_open", value);
}

/** Scratchpad dragged position (window-space px); null restores the default corner. */
export function setScratchpadPos(value: { x: number; y: number } | null): void {
	updateSetting("scratchpad_pos", value);
}

/** Scratchpad detached into its own OS window. Persists across launches. */
export function setScratchpadDetached(value: boolean): void {
	updateSetting("scratchpad_detached", value);
}

// Layout preferences (Parchment 7.3)
export function setStripSlot(value: StripSlot): void {
	updateSetting("strip_slot", value);
}

export function setCraftingLead(value: CraftingLead): void {
	updateSetting("crafting_lead", value);
}

export function setCraftingDensity(value: CraftingDensity): void {
	updateSetting("crafting_density", value);
}

export function setShowLastKill(value: boolean): void {
	updateSetting("show_last_kill", value);
}

export function setShowUsedIn(value: boolean): void {
	updateSetting("show_used_in", value);
}

export function setUiScale(value: number): void {
	updateSetting("ui_scale", value);
}

/** Last full-mode window size (physical px) — survives trips through the widgets. */
export function setFullWindowSize(value: { width: number; height: number } | null): void {
	updateSetting("full_window_size", value);
}

/** Routes map | ledger split: the ledger's height in CSS px, null = the default. Clamped like on load. */
export function setBarterLedgerPx(value: number | null): void {
	updateSetting("barter_ledger_px", normalizeLedgerPx(value));
}

/** Look for a new version at start. Off also hides the notice. */
export function setUpdateCheck(value: boolean): void {
	updateSetting("update_check", value);
}

/** Detached scratchpad window bounds (physical px). */
export function setScratchpadWin(value: { x: number; y: number; w: number; h: number } | null): void {
	updateSetting("scratchpad_win", value);
}

/** Note editor window bounds (physical px) — its own record, not the pad's. */
export function setNoteWin(value: { x: number; y: number; w: number; h: number } | null): void {
	updateSetting("note_win", value);
}

/**
 * Point the single editor window at a note (null closes it). The list writes
 * this; the editor window watches it and swaps its contents in place.
 */
export function setNoteEditingId(value: string | null): void {
	updateSetting("note_editing_id", value);
}

/**
 * Switch the active UI language. Updates the reactive locale signal so every
 * template that calls m.foo() re-renders immediately — no page reload needed.
 * Settings are persisted via the standard debounced save.
 */
export function setLocale(value: Locale): void {
	updateSetting("locale", value);
	setCurrentLocale(value);
}

/**
 * Toggle whether a boss is hidden in the UI (boss bar, mini/medium modes).
 * Hidden bosses are filtered out of next/previous spawn lists.
 */
export function toggleBossHidden(bossId: string): void {
	commit("hidden_bosses", (current) => {
		const hidden = current ?? [];
		return hidden.includes(bossId)
			? hidden.filter((id) => id !== bossId)
			: [...hidden, bossId];
	});
}

/**
 * My workshops (Furniture W4): set a house's level, or `null` for "not mine". `clears` are the
 * other usages of the same house (Morning Light Yukjo Street 3), emptied by a level here: a house
 * is one workshop at a time. The whole map is saved as a partial save, at once (no Save button).
 */
export function setMyWorkshopLevel(id: string, level: number | null, clears: readonly string[] = []): void {
	commit("my_workshops", (current) => withWorkshopLevel(current ?? {}, id, level, clears));
}

/** Set the full list of hidden bosses (bulk: show all / hide all shortcuts). */
export function setHiddenBosses(ids: string[]): void {
	updateSetting("hidden_bosses", ids);
}

/**
 * Add a favorite recipe
 */
export function addFavorite(recipeId: string): void {
	if (get(settingsStore).favorites.includes(recipeId)) return;
	commit("favorites", (current) => [...current, recipeId]);
}

/**
 * Remove a favorite recipe
 */
export function removeFavorite(recipeId: string): void {
	commit("favorites", (current) => current.filter((id) => id !== recipeId));
}

/** Clear every favorite (the "clear all data" path). Saved like any change. */
export function clearFavorites(): void {
	updateSetting("favorites", []);
}

/**
 * Toggle favorite status
 */
export function toggleFavorite(recipeId: string): void {
	const settings = get(settingsStore);
	if (settings.favorites.includes(recipeId)) {
		removeFavorite(recipeId);
	} else {
		addFavorite(recipeId);
	}
}

/**
 * Check if a recipe is a favorite
 */
export function isFavorite(recipeId: string): boolean {
	return get(settingsStore).favorites.includes(recipeId);
}

