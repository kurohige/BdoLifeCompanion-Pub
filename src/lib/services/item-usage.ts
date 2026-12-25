/**
 * Item usage index: what an item is for, what replaces it, where it drops and how it
 * is obtained, all computed from the app's own data files (docs/ITEM_DATA_DESIGN.md,
 * section 4). Pure, no network, no stores.
 *
 * Everything is keyed by `inventoryKey(name)`, the lowercased display name the whole
 * app already uses. Ingredient groups ("Starch", "Blood 2") are not items: they get an
 * entry with `isGroup` and their members (from item-ids.json) instead.
 *
 * Decisions (owner, 2026-12-13):
 *  - a replacement is a ratio, reduced and grouped by name ("1 for every 3", or the
 *    same amount at 1:1), with the number of recipes it appears in;
 *  - an item used only as a group member points to its group instead of saying
 *    "nothing replaces it";
 *  - "Drops at" is left out for crafted items, kept (even empty) for everything else;
 *  - "how to obtain" falls back to the app's own data: crafted in a category, or gathered.
 */

import type { IngredientRef, Recipe } from "$lib/models/recipe";
import { inventoryKey } from "./inventory-keys";
import { validAlternatives } from "./recipe-stock";
import { FURNITURE_PERMIT_ITEM_ID } from "./furniture-filter";

export interface RecipeRef {
	recipeId: string;
	name: string;
	category: string;
	image?: string;
	/** Processing recipes only: the method id (label key processing_method_<id>). */
	method?: string;
	/** Group slots, in recipe order, on the recipe that makes the item. */
	groupIngredients?: IngredientRef[];
}

/** A processing recipe that makes an item: how, from what, and how many per action. */
export interface ProcessingRef extends RecipeRef {
	/** What goes in, with the amount per action. */
	inputs: Array<{ name: string; amount: number }>;
	/** Items per action (the lower number of the game's range). */
	outputAmount: number;
	/** The upper number of a range, for display only. */
	outputAmountMax?: number;
	/** The recipe the Planner uses for this item (flagged `primary`, else the first one). */
	primary: boolean;
	/** An input is an equipment piece: listed after the recipes that melt nothing. */
	meltsGear: boolean;
}

export interface UsedInEntry extends RecipeRef {
	/** Amount per craft in that recipe. */
	amount: number;
	/** Set when the item sits in the recipe as a substitute: the slot's name ("Starch"). */
	asAlternativeFor?: string;
}

export interface Replacement {
	key: string;
	name: string;
	/** Reduced ratio: `amount` of this one stands in for `per` of the original. */
	amount: number;
	per: number;
	/** Recipes where this replacement appears. */
	recipes: number;
}

export interface ReplacementRow {
	key: string;
	name: string;
	ratios: Replacement[];
}

export interface DropEntry {
	kind: "grinding" | "hunting";
	spotId: string;
	name: string;
	image?: string;
}

export interface ItemUsage {
	key: string;
	/** First spelling seen in the data. */
	name: string;
	isGroup: boolean;
	/** The recipe in a cooking, alchemy, draughts or furniture file. Processing recipes are in `processedBy`. */
	madeBy?: RecipeRef;
	/** Every processing recipe that makes the item, the Planner's primary first, then the file's order. */
	processedBy: ProcessingRef[];
	usedIn: UsedInEntry[];
	replaceableBy: Replacement[];
	/** Keys of the ingredient groups this item is a member of. */
	memberOf: string[];
	dropsAt: DropEntry[];
	gathered: boolean;
	gatheringMethodUnknown?: boolean;
}

export interface GroupInfo {
	key: string;
	label: string;
	members: Array<{ key: string; name: string }>;
}

interface IngredientGroupRow {
	group: GroupInfo;
	amount: number;
	choices: Array<{ key: string; name: string; amount?: number }>;
}

export type Obtain =
	| { kind: "recipe"; category: string; recipe: RecipeRef }
	| { kind: "gathered" }
	| null;

export interface ItemIndex {
	usage: Map<string, ItemUsage>;
	groups: Map<string, GroupInfo>;
	/** Image candidates per key, best first (paths relative to the site root, no leading slash). */
	images: Map<string, string[]>;
	/** Keys the game id map knows. */
	ids: ReadonlySet<string>;
	/** Game id per key (the permit table in furniture-filter.ts is keyed by it). */
	gameIds: ReadonlyMap<string, number>;
	/** Keys marked `kind: "design"` in item-ids.json (a furniture design, used up by the craft). */
	designs: ReadonlySet<string>;
}

// ── Input ──

export interface CatalogInput {
	category: string;
	recipes: Recipe[];
	itemsById?: Map<string, { name: string; image?: string }>;
}
export interface SpotsInput {
	spots: Array<{ id: string; name: string; image?: string; loot: string[] }>;
	items: Record<string, { name: string; image?: string }>;
}
export interface GatheringItemInput {
	name: string;
	image?: string;
	gathering_method?: string;
}
export interface UsageInput {
	catalogs: Iterable<CatalogInput>;
	groups: Record<string, { label: string; members: string[] }>;
	ids: Record<string, number>;
	/** item-ids.json `kinds`: lowercased name -> "design". */
	kinds?: Record<string, string> | null;
	grinding?: SpotsInput | null;
	hunting?: SpotsInput | null;
	gathering?: Record<string, GatheringItemInput> | null;
}

// ── Helpers ──

export function gcd(a: number, b: number): number {
	let x = Math.abs(a);
	let y = Math.abs(b);
	while (y) [x, y] = [y, x % y];
	return x;
}

export function titleCase(key: string): string {
	return key.replace(/\b\w/g, (c) => c.toUpperCase());
}

function emptyUsage(key: string, name: string, isGroup: boolean): ItemUsage {
	return { key, name, isGroup, processedBy: [], usedIn: [], replaceableBy: [], memberOf: [], dropsAt: [], gathered: false };
}

// ── Build ──

export function buildItemIndex(input: UsageInput): ItemIndex {
	const usage = new Map<string, ItemUsage>();
	const images = new Map<string, string[]>();
	const groupKeys = new Set(Object.keys(input.groups).map(inventoryKey));

	const touch = (name: string): ItemUsage => {
		const key = inventoryKey(name);
		let u = usage.get(key);
		if (!u) {
			u = emptyUsage(key, name, groupKeys.has(key));
			usage.set(key, u);
		}
		return u;
	};
	const addImage = (name: string, image: string | undefined) => {
		if (!image) return;
		const key = inventoryKey(name);
		const list = images.get(key);
		if (!list) images.set(key, [image]);
		else if (!list.includes(image)) list.push(image);
	};

	const catalogs = [...input.catalogs];

	// Image candidates in preference order: a recipe's own icon, the catalog's item
	// image (what the ingredient rows show), then the gathering, grinding and hunting
	// icons (Corn, Barley and Sweet Potato exist only under gathering/).
	for (const catalog of catalogs) for (const recipe of catalog.recipes) addImage(recipe.name, recipe.image);
	for (const catalog of catalogs) {
		if (!catalog.itemsById) continue;
		for (const item of catalog.itemsById.values()) addImage(item.name, item.image);
	}

	for (const catalog of catalogs) {
		for (const recipe of catalog.recipes) {
			const ref: RecipeRef = {
				recipeId: recipe.id,
				name: recipe.name,
				category: catalog.category,
				image: recipe.image,
				...(recipe.method ? { method: recipe.method } : {}),
			};
			const made = touch(recipe.name);
			const groupIngredients = recipe.ingredients.filter((ing) => groupKeys.has(inventoryKey(ing.itemId)));
			const outputRef = groupIngredients.length > 0 ? { ...ref, groupIngredients } : ref;
			if (catalog.category === "processing") {
				made.processedBy.push({
					...outputRef,
					inputs: recipe.ingredients.map((i) => ({ name: i.itemId, amount: i.amount })),
					outputAmount: recipe.outputAmount ?? 1,
					...(recipe.outputAmountMax !== undefined ? { outputAmountMax: recipe.outputAmountMax } : {}),
					primary: recipe.primary === true,
					meltsGear: recipe.meltsGear === true,
				});
			} else {
				made.madeBy ??= outputRef;
			}

			for (const ing of recipe.ingredients) addIngredient(ing, ref);
		}
	}

	function addIngredient(ing: IngredientRef, ref: RecipeRef): void {
		const listed = touch(ing.itemId);
		// The listed item is used in the recipe. A same-recipe entry written earlier
		// as somebody's substitute gives way to this direct use.
		const sub = listed.usedIn.findIndex((e) => e.recipeId === ref.recipeId && e.asAlternativeFor !== undefined);
		if (sub >= 0) listed.usedIn.splice(sub, 1);
		if (!listed.usedIn.some((e) => e.recipeId === ref.recipeId)) {
			listed.usedIn.push({ ...ref, amount: ing.amount });
		}

		for (const alt of validAlternatives(ing)) {
			const altUsage = touch(alt.itemId);
			if (!altUsage.usedIn.some((e) => e.recipeId === ref.recipeId)) {
				altUsage.usedIn.push({ ...ref, amount: alt.amount, asAlternativeFor: ing.itemId });
			}
			// A group's members are not "replacements" of the group: they ARE the group.
			if (listed.isGroup) continue;
			const g = gcd(alt.amount, ing.amount);
			if (g === 0) continue;
			const amount = alt.amount / g;
			const per = ing.amount / g;
			const existing = listed.replaceableBy.find((r) => r.key === altUsage.key && r.amount === amount && r.per === per);
			if (existing) existing.recipes++;
			else listed.replaceableBy.push({ key: altUsage.key, name: altUsage.name, amount, per, recipes: 1 });
		}
	}

	if (input.gathering) {
		for (const item of Object.values(input.gathering)) {
			const usage = touch(item.name);
			usage.gathered = true;
			if (item.gathering_method === "unknown") usage.gatheringMethodUnknown = true;
			addImage(item.name, item.image);
		}
	}
	for (const [kind, data] of [
		["grinding", input.grinding],
		["hunting", input.hunting],
	] as const) {
		if (!data) continue;
		for (const spot of data.spots) {
			for (const lootId of spot.loot) {
				const item = data.items[lootId];
				if (!item) continue;
				const u = touch(item.name);
				if (!u.dropsAt.some((d) => d.kind === kind && d.spotId === spot.id)) {
					u.dropsAt.push({ kind, spotId: spot.id, name: spot.name, image: spot.image });
				}
				addImage(item.name, item.image);
			}
		}
	}

	// Groups and their members.
	const groups = new Map<string, GroupInfo>();
	for (const [rawKey, group] of Object.entries(input.groups)) {
		const key = inventoryKey(rawKey);
		const members = group.members.map((memberKey) => {
			const mk = inventoryKey(memberKey);
			const mu = usage.get(mk);
			if (mu && !mu.memberOf.includes(key)) mu.memberOf.push(key);
			else if (!mu) {
				const created = touch(titleCase(mk));
				created.memberOf.push(key);
			}
			return { key: mk, name: usage.get(mk)?.name ?? titleCase(mk) };
		});
		groups.set(key, { key, label: group.label, members });
		// The group has an entry even when no recipe names it.
		const gu = usage.get(key) ?? touch(group.label);
		gu.isGroup = true;
	}

	for (const u of usage.values()) {
		// The flagged primary first, then recipes that melt nothing, then gear ones; Array.sort is
		// stable, so the file's order holds inside each group.
		if (u.processedBy.length > 1) {
			const rank = (p: ProcessingRef) => (p.primary ? 0 : p.meltsGear ? 2 : 1);
			u.processedBy.sort((a, b) => rank(a) - rank(b));
		}
		u.usedIn.sort((a, b) => a.name.localeCompare(b.name));
		u.replaceableBy.sort((a, b) => a.name.localeCompare(b.name) || a.amount / a.per - b.amount / b.per);
	}

	const gameIds = new Map<string, number>();
	for (const [name, id] of Object.entries(input.ids)) gameIds.set(inventoryKey(name), id);
	const designs = new Set<string>();
	for (const [name, kind] of Object.entries(input.kinds ?? {})) if (kind === "design") designs.add(inventoryKey(name));

	return { usage, groups, images, ids: new Set(gameIds.keys()), gameIds, designs };
}

// ── Lookups ──

/** The usage for a name: the indexed entry, or an empty one for a name the data never mentions. */
export function usageFor(index: ItemIndex | null, name: string): ItemUsage {
	const key = inventoryKey(name);
	return index?.usage.get(key) ?? emptyUsage(key, name, false);
}

/** One row per substitute, retaining the indexed order and count of each ratio. */
export function replacementRowsFor(replacements: Replacement[]): ReplacementRow[] {
	const byItem = new Map<string, ReplacementRow>();
	for (const replacement of replacements) {
		const { key, name } = replacement;
		const row = byItem.get(key);
		if (row) row.ratios.push(replacement);
		else byItem.set(key, { key, name, ratios: [replacement] });
	}
	return [...byItem.values()];
}

/** Use amounts from this recipe's slot. The group index supplies display suggestions when absent. */
export function ingredientGroupsFor(index: ItemIndex | null, recipe: RecipeRef | undefined): IngredientGroupRow[] {
	if (!index || !recipe?.groupIngredients) return [];
	return recipe.groupIngredients.flatMap((ingredient) => {
		const group = index.groups.get(inventoryKey(ingredient.itemId));
		if (!group) return [];
		const choices = validAlternatives(ingredient).map(({ itemId, amount }) => {
			const key = inventoryKey(itemId);
			return { key, name: index.usage.get(key)?.name ?? itemId, amount };
		});
		return [{ group, amount: ingredient.amount, choices: choices.length > 0 ? choices : group.members }];
	});
}

/** Recipes that use the item as a listed ingredient: what the recipe list's "Used in" column counts. */
export function directUsedInCount(index: ItemIndex | null, name: string): number {
	const u = index?.usage.get(inventoryKey(name));
	if (!u) return 0;
	let n = 0;
	// Processing recipes count too: the Processing tab opens them (owner, 2026-12-14).
	for (const e of u.usedIn) if (e.asAlternativeFor === undefined) n++;
	return n;
}

/** Use concrete game acquisition text over a generic label for an unknown gathering method. */
export function obtainFor(u: ItemUsage, gameObtain?: string): Obtain {
	if (u.isGroup) return null;
	if (u.madeBy) return { kind: "recipe", category: u.madeBy.category, recipe: u.madeBy };
	if (u.gathered && !(u.gatheringMethodUnknown && gameObtain)) return { kind: "gathered" };
	return null;
}

/**
 * "Drops at" is left out for crafted items and groups; kept, even empty, for the rest. An item that
 * is only processed is treated as crafted unless it also drops somewhere.
 */
export function showDropsFor(u: ItemUsage): boolean {
	if (u.isGroup || u.madeBy) return false;
	return u.processedBy.length === 0 || u.dropsAt.length > 0;
}

/** Groups to point at under "Can be replaced by", for an item with no replacements of its own. */
export function replacementGroupsFor(index: ItemIndex | null, u: ItemUsage): GroupInfo[] {
	if (!index || u.isGroup) return [];
	const out: GroupInfo[] = [];
	for (const key of u.memberOf) {
		const g = index.groups.get(key);
		if (g) out.push(g);
	}
	return out;
}

/** A furniture design: the badge on its ingredient row and the "Design" line in its panel. */
export function isDesignItem(index: ItemIndex | null, name: string): boolean {
	return index?.designs.has(inventoryKey(name)) ?? false;
}

/** Mystical Parchment, the Old Moon crafting permit: its row says where it is bought. */
export function isPermitItem(index: ItemIndex | null, name: string): boolean {
	return index?.gameIds.get(inventoryKey(name)) === FURNITURE_PERMIT_ITEM_ID;
}

/** Image candidates for a name, best first. */
export function imageCandidates(index: ItemIndex | null, name: string): string[] {
	return index?.images.get(inventoryKey(name)) ?? [];
}
