/**
 * Recipe repository service - loads and manages recipe data
 * Ported from BdoLifeCompanion.Services.RecipeRepository
 */

import type { RecipeFile, Recipe, Item, RecipeCategory, Workshop } from "$lib/models/recipe.js";
import { RecipeCatalog } from "$lib/models/recipe-catalog.js";
import { addGroupMembers, mergeDuplicateSlots } from "./recipe-ingredients";
import { iconFileName } from "./furniture-icons";
import { parseFurnitureKindsFile } from "./furniture-kinds";

export class RecipeRepository {
	/**
	 * Load recipe catalog from JSON data
	 */
	async loadFromUrl(url: string): Promise<RecipeCatalog> {
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to load recipes from ${url}: ${response.statusText}`);
		}

		const file: RecipeFile = await response.json();
		return this.buildCatalog(file);
	}

	/**
	 * Load recipe catalog from a specific category
	 */
	async loadCategory(category: RecipeCategory): Promise<RecipeCatalog> {
		const catalog = await this.loadFromUrl(`/data/recipes/${category}.json`);
		if (category !== "furniture") return catalog;
		const kinds = await this.loadFurnitureKinds();
		if (!kinds) return catalog;
		return new RecipeCatalog(catalog.category, catalog.recipes, catalog.itemsById, catalog.workshops, catalog.source, kinds);
	}

	/** The furniture kinds file: null when it is missing (public build) or broken. Never fails the catalog. */
	private async loadFurnitureKinds() {
		try {
			const response = await fetch("/data/recipes/furniture-kinds.json");
			if (!response.ok) return null;
			return parseFurnitureKindsFile(await response.json());
		} catch {
			return null;
		}
	}

	/**
	 * Load all recipe catalogs
	 */
	async loadAll(): Promise<Map<string, RecipeCatalog>> {
		const categories: RecipeCategory[] = ["cooking", "alchemy", "draughts"];
		const catalogs = new Map<string, RecipeCatalog>();
		const groupsLoading = this.loadGroups();

		await Promise.all(
			categories.map(async (category) => {
				const catalog = await this.loadCategory(category);
				catalogs.set(category, catalog);
			})
		);

		// Furniture is loaded on its own: the public build ships no game data, so a missing or
		// empty file must never fail the three categories above. No recipes = no catalog entry,
		// and the Furniture tab stays hidden.
		const furniture = await this.loadOptionalCategory("furniture");
		if (furniture) catalogs.set("furniture", furniture);

		// Processing the same way: the public build ships no game data, and an absent file means
		// no catalog (the Planner and the item panel simply see no processing recipes).
		const processing = await this.loadOptionalCategory("processing");
		if (processing) catalogs.set("processing", processing);

		addGroupMembers(catalogs.values(), await groupsLoading);
		return catalogs;
	}

	/** The ingredient groups: empty when the id file is missing (public build) or broken. Never fails the catalogs. */
	private async loadGroups(): Promise<Record<string, { members: string[] }>> {
		try {
			const response = await fetch("/data/items/item-ids.json");
			return response.ok ? ((await response.json())?.groups ?? {}) : {};
		} catch {
			return {};
		}
	}

	/** A category that may be absent: null when the file is missing, unreadable or has no recipes. */
	async loadOptionalCategory(category: RecipeCategory): Promise<RecipeCatalog | null> {
		try {
			const catalog = await this.loadCategory(category);
			return catalog.recipes.length > 0 ? catalog : null;
		} catch {
			return null;
		}
	}

	/**
	 * Build catalog from recipe file data
	 */
	private buildCatalog(rawFile: RecipeFile): RecipeCatalog {
		// One slot per material: a recipe listing a material twice needs the sum.
		const file: RecipeFile = { ...rawFile, recipes: mergeDuplicateSlots(rawFile.recipes) };
		// Furniture and processing recipes carry no `image`: their icon is the output's file name by the
		// shared rule (a missing file hides itself in the views and leaves the empty tile).
		if (file.category === "furniture" || file.category === "processing") {
			file.recipes = file.recipes.map((r) => (r.image ? r : { ...r, image: this.convertItemIdToImagePath(r.name) }));
		}
		const itemsById = new Map<string, Item>();

		// Add explicit items from JSON (case-insensitive keys) if they exist
		if (file.items && Array.isArray(file.items)) {
			for (const item of file.items) {
				itemsById.set(item.id.toLowerCase(), item);
			}
		}

		// Auto-generate items from recipe ingredients (including alternatives)
		const allIngredientIds = new Set<string>();
		for (const recipe of file.recipes) {
			for (const ingredient of recipe.ingredients) {
				allIngredientIds.add(ingredient.itemId);
				if (ingredient.alternatives && Array.isArray(ingredient.alternatives)) {
					for (const alt of ingredient.alternatives) {
						if (typeof alt === 'object' && alt !== null && alt.itemId) {
							allIngredientIds.add(alt.itemId);
						}
					}
				}
			}
		}

		// Ingredients that are themselves recipe outputs (e.g. "Pan-fried Oyster"
		// inside Margoria Seafood Meal) use that recipe's own icon — the filename
		// guess below breaks on hyphenated names.
		const recipeImageByName = new Map<string, string>();
		for (const recipe of file.recipes) {
			if (recipe.image) recipeImageByName.set(recipe.name.toLowerCase(), recipe.image);
		}

		// Generate items for ingredients not explicitly defined
		for (const ingredientId of allIngredientIds) {
			const lowerCaseId = ingredientId.toLowerCase();
			const underscoreId = lowerCaseId.replace(/ /g, "_");

			// Skip if already defined explicitly (check both space and underscore variants)
			if (itemsById.has(lowerCaseId) || itemsById.has(underscoreId)) {
				continue;
			}

			// Recipe icon if the ingredient is a recipe output, else guess from the ID
			const imagePath = recipeImageByName.get(lowerCaseId) ?? this.convertItemIdToImagePath(ingredientId);

			itemsById.set(lowerCaseId, {
				id: ingredientId,
				name: ingredientId,
				image: imagePath,
			});
		}

		const workshops = new Map<string, Workshop>();
		for (const w of file.workshops ?? []) workshops.set(w.id, w);

		return new RecipeCatalog(file.category, file.recipes, itemsById, workshops, file.source);
	}

	/**
	 * Convert item ID to image path: "items/" + the shared file-name rule (spaces to underscores,
	 * apostrophes and colons removed, ".png"). See iconFileName.
	 */
	convertItemIdToImagePath(itemId: string): string {
		return `items/${iconFileName(itemId)}`;
	}
}

/**
 * Singleton instance
 */
export const recipeRepository = new RecipeRepository();
