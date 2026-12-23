/**
 * Processing tab: one row per ITEM, built from the processing recipes (docs/CRAFTING_DATA_DESIGN.md §10).
 * Pure, no stores and no messages: the component resolves labels and feeds in what it knows
 * (the Planner's existing recipes, stock, used-in counts, favorites).
 *
 * Rules (owner, 2026-12-14):
 *  - an item's default way is the one the Planner uses: the pinned `primary`, else the first way that
 *    melts nothing, else (a gear-only item) the first way in the file. An existing recipe (cooking,
 *    alchemy, draughts, furniture) always wins as the item's recipe, and the processing ways stay below it;
 *  - ways that melt gear are hidden unless the switch is on; an item with no shown way is not listed;
 *  - search matches the item name and the inputs of its processing ways (not an existing recipe's);
 *  - the Method filter keeps an item that has a shown way of that method;
 *  - "Can process" counts the recipe the row shows, so row and card never disagree.
 */

import type { ProcessingMethod, Recipe } from "$lib/models/recipe";
import { inventoryKey } from "./inventory-keys";
import { isCrystalName } from "./crystal-filter";
import { compareProfit } from "./market-prices";
import { nameMatches } from "./recipe-renames";
import { exactRecipeMatchesFirst } from "./exact-product-search";

export type ProcessingSort = "used" | "az" | "profit";

export interface ProcessingFilter {
	/** A method, or "all". */
	method: "all" | ProcessingMethod;
	sort: ProcessingSort;
	/** Show the ways that melt gear (weapons and armour). Off by default. */
	showGear: boolean;
	/** Only items whose name is a crystal (services/crystal-filter.ts). */
	crystalsOnly: boolean;
	/** The card's "Other ways" list is open. */
	otherWaysOpen: boolean;
}

export const DEFAULT_PROCESSING_FILTER: ProcessingFilter = { method: "all", sort: "used", showGear: false, crystalsOnly: false, otherWaysOpen: false };

export const PROCESSING_METHODS: readonly ProcessingMethod[] = [
	"heating",
	"chopping",
	"drying",
	"filtering",
	"grinding",
	"shaking",
	"simple-alchemy",
	"simple-cooking",
];

/** What "Clear filters" resets: the method, the gear switch and Crystals (sort and the open list are not filters). */
export function isProcessingFilterActive(f: ProcessingFilter): boolean {
	return f.method !== "all" || f.showGear || f.crystalsOnly;
}

/** The recipe an item already has outside processing (the Planner's one). */
export interface ExistingRecipe {
	recipe: Recipe;
	category: string;
}

export interface ProcessingItem {
	key: string;
	name: string;
	/** Every processing recipe that makes the item, in the file's order. */
	ways: Recipe[];
	/** The processing way the Planner defaults to. */
	defaultWay: Recipe;
	existing: ExistingRecipe | null;
	/** The recipe the item stands for: the existing one, else the default way. Favorites key on its id. */
	defaultRecipe: Recipe;
}

/** The default among an item's processing ways: flagged `primary`, else the first that melts no gear, else the first. */
export function pickDefaultWay(ways: readonly Recipe[]): Recipe {
	return ways.find((w) => w.primary === true) ?? ways.find((w) => w.meltsGear !== true) ?? ways[0];
}

export function buildProcessingItems(
	recipes: readonly Recipe[],
	findExisting: (name: string) => ExistingRecipe | null,
): ProcessingItem[] {
	const byKey = new Map<string, Recipe[]>();
	for (const r of recipes) {
		const key = inventoryKey(r.name);
		const list = byKey.get(key);
		if (list) list.push(r);
		else byKey.set(key, [r]);
	}
	const items: ProcessingItem[] = [];
	for (const [key, ways] of byKey) {
		const defaultWay = pickDefaultWay(ways);
		const existing = findExisting(ways[0].name);
		items.push({ key, name: ways[0].name, ways, defaultWay, existing, defaultRecipe: existing?.recipe ?? defaultWay });
	}
	return items;
}

/** The ways the list and the card show: every way, or the ones that melt nothing. */
export function shownWays(item: ProcessingItem, showGear: boolean): Recipe[] {
	return showGear ? item.ways : item.ways.filter((w) => w.meltsGear !== true);
}

/** Number of processing ways of the item that melt gear (the card's "N more ways melt gear"). */
export function gearWayCount(item: ProcessingItem): number {
	let n = 0;
	for (const w of item.ways) if (w.meltsGear === true) n++;
	return n;
}

/** The ways of an item other than the one shown, those it can make now first, then the file's order. */
export function orderWays(ways: readonly Recipe[], canMake: (r: Recipe) => number): Recipe[] {
	const can: Recipe[] = [];
	const rest: Recipe[] = [];
	for (const w of ways) (canMake(w) > 0 ? can : rest).push(w);
	return [...can, ...rest];
}

export function wayUsesInput(way: Recipe, queryLower: string): boolean {
	return way.ingredients.some((i) => nameMatches(i.itemId, queryLower));
}

function wayUsesExactInput(way: Recipe, queryLower: string): boolean {
	return way.ingredients.some((i) => i.itemId.toLowerCase() === queryLower);
}

/** "×3" or "×1–4": the card and the rows. An en dash, never a hyphen. */
export function yieldRange(way: Recipe): string {
	const lo = way.outputAmount ?? 1;
	const hi = way.outputAmountMax;
	return hi !== undefined && hi > lo ? `${lo}–${hi}` : String(lo);
}

// ── The list ──

export interface ProcessingRow {
	item: ProcessingItem;
	/** What the row shows: the existing recipe, a way a search or the Method filter led to, or the default way. */
	recipe: Recipe;
	/** The row shows a processing way (not the item's existing recipe). */
	isWay: boolean;
	/** The shown way is not the default: the search or the Method filter came through it. */
	via: boolean;
	/** Shown ways that count (the Method filter applied). */
	ways: Recipe[];
	/** `ways` minus the one the row shows. */
	otherWays: number;
	canProcess: number;
	usedIn: number;
	melts: boolean;
	/** Market price of the item, or null (no price, or no `profitOf` given). */
	profit: number | null;
}

export interface ProcessingQuery {
	query: string;
	favoritesOnly: boolean;
	favorites: ReadonlySet<string>;
	craftableOnly: boolean;
	filter: ProcessingFilter;
	canMake: (recipe: Recipe) => number;
	usedIn: (name: string) => number;
	/** Market price of an item by name (profit). Absent: every item is unpriced. */
	profitOf?: (name: string) => number | null;
}

export interface ProcessingList {
	rows: ProcessingRow[];
	/** Rows with the Method filter left out: what "Show all methods" would give. */
	allMethods: number;
	/** Per method: items that would be listed if the Method filter were that method. */
	methodCounts: Map<ProcessingMethod, number>;
	/** Sum of the counted ways of the listed rows. */
	wayTotal: number;
}

interface Evaluated {
	ways: Recipe[];
	recipe: Recipe;
	isWay: boolean;
	via: boolean;
}

function evaluate(item: ProcessingItem, ways: Recipe[], inputQuery: string, allMethods: boolean): Evaluated | null {
	if (ways.length === 0) return null;

	// What the row shows. The item's existing recipe stands unless a way led here.
	if (inputQuery) {
		const preferred = item.existing ? null : item.defaultWay;
		let pick: Recipe | null = null;
		let pickedExact = false;
		for (const way of ways) {
			if (!wayUsesInput(way, inputQuery)) continue;
			const exact = wayUsesExactInput(way, inputQuery);
			if (!pick || (exact && !pickedExact) || (exact === pickedExact && way === preferred)) {
				pick = way;
				pickedExact = exact;
			}
			if (pickedExact && (!preferred || pick === preferred)) break;
		}
		if (!pick) return null;
		return { ways, recipe: pick, isWay: true, via: pick !== item.defaultWay || item.existing !== null };
	}
	if (item.existing && allMethods) return { ways, recipe: item.existing.recipe, isWay: false, via: false };
	if (item.existing) return { ways, recipe: ways[0], isWay: true, via: true };
	const def = ways.includes(item.defaultWay) ? item.defaultWay : ways[0];
	return { ways, recipe: def, isWay: true, via: def !== item.defaultWay };
}

/** The Processing list: filtered, counted and sorted. */
export function processingList(items: readonly ProcessingItem[], opts: ProcessingQuery): ProcessingList {
	const q = opts.query.trim().toLowerCase();
	const f = opts.filter;
	const canCache = new Map<string, number>();
	const can = (r: Recipe): number => {
		let n = canCache.get(r.id);
		if (n === undefined) {
			n = opts.canMake(r);
			canCache.set(r.id, n);
		}
		return n;
	};
	const passesCraftable = (ev: Evaluated | null): ev is Evaluated =>
		ev !== null && (!opts.craftableOnly || can(ev.recipe) > 0);

	const rows: ProcessingRow[] = [];
	let allMethods = 0;
	const methodCounts = new Map<ProcessingMethod, number>();
	for (const item of items) {
		if (f.crystalsOnly && !isCrystalName(item.name)) continue;
		if (opts.favoritesOnly && !opts.favorites.has(item.defaultRecipe.id)) continue;
		const shown = shownWays(item, f.showGear);
		const inputQuery = q && !nameMatches(item.name, q) ? q : "";
		const base = evaluate(item, shown, inputQuery, true);
		if (!base) continue;
		const basePasses = passesCraftable(base);
		if (basePasses) allMethods++;
		let ev = f.method === "all" && basePasses ? base : null;
		// Each method this item has a shown way for, under the same search and toggles.
		const waysByMethod = new Map<ProcessingMethod, Recipe[]>();
		for (const w of shown) {
			if (!w.method) continue;
			const ways = waysByMethod.get(w.method);
			if (ways) ways.push(w);
			else waysByMethod.set(w.method, [w]);
		}
		for (const [method, ways] of waysByMethod) {
			const methodResult = ways.length === shown.length && !item.existing
				? base
				: evaluate(item, ways, inputQuery, false);
			if (!passesCraftable(methodResult)) continue;
			methodCounts.set(method, (methodCounts.get(method) ?? 0) + 1);
			if (method === f.method) ev = methodResult;
		}

		if (!ev) continue;
		rows.push({
			item,
			recipe: ev.recipe,
			isWay: ev.isWay,
			via: ev.via,
			ways: ev.ways,
			otherWays: ev.ways.length - (ev.isWay ? 1 : 0),
			canProcess: can(ev.recipe),
			usedIn: opts.usedIn(item.name),
			melts: ev.isWay && ev.recipe.meltsGear === true,
			profit: opts.profitOf ? opts.profitOf(item.name) : null,
		});
	}

	if (f.sort === "used") rows.sort((a, b) => b.usedIn - a.usedIn || a.item.name.localeCompare(b.item.name));
	else if (f.sort === "profit")
		rows.sort((a, b) => compareProfit(a.profit, b.profit) || a.item.name.localeCompare(b.item.name));
	else rows.sort((a, b) => a.item.name.localeCompare(b.item.name));

	return {
		rows: exactRecipeMatchesFirst(rows, q, (r) => r.item.name, (r, query) =>
			r.ways.some((way) => wayUsesExactInput(way, query)),
		),
		allMethods,
		methodCounts,
		wayTotal: rows.reduce((n, r) => n + r.ways.length, 0),
	};
}

/** Items that would match through ways that melt gear: the empty list's "N items match through ways that melt gear". */
export function gearOnlyMatchCount(items: readonly ProcessingItem[], opts: ProcessingQuery): number {
	if (opts.filter.showGear) return 0;
	return processingList(items, { ...opts, filter: { ...opts.filter, showGear: true } }).rows.length;
}

/**
 * Items whose NAME matches the search but that the gear switch hides (every way melts gear): the
 * list's "X itself is made only by melting gear". Empty with the switch on or no search.
 */
export function hiddenByGear(items: readonly ProcessingItem[], query: string, showGear: boolean): ProcessingItem[] {
	const q = query.trim().toLowerCase();
	if (showGear || q === "") return [];
	return items.filter((it) => nameMatches(it.name, q) && shownWays(it, false).length === 0);
}
