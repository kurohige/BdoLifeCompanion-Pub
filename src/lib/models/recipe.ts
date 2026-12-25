/**
 * Recipe data models
 * Ported from BdoLifeCompanion.Models.RecipeModels
 */

export interface RecipeFile {
	version: number;
	category: string;
	recipes: Recipe[];
	items?: Item[];
	/** Furniture only: the houses that craft the recipes (docs/WORKSHOP_CRAFTING_DESIGN.md). */
	workshops?: Workshop[];
	/** Where the data comes from (furniture): shown as a credit in About. */
	source?: { name: string; fetched?: string };
}

/** A house set up as a workshop. `Recipe.craftedAt[].workshop` is a `Workshop.id`. */
export interface Workshop {
	id: string;
	house: string;
	region: string;
	town?: string;
	type: "furniture" | "old-moon" | "specialty";
	/** The specialty's name (Florin, Tarif, Grana, ...) when `type` is "specialty". */
	label?: string;
	cpBuilding: number;
	cpTotal: number;
	maxLevel: number;
}

export interface Recipe {
	id: string;
	name: string;
	category: string;
	image?: string;
	ingredients: IngredientRef[];
	bdolytics_id?: number;
	altNames?: string[];
	effect?: string;
	duration?: string;
	tags?: string[];
	/** Furniture only: where the recipe can be crafted and from which workshop level. */
	craftedAt?: { workshop: string; level: number }[];
	/** Furniture only: the game lists several possible results for this recipe and does not say which. Source: scripts/furniture-result-variants.json. */
	resultVariants?: { gameId: number; image?: string }[];
	/** Processing only. A key; the label comes from processing_method_<id> in messages. */
	method?: ProcessingMethod;
	/** Processing: items made per action, the LOWER number of a range. Absent = 1. */
	outputAmount?: number;
	/** Processing: the upper number of a range ("1-4"). Display only, never counted. */
	outputAmountMax?: number;
	/** Processing: a second or rare result, `amountMax` the upper number of a range. Shown, never counted in the yield. */
	byproducts?: { itemId: string; amount: number; amountMax?: number; gameId?: number }[];
	/** Processing: the game id of the main output item, as the bdocodex export gives it. Build-time input of item-ids.json; the app reads names. */
	outputGameId?: number;
	/** Processing: the owner's pick among several recipes for one output (scripts/processing-primary-overrides.json). */
	primary?: boolean;
	/**
	 * Processing: an input is an equipment piece (a weapon or armour melted down; judged by icon
	 * folder). The Planner never defaults to such a recipe for its output name, unless `primary`
	 * pins it. It stays indexed by its own id, in the catalog and in the item panel.
	 */
	meltsGear?: boolean;
	/** The source's own recipe id, for tracing an import. Never a key, never matched on. */
	sourceId?: number;
}

export interface AlternativeIngredient {
	itemId: string;
	amount: number;
}

export interface IngredientRef {
	itemId: string;
	amount: number;
	/** Processing only: the game id the bdocodex export gives this item. Build-time input of item-ids.json; the app reads `itemId`. */
	gameId?: number;
	alternatives?: AlternativeIngredient[];
	/**
	 * Names of the items a group slot ("Meat", "Flour") accepts, set at load from item-ids.json.
	 * For search only: they have no amount, so they never count as stock (see recipe-stock.ts).
	 */
	groupMembers?: string[];
}

export interface Item {
	id: string;
	name: string;
	image?: string;
}

/**
 * Type for recipe categories
 */
export type RecipeCategory = "cooking" | "alchemy" | "draughts" | "furniture" | "processing";

export type ProcessingMethod =
	| "heating"
	| "chopping"
	| "drying"
	| "filtering"
	| "grinding"
	| "shaking"
	| "simple-alchemy"
	| "simple-cooking";
