/**
 * Crafting planner data models
 * Used by the planner store for tree resolution, shopping lists, and step tracking.
 */

import type { ProcessingMethod, RecipeCategory } from "./recipe.js";

/** Physical items reserved for whole batches, separate from editable direct stock. */
export interface PlannedSubstitute {
	name: string;
	quantity: number;
}

/** Recursive dependency tree node */
export interface PlannerNode {
	id: string;
	name: string;
	/** The item name its stock is read and written under. Never the id: a recipe's id can mean another item. */
	stockName: string;
	substitutes?: PlannedSubstitute[];
	image?: string;
	category?: RecipeCategory;
	quantityNeeded: number;
	quantityPerCraft: number;
	inventoryQuantity: number;
	deficit: number;
	isLeaf: boolean;
	isRecipe: boolean;
	children: PlannerNode[];
	/** Processing nodes only: the method (label key processing_method_<id>), the actions to run and the yield per action. */
	method?: ProcessingMethod;
	crafts?: number;
	outputAmount?: number;
}

/** Ingredient summary within a crafting step */
export interface StepIngredient {
	itemId: string;
	name: string;
	/** See PlannerNode.stockName. */
	stockName: string;
	substitutes?: PlannedSubstitute[];
	amount: number;
	totalAmount: number;
}

/** A single crafting step (one recipe to craft) */
export interface CraftingStep {
	recipeId: string;
	recipeName: string;
	category: RecipeCategory;
	image?: string;
	quantity: number;
	ingredients: StepIngredient[];
	depth: number;
	completed: boolean;
	/** Processing steps only: the method and the actions to run (summed over the plan). */
	method?: ProcessingMethod;
	crafts?: number;
}

/** Aggregated leaf material for the shopping list */
export interface ShoppingListItem {
	itemId: string;
	name: string;
	/** See PlannerNode.stockName. */
	stockName: string;
	substitutes?: PlannedSubstitute[];
	image?: string;
	quantityNeeded: number;
	inventoryQuantity: number;
	deficit: number;
}

/** Persisted plan (saved to data/planner.json) */
export interface CraftingPlan {
	id: string;
	goalRecipeId: string;
	goalRecipeName: string;
	goalCategory: RecipeCategory;
	goalQuantity: number;
	completedSteps: string[];
	createdAt: string;
	updatedAt: string;
}

/** Planner persistence file format */
export interface PlannerFile {
	plans: CraftingPlan[];
}
