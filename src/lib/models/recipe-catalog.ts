/**
 * Recipe catalog - container for recipes and items
 * Ported from BdoLifeCompanion.Models.RecipeCatalog
 */

import type { Recipe, Item, Workshop } from "./recipe.js";
import type { FurnitureKind } from "$lib/services/furniture-kinds";

export class RecipeCatalog {
	private readonly itemsByLowercaseId: ReadonlyMap<string, Item>;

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
	) {
		// Catalogs receive completed item maps, usually with lowercase keys already.
		this.itemsByLowercaseId = itemsById;
		for (const key of itemsById.keys()) {
			if (key === key.toLowerCase()) continue;
			const normalized = new Map<string, Item>();
			for (const [id, item] of itemsById) {
				const lowercaseId = id.toLowerCase();
				if (!normalized.has(lowercaseId)) normalized.set(lowercaseId, item);
			}
			this.itemsByLowercaseId = normalized;
			break;
		}
	}

	/**
	 * Get item by ID with fuzzy matching for underscores/spaces
	 */
	itemFor(id: string): Item {
		const exact = this.itemsByLowercaseId.get(id.toLowerCase());
		if (exact) return exact;

		const withSpaces = id.replace(/_/g, " ");
		return this.itemsByLowercaseId.get(withSpaces.toLowerCase())
			?? this.itemsByLowercaseId.get(id.replace(/ /g, "_").toLowerCase())
			?? { id, name: withSpaces };
	}
}
