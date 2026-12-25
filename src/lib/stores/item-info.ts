/**
 * Item details: which item the panel shows, and the usage index behind it
 * (docs/ITEM_DATA_DESIGN.md, "Store design"). Plain writables and functions only:
 * components combine them with `$derived` (no `derived()` in `.ts` files).
 *
 * The panel is a transient lookup, not a tab state to remember, so nothing here is
 * persisted and `+page.svelte` closes it on a tab or sub-tab change.
 */

import { writable, get } from "svelte/store";
import { catalogsStore } from "./recipes";
import { grindingDataStore } from "./grinding";
import { huntingDataStore } from "./hunting";
import { navigateToRecipeStore } from "./planner";
import { inventoryKey } from "$lib/services/inventory-keys";
import { buildItemIndex, type GatheringItemInput, type ItemIndex, type RecipeRef, type SpotsInput } from "$lib/services/item-usage";
import type { Recipe, RecipeCategory, ItemFacts, ItemsFile, ItemTextFile } from "$lib/models";
import type { Locale } from "$lib/services/persistence";

// ── The usage index ──

/** Built once the recipe catalogs are in; null until then. */
export const itemIndexStore = writable<ItemIndex | null>(null);

interface IdsFile {
	ids: Record<string, number>;
	kinds?: Record<string, string>;
	groups: Record<string, { label: string; members: string[] }>;
}
interface GatheringFile {
	items: Record<string, GatheringItemInput>;
}

let staticData: Promise<{ ids: IdsFile; gathering: GatheringFile | null }> | null = null;
let builtFor: unknown = null;
let building: Promise<void> | null = null;

async function fetchJson<T>(url: string): Promise<T | null> {
	try {
		const response = await fetch(url);
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

function loadStaticData() {
	staticData ??= (async () => {
		const [ids, gathering] = await Promise.all([
			fetchJson<IdsFile>("/data/items/item-ids.json"),
			fetchJson<GatheringFile>("/data/gathering/gathering-items.json"),
		]);
		return { ids: ids ?? { ids: {}, groups: {} }, gathering };
	})();
	return staticData;
}

/**
 * Builds the usage index from the loaded catalogs and the data files. Cheap to call
 * from anywhere: it does nothing once the index matches the current catalogs.
 */
export async function ensureItemIndex(): Promise<void> {
	const catalogs = get(catalogsStore);
	if (catalogs.size === 0) return;
	if (builtFor === catalogs && get(itemIndexStore)) return;
	if (building) return building;
	building = (async () => {
		try {
			const { ids, gathering } = await loadStaticData();
			const grinding =
				get(grindingDataStore) ?? (await fetchJson<SpotsInput>("/data/grinding/grindspots.json"));
			const hunting = get(huntingDataStore) ?? (await fetchJson<SpotsInput>("/data/hunting/huntingspots.json"));
			const current = get(catalogsStore);
			itemIndexStore.set(
				buildItemIndex({
					catalogs: current.values(),
					groups: ids.groups,
					ids: ids.ids,
					kinds: ids.kinds ?? null,
					gathering: gathering?.items ?? null,
					grinding,
					hunting,
				}),
			);
			builtFor = current;
		} finally {
			building = null;
		}
	})();
	return building;
}

// ── Game text (Phase C) ──

export interface ItemDataState {
	/** idle = nothing asked yet; missing = the language has no text file (public build, or Spanish before C2). */
	status: "idle" | "loading" | "ready" | "missing";
	locale: Locale | null;
	/** Game facts by game id (`items.json`). */
	facts: Record<string, ItemFacts>;
	/** Game text by game id for `locale` (`text.<locale>.json`). */
	text: ItemTextFile;
}

export const itemDataStore = writable<ItemDataState>({ status: "idle", locale: null, facts: {}, text: {} });

let factsLoad: Promise<Record<string, ItemFacts>> | null = null;
const textLoads = new Map<Locale, Promise<ItemTextFile | null>>();
let activeLoad: { locale: Locale; promise: Promise<void> } | null = null;

function loadItemText(locale: Locale): Promise<ItemTextFile | null> {
	const cached = textLoads.get(locale);
	if (cached) return cached;
	const load = fetchJson<ItemTextFile>(`/data/items/text.${locale}.json`).then((text) => {
		if (!text) textLoads.delete(locale);
		return text;
	});
	textLoads.set(locale, load);
	return load;
}

/** Loads bundled facts and text, sharing in-flight reads and keeping successful text per language. */
export async function ensureItemData(locale: Locale): Promise<void> {
	if (activeLoad?.locale === locale) return activeLoad.promise;
	const current = get(itemDataStore);
	if (current.locale === locale && current.status === "ready") return;

	factsLoad ??= fetchJson<ItemsFile>("/data/items/items.json").then((f) => f?.items ?? {});
	const promise = Promise.all([factsLoad, loadItemText(locale)]).then(([facts, text]) => {
		// Compare requests as well as locales: en → es → en can share the same reads.
		if (activeLoad?.promise !== promise) return;
		activeLoad = null;
		itemDataStore.set({ status: text ? "ready" : "missing", locale, facts, text: text ?? {} });
	});
	activeLoad = { locale, promise };
	itemDataStore.set({ ...current, status: "loading", locale, text: {} });
	return promise;
}

// ── The panel ──

export interface ItemPanelState {
	/** inventoryKey of the item shown. */
	key: string;
	/** The name as the trigger spelled it (the title when the data does not know the item). */
	name: string;
	/** The icon that opened the panel: Esc and Close return focus here. */
	trigger: HTMLElement | null;
	/** The item the trigger belongs to: its icon keeps the hover ground while the panel is open. */
	originKey: string;
	/** One level of "Back": the item shown before a member or replacement row was opened. */
	back: { key: string; name: string } | null;
	/** The recipe the screen already shows (set by the recipe picture): "Open recipe" is hidden for it. */
	hideRecipeId?: string;
	/** Local context supplied by the originating screen, never a substitute for game text. */
	detail?: { image?: string; note: string };
}

/** null = closed. Not saved. */
export const itemPanelStore = writable<ItemPanelState | null>(null);

/** Opens the panel on an item from its icon. Another icon while open switches, never stacks. */
export function openItemPanel(
	name: string,
	trigger: HTMLElement | null = null,
	options: Pick<ItemPanelState, "hideRecipeId" | "detail"> = {},
): void {
	const key = inventoryKey(name);
	itemPanelStore.set({ key, name, trigger, originKey: key, back: null, ...options });
	void ensureItemIndex();
}

/** Opens another item from inside the panel (a group member or a replacement); one level of Back. */
export function openItemFromPanel(name: string): void {
	itemPanelStore.update((state) => {
		if (!state) return state;
		return { ...state, key: inventoryKey(name), name, back: { key: state.key, name: state.name } };
	});
}

export function panelBack(): void {
	itemPanelStore.update((state) => {
		if (!state?.back) return state;
		return { ...state, key: state.back.key, name: state.back.name, back: null };
	});
}

/** Closes the panel; focus goes back to the icon that opened it unless it is gone or `restoreFocus` is false. */
export function closeItemPanel(restoreFocus = true): void {
	const state = get(itemPanelStore);
	if (!state) return;
	itemPanelStore.set(null);
	if (restoreFocus && state.trigger?.isConnected) state.trigger.focus();
}

/** Goes to a recipe from any screen and puts focus on its title. */
export function openRecipe(recipe: Recipe, category: RecipeCategory): void {
	navigateToRecipeStore.set({ recipe, category });
	// The recipe card renders after the navigation settles: its title takes focus then.
	setTimeout(() => document.getElementById("crafting-recipe-title")?.focus(), 80);
}

/** Goes to a recipe from the panel and closes it. */
export function openRecipeFromPanel(ref: RecipeRef): void {
	for (const catalog of get(catalogsStore).values()) {
		const recipe = catalog.recipes.find((r) => r.id === ref.recipeId);
		if (recipe) {
			openRecipe(recipe, catalog.category as RecipeCategory);
			break;
		}
	}
	closeItemPanel(false);
}

/** A place to jump to from "Drops at" or "Fished at": consumed by `+page.svelte`, which owns the tab state. */
export type SpotJump =
	| { kind: "grinding" | "hunting"; spotId: string }
	/** `zone` is a FishingZone.i; null = all the fish's zones. */
	| { kind: "fishing"; fishId: number; zone: number | null };
export const navigateToSpotStore = writable<SpotJump | null>(null);

export function openSpotFromPanel(kind: "grinding" | "hunting", spotId: string): void {
	navigateToSpotStore.set({ kind, spotId });
	closeItemPanel(false);
}

export function openFishFromPanel(fishId: number, zone: number | null): void {
	navigateToSpotStore.set({ kind: "fishing", fishId, zone });
	closeItemPanel(false);
}
