/**
 * Furniture tab: the pure filter, ordering and "crafted at" rules (docs/WORKSHOP_CRAFTING_DESIGN.md).
 * No stores and no messages here: the component resolves the labels.
 *
 * A recipe passes when at least one of its `craftedAt` entries is at a workshop that passes the
 * region and type filters, at a level up to the chosen one. Manor only keeps `tags: ["manor"]`.
 * "In my workshops" (W4) adds one condition on that SAME entry: a house you set, at a level that reaches it.
 * Search text and favorites are applied by the shared recipe store before this runs.
 */
import type { Recipe, Workshop } from "$lib/models/recipe";
import { FURNITURE_KINDS, type FurnitureKind } from "./furniture-kinds";
import { entryInReach, entryReach, ownedLevel, type MyWorkshops, type Reach } from "./my-workshops";

export type FurnitureWorkshopType = Workshop["type"];

export interface FurnitureFilter {
	/** A region name, or "all". */
	region: string;
	type: "all" | FurnitureWorkshopType;
	/** A level 1..4 ("up to"), or "all". Level 5 is the top level of some houses, so it equals "all". */
	maxLevel: number | "all";
	manorOnly: boolean;
	/** A furniture kind, or "all". */
	kind: "all" | FurnitureKind;
	/** "In my workshops": only recipes a house you set can craft at its level. Kept for the session, not saved. */
	mine: boolean;
}

export const DEFAULT_FURNITURE_FILTER: FurnitureFilter = { region: "all", type: "all", maxLevel: "all", manorOnly: false, kind: "all", mine: false };

/** No house set: what a caller passes when it does not know the player's workshops. */
const NO_WORKSHOPS: MyWorkshops = {};

/** Recipe id -> kind. A recipe missing from the table counts as "other". */
export type KindTable = ReadonlyMap<string, FurnitureKind>;

export function recipeKind(recipe: Recipe, kinds: KindTable): FurnitureKind {
	return kinds.get(recipe.id) ?? "other";
}

export const FURNITURE_LEVEL_OPTIONS = [1, 2, 3, 4] as const;

export function isFurnitureFilterActive(f: FurnitureFilter): boolean {
	return f.region !== "all" || f.type !== "all" || f.maxLevel !== "all" || f.manorOnly || f.kind !== "all" || f.mine;
}

export function activeFurnitureFilterCount(f: FurnitureFilter): number {
	return Number(f.region !== "all") + Number(f.type !== "all") + Number(f.maxLevel !== "all") + Number(f.manorOnly) + Number(f.kind !== "all") + Number(f.mine);
}

export type WorkshopTable = ReadonlyMap<string, Workshop>;

export function workshopPasses(w: Workshop, f: Pick<FurnitureFilter, "region" | "type">): boolean {
	return (f.region === "all" || w.region === f.region) && (f.type === "all" || w.type === f.type);
}

/** One `craftedAt` entry against the region, type, level and "In my workshops" filters. */
function entryPasses(c: { workshop: string; level: number }, workshops: WorkshopTable, f: FurnitureFilter, owned: MyWorkshops): boolean {
	const w = workshops.get(c.workshop);
	return (
		!!w &&
		workshopPasses(w, f) &&
		(f.maxLevel === "all" || c.level <= f.maxLevel) &&
		(!f.mine || entryInReach(c, owned, workshops))
	);
}

export function recipePasses(recipe: Recipe, workshops: WorkshopTable, f: FurnitureFilter, kinds: KindTable, owned: MyWorkshops = NO_WORKSHOPS): boolean {
	if (f.manorOnly && !recipe.tags?.includes("manor")) return false;
	if (f.kind !== "all" && recipeKind(recipe, kinds) !== f.kind) return false;
	return (recipe.craftedAt ?? []).some((c) => entryPasses(c, workshops, f, owned));
}

export function filterFurniture(recipes: readonly Recipe[], workshops: WorkshopTable, f: FurnitureFilter, kinds: KindTable, owned: MyWorkshops = NO_WORKSHOPS): Recipe[] {
	return recipes.filter((r) => recipePasses(r, workshops, f, kinds, owned));
}

/** Regions in the order the data lists them (the spreadsheet's tab order). */
export function regionsInOrder(workshops: WorkshopTable): string[] {
	const out: string[] = [];
	for (const w of workshops.values()) if (!out.includes(w.region)) out.push(w.region);
	return out;
}

/** Each option replaces its own filter. Supply craftable counts when Craftable now is active. */
export function furnitureMenuCounts(
	recipes: readonly Recipe[],
	workshops: WorkshopTable,
	f: FurnitureFilter,
	kinds: KindTable,
	owned: MyWorkshops = NO_WORKSHOPS,
	craftableById?: ReadonlyMap<string, number>,
) {
	const regions = new Map<string, number>(regionsInOrder(workshops).map((region) => [region, 0]));
	const types: Record<FurnitureWorkshopType, number> = { furniture: 0, "old-moon": 0, specialty: 0 };
	const levels = new Map<number, number>(FURNITURE_LEVEL_OPTIONS.map((level) => [level, 0]));
	const kindCounts = new Map<FurnitureKind, number>(FURNITURE_KINDS.map((kind) => [kind, 0]));
	let regionAll = 0;
	let typeAll = 0;
	let levelAll = 0;
	let kindAll = 0;

	const eligibleRegions = new Set<string>();
	const eligibleTypes = new Set<FurnitureWorkshopType>();
	for (const recipe of recipes) {
		if (f.manorOnly && !recipe.tags?.includes("manor")) continue;
		if (craftableById && !((craftableById.get(recipe.id) ?? 0) > 0)) continue;

		eligibleRegions.clear();
		eligibleTypes.clear();
		const kind = recipeKind(recipe, kinds);
		const kindMatches = f.kind === "all" || kind === f.kind;
		let minLevel = Infinity;
		let matchesWithoutLevel = false;
		let matchesWithoutKind = false;

		// Check the remaining filters on each entry before counting it toward a menu.
		for (const entry of recipe.craftedAt ?? []) {
			const workshop = workshops.get(entry.workshop);
			if (!workshop || (f.mine && !entryInReach(entry, owned, workshops))) continue;
			const regionMatches = f.region === "all" || workshop.region === f.region;
			const typeMatches = f.type === "all" || workshop.type === f.type;
			const levelMatches = f.maxLevel === "all" || entry.level <= f.maxLevel;

			if (kindMatches && levelMatches && typeMatches) eligibleRegions.add(workshop.region);
			if (kindMatches && levelMatches && regionMatches) eligibleTypes.add(workshop.type);
			if (regionMatches && typeMatches) {
				if (levelMatches) matchesWithoutKind = true;
				if (kindMatches) {
					matchesWithoutLevel = true;
					if (entry.level < minLevel) minLevel = entry.level;
				}
			}
		}

		for (const region of eligibleRegions) regions.set(region, (regions.get(region) ?? 0) + 1);
		for (const type of eligibleTypes) types[type]++;
		if (eligibleRegions.size > 0) regionAll++;
		if (eligibleTypes.size > 0) typeAll++;
		if (matchesWithoutLevel) {
			levelAll++;
			for (const level of FURNITURE_LEVEL_OPTIONS) {
				if (minLevel <= level) levels.set(level, (levels.get(level) ?? 0) + 1);
			}
		}
		if (matchesWithoutKind) {
			kindAll++;
			kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
		}
	}

	return { regions, types, levels, kinds: kindCounts, regionAll, typeAll, levelAll, kindAll };
}

/** The distinct workshop types a region has (data order). */
export function typesInRegion(workshops: WorkshopTable, region: string): FurnitureWorkshopType[] {
	const out: FurnitureWorkshopType[] = [];
	for (const w of workshops.values()) if ((region === "all" || w.region === region) && !out.includes(w.type)) out.push(w.type);
	return out;
}

/** The houses of a region, optionally of one type (data order). */
export function workshopsInRegion(workshops: WorkshopTable, region: string): Workshop[] {
	return [...workshops.values()].filter((w) => w.region === region);
}

// ── Ordering ──

/** Sort key that ignores a leading bracket tag ("[Manor] Carpet" sorts under C). */
export function furnitureSortKey(name: string): string {
	return name.replace(/^\s*\[[^\]]*\]\s*/, "").toLowerCase();
}

export function sortFurniture(recipes: readonly Recipe[]): Recipe[] {
	return [...recipes].sort((a, b) => furnitureSortKey(a.name).localeCompare(furnitureSortKey(b.name)) || a.name.localeCompare(b.name));
}

// ── Crafted at ──

export interface CraftedAtRow {
	workshop: Workshop;
	level: number;
	/** True when the row passes the current region, type, level and "In my workshops" filters. */
	matches: boolean;
	/** Your house at a level that reaches it, your house too low, or not yours. */
	reach: Reach;
	/** The level that counts for your house (capped at its top level); null when not yours. */
	owned: number | null;
}

const REACH_RANK: Record<Reach, number> = { yours: 0, low: 1, none: 2 };

/**
 * The rows for a recipe: your houses in reach first, then yours too low, then the shipped order (the
 * houses that match the filters, then the lowest level, then the data order). Entries whose workshop id
 * is unknown are dropped.
 */
export function craftedAtRows(recipe: Recipe, workshops: WorkshopTable, f: FurnitureFilter = DEFAULT_FURNITURE_FILTER, owned: MyWorkshops = NO_WORKSHOPS): CraftedAtRow[] {
	const rows = (recipe.craftedAt ?? []).flatMap((c, index) => {
		const workshop = workshops.get(c.workshop);
		if (!workshop) return [];
		const matches = entryPasses(c, workshops, f, owned);
		return [{ workshop, level: c.level, matches, reach: entryReach(c, owned, workshops), owned: ownedLevel(owned, c.workshop, workshops), index }];
	});
	rows.sort(
		(a, b) => REACH_RANK[a.reach] - REACH_RANK[b.reach] || Number(b.matches) - Number(a.matches) || a.level - b.level || a.index - b.index,
	);
	return rows.map(({ workshop, level, matches, reach, owned: lvl }) => ({ workshop, level, matches, reach, owned: lvl }));
}

/** Number of distinct workshops a recipe is crafted at (an unknown id still counts). */
export function craftedAtCount(recipe: Recipe): number {
	return recipe.craftedAt?.length ?? 0;
}

/**
 * Distinct workshops across a set of recipes. With a filter, only workshops that pass its region and
 * type count, at a level the filter allows (the page head's "N workshops"); with "In my workshops" on,
 * only your houses that reach the recipe.
 */
export function distinctWorkshopCount(recipes: readonly Recipe[], workshops?: WorkshopTable, f?: FurnitureFilter, owned: MyWorkshops = NO_WORKSHOPS): number {
	const seen = new Set<string>();
	for (const r of recipes) {
		for (const c of r.craftedAt ?? []) {
			if (workshops && f && !entryPasses(c, workshops, f, owned)) continue;
			seen.add(c.workshop);
		}
	}
	return seen.size;
}

// ── Labels as keys ──

/** "Ceramics" -> "ceramics", "O'draxxia" -> "odraxxia": the suffix of a furniture_specialty_* key. */
export function specialtyKeyId(label: string | undefined): string | null {
	if (!label) return null;
	const id = label.toLowerCase().replace(/[^a-z]/g, "");
	return id || null;
}

/** Items that tell the player where to get them, by game id (never prose in a data file). */
export const FURNITURE_PERMIT_ITEM_ID = 820901;
