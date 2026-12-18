/**
 * My workshops (Furniture W4, docs/WORKSHOP_CRAFTING_DESIGN.md "W4: My workshops"): the houses the player
 * has set as a workshop and their levels, and what that puts in reach. Pure: no stores, no messages.
 *
 * The setting is `my_workshops`: furniture.json workshop id -> level. Absent = not mine. A house of level N
 * crafts every recipe whose entry there is at level N or below (the shipped "Up to level" rule). A saved
 * level above the house's `maxLevel` (a re-import lowered it) counts as the top level. Ids the data no
 * longer has are kept (listed in the panel with Remove); `kind:<type>` keys are W5's and are left alone.
 */
import type { Recipe, Workshop } from "$lib/models/recipe";

export type MyWorkshops = Readonly<Record<string, number>>;
type WorkshopTable = ReadonlyMap<string, Workshop>;
type CraftedAtEntry = { workshop: string; level: number };

/** W5 keys a workshop type (no house list) as "kind:<type>" in the same map. */
export const KIND_KEY_PREFIX = "kind:";

/** Reach of one `craftedAt` entry: your house at a high enough level, your house too low, or not yours. */
export type Reach = "yours" | "low" | "none";

/** A saved value that is a level at all (a whole number from 1). */
function savedLevel(owned: MyWorkshops, id: string): number | null {
	const v = owned[id];
	if (typeof v !== "number" || !Number.isFinite(v)) return null;
	const level = Math.floor(v);
	return level >= 1 ? level : null;
}

/**
 * The level that counts for a house: the saved level, capped at the house's top level. Null when the
 * house is not yours, or when the data has no such house.
 */
export function ownedLevel(owned: MyWorkshops, id: string, workshops: WorkshopTable): number | null {
	const level = savedLevel(owned, id);
	const w = workshops.get(id);
	if (level === null || !w) return null;
	return Math.min(level, w.maxLevel);
}

export function entryReach(entry: CraftedAtEntry, owned: MyWorkshops, workshops: WorkshopTable): Reach {
	const level = ownedLevel(owned, entry.workshop, workshops);
	if (level === null) return "none";
	return level >= entry.level ? "yours" : "low";
}

/** The "In my workshops" condition for one entry: a house you set can craft it at its level. */
export function entryInReach(entry: CraftedAtEntry, owned: MyWorkshops, workshops: WorkshopTable): boolean {
	return entryReach(entry, owned, workshops) === "yours";
}

export function recipeInReach(recipe: Recipe, owned: MyWorkshops, workshops: WorkshopTable): boolean {
	return (recipe.craftedAt ?? []).some((c) => entryInReach(c, owned, workshops));
}

/** Recipes some house of yours can craft at the level you set for it. */
export function recipesInReach(recipes: readonly Recipe[], owned: MyWorkshops, workshops: WorkshopTable): Recipe[] {
	return recipes.filter((r) => recipeInReach(r, owned, workshops));
}

/** The houses you set that the data has, in data order. */
export function ownedHouses(owned: MyWorkshops, workshops: WorkshopTable): Workshop[] {
	return [...workshops.values()].filter((w) => ownedLevel(owned, w.id, workshops) !== null);
}

/** "My workshops (N)": houses set that the data still has. */
export function ownedHouseCount(owned: MyWorkshops, workshops: WorkshopTable): number {
	return ownedHouses(owned, workshops).length;
}

/** Regions with a house of yours, in data order. */
export function ownedRegions(owned: MyWorkshops, workshops: WorkshopTable): string[] {
	const out: string[] = [];
	for (const w of ownedHouses(owned, workshops)) if (!out.includes(w.region)) out.push(w.region);
	return out;
}

/** Saved ids the furniture data no longer has (an import renamed or removed them). W5 `kind:` keys are not orphans. */
export function orphanEntries(owned: MyWorkshops, workshops: WorkshopTable): { id: string; level: number }[] {
	return Object.keys(owned)
		.filter((id) => !id.startsWith(KIND_KEY_PREFIX) && !workshops.has(id))
		.sort()
		.map((id) => ({ id, level: owned[id] }));
}

export interface HouseReach {
	/** Recipes this house crafts at any level. */
	total: number;
	/** Of those, the recipes at or below the level that counts (0 when not yours). */
	at: number;
	/** The level that counts (capped at the top level), or null when not yours. */
	level: number | null;
	/** The next level that unlocks something, and how many recipes it adds; null at the top or when not yours. */
	next: { level: number; adds: number } | null;
}

/** "12 of 95 recipes at level 2 · level 3 adds 15" for one house. */
export function houseReach(recipes: readonly Recipe[], workshop: Workshop, owned: MyWorkshops, workshops: WorkshopTable): HouseReach {
	const levels: number[] = [];
	for (const r of recipes) {
		const entry = (r.craftedAt ?? []).find((c) => c.workshop === workshop.id);
		if (entry) levels.push(entry.level);
	}
	const level = ownedLevel(owned, workshop.id, workshops);
	if (level === null) return { total: levels.length, at: 0, level: null, next: null };
	const at = levels.filter((l) => l <= level).length;
	const above = levels.filter((l) => l > level);
	if (above.length === 0) return { total: levels.length, at, level, next: null };
	const nextLevel = Math.min(...above);
	return { total: levels.length, at, level, next: { level: nextLevel, adds: above.filter((l) => l === nextLevel).length } };
}

/**
 * Houses with exactly the same recipes at the same levels ("Same recipes as ..."): each house id maps to
 * the other houses of its group, in data order. A house that shares its list with no other is absent.
 */
export function sameRecipeHouses(recipes: readonly Recipe[], workshops: WorkshopTable): Map<string, Workshop[]> {
	const lists = new Map<string, string[]>();
	for (const r of recipes) {
		for (const c of r.craftedAt ?? []) {
			if (!workshops.has(c.workshop)) continue;
			const list = lists.get(c.workshop) ?? [];
			list.push(`${r.id}@${c.level}`);
			lists.set(c.workshop, list);
		}
	}
	const groups = new Map<string, Workshop[]>();
	for (const w of workshops.values()) {
		const list = lists.get(w.id);
		if (!list || list.length === 0) continue;
		const key = [...list].sort().join("|");
		const group = groups.get(key) ?? [];
		group.push(w);
		groups.set(key, group);
	}
	const out = new Map<string, Workshop[]>();
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		for (const w of group) out.set(w.id, group.filter((o) => o.id !== w.id));
	}
	return out;
}

/**
 * The other usages of the same house: the data lists one house twice when it can be set up as two
 * workshop types (Morning Light Yukjo Street 3: Furniture and Old Moon). Same house name, same region.
 */
export function otherUsages(workshops: WorkshopTable, id: string): Workshop[] {
	const w = workshops.get(id);
	if (!w) return [];
	return [...workshops.values()].filter((o) => o.id !== id && o.house === w.house && o.region === w.region);
}

/**
 * The map after setting a house's level (`null` = not mine). A level on one usage of a house clears the
 * other usages (`clears`): a house is one workshop at a time. Other keys (orphans, `kind:`) are untouched.
 */
export function withWorkshopLevel(current: MyWorkshops, id: string, level: number | null, clears: readonly string[] = []): Record<string, number> {
	const next: Record<string, number> = { ...current };
	if (level === null || !Number.isFinite(level) || level < 1) {
		delete next[id];
		return next;
	}
	next[id] = Math.floor(level);
	for (const other of clears) if (other !== id) delete next[other];
	return next;
}
