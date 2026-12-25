/**
 * UI state that survives tab switches within a session but is NOT persisted to disk.
 * For sub-tab selection, search fields, etc. — anything the user would expect to
 * find still set when they navigate away and come back during the same session.
 */

import { writable } from "svelte/store";
import type { CarrackVariant, RecipeCategory } from "$lib/models";
import type { ShipStatsTierKey } from "$lib/models/bartering";
import type { SavedView } from "$lib/models/world-map";
import { DEFAULT_FURNITURE_FILTER, type FurnitureFilter } from "$lib/services/furniture-filter";
import { DEFAULT_PROCESSING_FILTER, type ProcessingFilter } from "$lib/services/processing-browse";
import type { ListPlace } from "$lib/services/list-place";

// ── Bartering sub-tab selection ──
// "tracker" remains in the type for back-compat with persisted state from older versions;
// we remap it to "routes" on read in BarteringView.
export type BarterSubTab = "routes" | "logs" | "tracker" | "inventory" | "ships" | "parley" | "sailors";
export const barterSubTabStore = writable<BarterSubTab>("routes");
/** Time-window filter for the Bartering → Logs list: ALL / TODAY / WEEK / MONTH. */
export type BarterLogsRange = "all" | "today" | "week" | "month";
export const barterLogsRangeStore = writable<BarterLogsRange>("all");
/** Routes map: the 2D map or the 3D view (shown only when the map folder has heights). Session only, 2D at launch. */
export type BarterMapView = "2d" | "3d";
export const barterMapViewStore = writable<BarterMapView>("2d");
// The Routes map | ledger split is a persisted setting (`barter_ledger_px`): see services/barter-ledger-split.ts.

// ── Fishing tab (all session only: nothing here is written to disk) ──
/** The fish search box's text. */
export const fishingSearchStore = writable("");
/** The selected fish by game item id (an id the data no longer has is cleared on load). */
export const fishingFishStore = writable<number | null>(null);
/** The open zone by its colour key ("#rrggbb"), so a rebuild cannot point at the wrong zone. */
export const fishingOpenZoneStore = writable<string | null>(null);
/** The fish card's zone list: all rows (true) or the first eight. */
export const fishingListExpandedStore = writable(false);
/** The fish card folded to one line. `null` = the user has not chosen: folded only on a narrow window. */
export const fishingCardFoldedStore = writable<boolean | null>(null);
/** Fishing map: 2D or 3D (the switch shows only when the map folder has heights). Session only, 2D at launch, as Routes. */
export const fishingMapViewStore = writable<BarterMapView>("2d");
/** The camera per mode, saved when the view unmounts and given back as `startView`. */
export const fishingViewStore = writable<{ "2d": SavedView | null; "3d": SavedView | null }>({ "2d": null, "3d": null });

// ── Ship Progress pane (Bartering → Ships) ──
/** Which Carrack/Panokseon path the user is looking at. */
export const shipSelectedVariantStore = writable<CarrackVariant>("advance");
/** Gear tier of the Carrack comparison table. Session only, like its neighbours. */
export const shipStatsTierStore = writable<ShipStatsTierKey>("blue+10");
/** stageId -> explicit collapse override. Absent = the default (open only if tracked). */
export const shipStageCollapsedStore = writable<Record<string, boolean>>({});
/** Material-totals panel open/closed. Open by default — it carries the path-wide
 *  numbers the per-stage rows cannot show. */
export const shipTotalsOpenStore = writable<boolean>(true);
/** true = whole-path requirement, false = what is still missing. */
export const shipTotalsGrossStore = writable<boolean>(false);
/** materialBaseId -> recipe row expanded. */
export const shipTotalsExpandedStore = writable<Record<string, boolean>>({});

// ── Log view sub-tab + search filters ──
export type LogSubTab = "crafting" | "grinding" | "hunting";
export type LogCategoryFilter = "all" | RecipeCategory;
export const logSubTabStore = writable<LogSubTab>("crafting");
export const logCraftingSearchStore = writable<string>("");
export const logCraftingCategoryStore = writable<LogCategoryFilter>("all");
export const logGrindingSearchStore = writable<string>("");
export const logHuntingSearchStore = writable<string>("");

// ── Grinding screen sub-tab ──
export type GrindingSubTab = "tracker" | "treasures" | "hunting" | "ocr";
export const grindingSubTabStore = writable<GrindingSubTab>("tracker");

// ── Settings view top-tab ──
export type SettingsTab = "general" | "bosses";
export const settingsTabStore = writable<SettingsTab>("general");

// One-shot request from another screen (Crafting) to open Settings on a field:
// the element id to scroll to and focus. SettingsView clears it once handled.
export const settingsFocusFieldStore = writable<string | null>(null);

// ─── Crafting screen (Parchment redesign) ───
export type CraftingSubTab = "cooking" | "alchemy" | "draughts" | "furniture" | "processing" | "planner";
export const craftingSubTabStore = writable<CraftingSubTab>("cooking");
/** The crafting log is open in place of the recipe view (the "Craft log" button in the page head). */
export const craftingLogOpenStore = writable<boolean>(false);
/** "Craftable now" filter pill on the crafting search field. */
export const craftingCraftableOnlyStore = writable<boolean>(false);
/** Recipe list order on Cooking, Alchemy, Draughts and Furniture (Processing keeps its own sort). Session state. */
export const craftingSortStore = writable<"name" | "profit">("name");
/**
 * Furniture tab filters (region, workshop type, kind, "up to level", Manor only, "In my workshops"). Kept
 * here, not in the component, so they survive navigation; off at each launch (none is saved).
 */
export const furnitureFilterStore = writable<FurnitureFilter>({ ...DEFAULT_FURNITURE_FILTER });
/**
 * The My workshops panel (Furniture W4) is open in place of the search card, list and card (the "My
 * workshops" pill in the page head). Opening it closes the Craft log, and the other way round.
 */
export const myWorkshopsOpenStore = writable<boolean>(false);
/** Region name -> folded in the My workshops panel. Absent = open (all open on the first visit). */
export const myWorkshopsFoldedStore = writable<Record<string, boolean>>({});
/** Alchemy tab: the "Crystals" pill (Processing keeps its own in processingFilterStore). Not saved across launches. */
export const alchemyCrystalsOnlyStore = writable<boolean>(false);
/**
 * Processing tab: Method, Sort, the "Show gear melting" switch, Crystals and whether the card's "Other ways" list is
 * open. Kept here, not in the component, so they survive navigation (search, Favorites only and Can process
 * now are the shared crafting stores).
 */
export const processingFilterStore = writable<ProcessingFilter>({ ...DEFAULT_PROCESSING_FILTER });
/** Where the user left each tab's result list (scroll offset + the result set it belongs to). */
export const craftingListPlaceStore = writable<Partial<Record<RecipeCategory, ListPlace>>>({});

// ── Loot OCR sub-tab + filters ──
/** SETUP / TRACK / LOGS — three-screen split inside the OCR pane. */
export type LootSubTab = "setup" | "track" | "logs";
export const lootSubTabStore = writable<LootSubTab>("setup");
export const lootHideUnmatchedStore = writable<boolean>(false);
/**
 * Pass 7.2 — ledger source filter. Empty array = no filter (show everything);
 * otherwise only rows whose matchedSource is in the list are shown (raw rows
 * hidden while a filter is active).
 */
export const lootSourceFilterStore = writable<string[]>([]);
/** R1.3 — scan-log source filter: all events, matched-only, or raw-only. */
export type LootScanLogFilter = "all" | "matched" | "raw";
export const lootScanLogFilterStore = writable<LootScanLogFilter>("all");
/** R1.5 — scan-log layout: chronological (false) or grouped by item (true). */
export const lootScanLogGroupedStore = writable<boolean>(false);
/** Which log is expanded in the LOGS list (null = list view, id = detail view). */
export const lootLogDetailIdStore = writable<string | null>(null);
/** Time-window filter for the LOGS list: ALL / TODAY / WEEK / MONTH. */
export type LootLogsRange = "all" | "today" | "week" | "month";
export const lootLogsRangeStore = writable<LootLogsRange>("all");

/**
 * Whether the foreground window is one the scanner is allowed to act on
 * (BDO across locales, or our own app). Updated by the Rust scanner each tick.
 * `true` = scanning, `false` = paused because user Alt-Tabbed to e.g. Discord.
 */
export const lootFocusInGameStore = writable<boolean>(true);

// ── Search across the app (components/AppSearch.svelte) ──
export const appSearchOpenStore = writable<boolean>(false);
/** Kept while the app runs: opening the search again shows the last text, selected. */
export const appSearchTextStore = writable<string>("");
