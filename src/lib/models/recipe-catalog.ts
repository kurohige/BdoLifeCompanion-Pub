/**
 * Recipe catalog - container for recipes and items
 * Ported from BdoLifeCompanion.Models.RecipeCatalog
 */

import type { Recipe, Item, Workshop } from "./recipe.js";
import type { FurnitureKind } from "$lib/services/furniture-kinds";

export class RecipeCatalog {
	constructor(
		public readonly category: string,
		public readonly recipes: Recipe[],
		public readonly itemsById: Map<string, Item>,
		/** Furniture only: the houses that craft the recipes, looked up by id. */
		public readonly workshops: Map<string, Workshop> = new Map(),
		/** The data's source, when the file names one (furniture). */
		public readonly source?: { name: string; fetched?: string },
		/** Furniture only: recipe id -> kind. null when the kinds file is missing or broken (the Kind chip is hidden). */
		public readonly kinds: Map<string, FurnitureKind> | null = null
	) {}

	/**
	 * Get item by ID with fuzzy matching for underscores/spaces
	 */
	itemFor(id: string): Item {
		// Try exact match first (case-insensitive)
		const lowerCaseId = id.toLowerCase();
		for (const [key, item] of this.itemsById.entries()) {
			if (key.toLowerCase() === lowerCaseId) {
				return item;
			}
		}

		// Try with underscores replaced by spaces
		const withSpaces = id.replace(/_/g, " ");
		for (const [key, item] of this.itemsById.entries()) {
			if (key.toLowerCase() === withSpaces.toLowerCase()) {
				return item;
			}
		}

		// Try with spaces replaced by underscores
		const withUnderscores = id.replace(/ /g, "_");
		for (const [key, item] of this.itemsById.entries()) {
			if (key.toLowerCase() === withUnderscores.toLowerCase()) {
				return item;
			}
		}

		// Fallback: create item with normalized name (spaces instead of underscores)
		const normalizedName = id.replace(/_/g, " ");
		return {
			id,
			name: normalizedName,
		};
	}
}
