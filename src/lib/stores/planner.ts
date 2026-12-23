/**
 * Crafting planner store — manages plans, tree resolution, shopping lists, and step tracking.
 *
 * Phase 2.1: Cross-catalog recipe index (derived from catalogsStore)
 * Phase 2.2: Tree resolution, shopping list aggregation, step generation, plan management
 */

import { writable, derived, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { toPositiveInt } from "$lib/utils/quantity";
import { stockAlternatives } from "$lib/services/recipe-stock";
import type { IngredientRef, Recipe, RecipeCategory } from "$lib/models/recipe.js";
import type {
	PlannerNode,
	PlannedSubstitute,
	CraftingStep,
	ShoppingListItem,
	CraftingPlan,
} from "$lib/models/planner.js";
import type { RecipeCatalog } from "$lib/models/recipe-catalog.js";
import { catalogsStore } from "./recipes.js";
import { inventoryStore } from "./inventory.js";
import { getHeldQuantity, inventoryKey } from "$lib/services/inventory-keys.js";
import { generateId } from "$lib/utils/id.js";
import { debouncedPendingSave } from "$lib/services/pending-saves";
import { remapPlans } from "$lib/services/recipe-renames";
import { buildRecipeIndex, findRecipeById, type RecipeIndexEntry } from "$lib/services/recipe-index";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { showToast } from "./toast.js";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";

// ============== Types ==============

export type { RecipeIndexEntry };

export type PlannerView = "tree" | "shopping" | "steps";

// ============== Recipe Index (Phase 2.1) ==============

/**
 * Cross-catalog recipe index for O(1) lookups by name or ID. One recipe per name, with an
 * explicit precedence: an existing recipe beats a processing one (see services/recipe-index.ts).
 */
export const recipeIndexStore = derived(catalogsStore, ($catalogs) => buildRecipeIndex($catalogs));

/**
 * All recipes across catalogs, sorted by name (for goal selection dropdown). Processing recipes
 * are not goals until the Processing tab can add them (P2): thousands of variants would bury the rest.
 */
export const allRecipesStore = derived(catalogsStore, ($catalogs) => {
	const recipes: Array<{ recipe: Recipe; category: RecipeCategory }> = [];
	for (const [category, catalog] of $catalogs) {
		if (category === "processing") continue;
		for (const recipe of catalog.recipes) {
			recipes.push({ recipe, category: category as RecipeCategory });
		}
	}
	return recipes.sort((a, b) => a.recipe.name.localeCompare(b.recipe.name));
});

// ============== Helper Functions ==============

/** Look up a recipe by ingredient itemId with fuzzy matching */
function lookupRecipe(
	itemId: string,
	index: Map<string, RecipeIndexEntry>,
): RecipeIndexEntry | undefined {
	const lower = itemId.toLowerCase();
	let entry = index.get(lower);
	if (entry) return entry;

	entry = index.get(lower.replace(/_/g, " "));
	if (entry) return entry;

	entry = index.get(lower.replace(/ /g, "_"));
	return entry;
}

/**
 * Take up to `wanted` of an item from the plan-wide remaining stock. Held stock
 * is spent once across the whole plan: a second branch needing the same item
 * only sees what the first left over.
 */
function takeHeld(
	itemId: string,
	wanted: number,
	inventory: Map<string, number>,
	remaining: Map<string, number>,
): number {
	const key = inventoryKey(itemId);
	const left = remaining.get(key) ?? inventory.get(key) ?? 0;
	const taken = Math.max(0, Math.min(wanted, left));
	remaining.set(key, left - taken);
	return taken;
}

/**
 * Reserve only complete alternative batches, after accounting for whole batches
 * the listed stock can cover. takeHeld then applies direct stock (including a
 * partial amount) to the remaining demand. Never change the inventory itself.
 */
function reserveSubstitutes(
	ingredient: IngredientRef,
	stockName: string,
	crafts: number,
	inventory: Map<string, number>,
	remaining: Map<string, number>,
): { covered: number; substitutes?: PlannedSubstitute[] } {
	if (!ingredient.alternatives?.length || crafts <= 0 || ingredient.amount <= 0) return { covered: 0 };
	const available = (key: string) => remaining.get(key) ?? inventory.get(key) ?? 0;
	const primary = inventoryKey(stockName);
	let needed = crafts - Math.floor(available(primary) / ingredient.amount);
	if (needed <= 0) return { covered: 0 };

	let covered = 0;
	const substitutes: PlannedSubstitute[] = [];
	for (const item of stockAlternatives(ingredient)) {
		const key = inventoryKey(item.itemId);
		if (key === primary) continue;
		const batches = Math.min(needed, Math.floor(available(key) / item.amount));
		if (batches <= 0) continue;
		const quantity = batches * item.amount;
		remaining.set(key, available(key) - quantity);
		substitutes.push({ name: item.itemId, quantity });
		covered += batches * ingredient.amount;
		needed -= batches;
		if (needed === 0) break;
	}
	return substitutes.length ? { covered, substitutes } : { covered: 0 };
}

/** A repeated leaf or step can use the same substitute on several branches. */
function mergeSubstitutes(target: { substitutes?: PlannedSubstitute[] }, child: PlannerNode): void {
	for (const item of child.substitutes ?? []) {
		const list = (target.substitutes ??= []);
		const existing = list.find((other) => inventoryKey(other.name) === inventoryKey(item.name));
		if (existing) existing.quantity += item.quantity;
		else list.push({ ...item });
	}
}

/** Find item display info (name + image) across all catalogs */
function findItemInfo(
	itemId: string,
	catalogs: Map<string, RecipeCatalog>,
): { name: string; image?: string } {
	for (const catalog of catalogs.values()) {
		const item = catalog.itemFor(itemId);
		if (item.image) {
			return { name: item.name, image: item.image };
		}
	}
	return { name: itemId.replace(/_/g, " ") };
}

// ============== Plan State ==============

/** All saved plans */
export const plannerPlansStore = writable<CraftingPlan[]>([]);

/** Currently active plan ID */
export const activePlanIdStore = writable<string | null>(null);

/** Active plan derived from plans + active ID */
export const activePlanStore = derived(
	[plannerPlansStore, activePlanIdStore],
	([$plans, $activeId]) => $plans.find((p) => p.id === $activeId) ?? null,
);

/** Inventory-aware toggle: true = "Still Needed" (cascading deductions), false = "Total" */
export const inventoryAwareStore = writable<boolean>(true);

/**
 * "Include processing" toggle (default on): processed materials (Melted Iron Shard, Purified
 * Water) expand into their own recipe and the shopping list goes down to raw materials. Off:
 * they stay plain materials, as before processing existed. Runtime-only, remembered across tab
 * switches like the other Planner toggles; nothing is written to disk.
 */
export const includeProcessingStore = writable<boolean>(true);

/** Active planner sub-view */
export const plannerViewStore = writable<PlannerView>("tree");

/**
 * Expanded-node IDs keyed by plan ID. Stored as string[] (not Set) so writable
 * reactivity triggers cleanly and we can structured-clone. Runtime-only — not
 * persisted across app restarts.
 */
export const plannerExpandedNodesStore = writable<Record<string, string[]>>({});

/** Runtime-only recipe search text for the "new plan" flow. */
export const plannerRecipeSearchStore = writable<string>("");

/** Navigation target for jump-to-craft (consumed by +page.svelte): a recipe and the Crafting tab that holds it. */
export const navigateToRecipeStore = writable<{
	recipe: Recipe;
	category: RecipeCategory;
} | null>(null);

// ============== Expansion Helpers ==============

export function getExpandedSet(planId: string | null): Set<string> {
	if (!planId) return new Set();
	const map = get(plannerExpandedNodesStore);
	return new Set(map[planId] ?? []);
}

export function setExpandedSet(planId: string | null, nodes: Set<string>): void {
	if (!planId) return;
	plannerExpandedNodesStore.update((m) => ({ ...m, [planId]: Array.from(nodes) }));
}

export function toggleExpanded(planId: string | null, nodeId: string): void {
	if (!planId) return;
	plannerExpandedNodesStore.update((m) => {
		const cur = new Set(m[planId] ?? []);
		if (cur.has(nodeId)) cur.delete(nodeId);
		else cur.add(nodeId);
		return { ...m, [planId]: Array.from(cur) };
	});
}

// ============== Tree Resolution Algorithm ==============

/**
 * Recursively resolve a recipe's dependency tree.
 *
 * In inventory-aware mode, quantities cascade: if you already have some of
 * an intermediate recipe, its children's quantities are proportionally reduced.
 */
function resolveTree(
	recipe: Recipe,
	quantity: number,
	index: Map<string, RecipeIndexEntry>,
	catalogs: Map<string, RecipeCatalog>,
	inventory: Map<string, number>,
	inventoryAware: boolean,
	visited: Set<string>,
	remaining: Map<string, number>,
	includeProcessing = true,
	pool: Map<string, { demand: number; crafts: number }> = new Map(),
	covered = 0,
): PlannerNode {
	// Circular dependency detection
	if (visited.has(recipe.id)) {
		// A plain material here: its stock counts and its Have box works like any other leaf's.
		return {
			id: recipe.id,
			name: `${recipe.name} (circular)`,
			stockName: recipe.name,
			image: recipe.image,
			quantityNeeded: quantity,
			quantityPerCraft: 0,
			inventoryQuantity: getHeldQuantity(recipe.name, inventory),
			deficit: quantity - covered - takeHeld(recipe.name, quantity - covered, inventory, remaining),
			isLeaf: true,
			isRecipe: false,
			children: [],
		};
	}

	visited.add(recipe.id);

	const entry = lookupRecipe(recipe.id, index);
	const category = entry?.category;
	const inventoryQty = getHeldQuantity(recipe.name, inventory);
	const taken = covered + takeHeld(recipe.name, quantity - covered, inventory, remaining);

	// Cascading deduction: if we have some of this recipe, reduce child quantities
	const effectiveQuantity = inventoryAware ? quantity - taken : quantity;

	const deficit = quantity - taken;

	// A processing action yields `outputAmount` items (the lower number of the game's range, so raw
	// materials are never under-counted): crafts = ceil(needed / yield). Byproducts are never counted.
	const isProcessing = (category ?? recipe.category) === "processing";
	const yieldPerCraft = isProcessing && recipe.outputAmount && recipe.outputAmount > 0 ? recipe.outputAmount : 1;
	// Rounding is pooled over the whole tree: a processed recipe reached from several branches keeps a
	// running demand, and each node is charged only the crafts the pooled total adds (cumulative ceil
	// minus crafts already charged), so the sum over nodes is ceil(total demand / yield), never a
	// per-branch round-up. The first branch may carry a craft that a later branch then uses (0 crafts).
	let crafts = effectiveQuantity;
	if (isProcessing) {
		const key = recipe.id.toLowerCase();
		const acc = pool.get(key) ?? { demand: 0, crafts: 0 };
		acc.demand += Math.max(0, effectiveQuantity);
		const pooled = Math.max(0, Math.ceil(acc.demand / yieldPerCraft - 1e-9));
		crafts = Math.max(0, pooled - acc.crafts);
		acc.crafts += crafts;
		pool.set(key, acc);
	}

	const children: PlannerNode[] = [];

	for (const ingredient of recipe.ingredients) {
		const childQuantity = ingredient.amount * crafts;
		const found = lookupRecipe(ingredient.itemId, index);
		// With "Include processing" off a processed material is a plain material again.
		const childEntry = found && found.category === "processing" && !includeProcessing ? undefined : found;

		// A "[Party] X" recipe is indexed under the id `x`, which is also how its own
		// ingredient "X" resolves. An ingredient that resolves to the recipe being
		// expanded is the plain item to obtain, not a cycle: fall through to a leaf.
		// Real multi-step cycles (A -> B -> A) still trip the visited guard above.
		const subrecipe = childEntry && childEntry.recipe.id !== recipe.id ? childEntry : undefined;
		const { covered, substitutes } = inventoryAware
			? reserveSubstitutes(ingredient, subrecipe?.recipe.name ?? ingredient.itemId, crafts, inventory, remaining)
			: { covered: 0 };
		if (subrecipe) {
			// Craftable recipe — recurse
			const child = resolveTree(
				subrecipe.recipe,
				childQuantity,
				index,
				catalogs,
				inventory,
				inventoryAware,
				visited,
				remaining,
				includeProcessing,
				pool,
				covered,
			);
			if (substitutes) child.substitutes = substitutes;
			child.quantityPerCraft = ingredient.amount;
			children.push(child);
		} else {
			// Leaf node — raw material
			const itemInfo = findItemInfo(ingredient.itemId, catalogs);
			const leafInvQty = getHeldQuantity(ingredient.itemId, inventory);
			const leafTaken = takeHeld(ingredient.itemId, childQuantity - covered, inventory, remaining);

			children.push({
				id: ingredient.itemId,
				name: itemInfo.name,
				stockName: ingredient.itemId,
				image: itemInfo.image,
				quantityNeeded: childQuantity,
				quantityPerCraft: ingredient.amount,
				inventoryQuantity: leafInvQty,
				deficit: childQuantity - covered - leafTaken,
				...(substitutes && { substitutes }),
				isLeaf: true,
				isRecipe: false,
				children: [],
			});
		}
	}

	visited.delete(recipe.id);

	return {
		id: recipe.id,
		name: recipe.name,
		stockName: recipe.name,
		image: recipe.image,
		category,
		quantityNeeded: quantity,
		quantityPerCraft: 1,
		inventoryQuantity: inventoryQty,
		deficit,
		isLeaf: false,
		isRecipe: true,
		children,
		...(isProcessing ? { method: recipe.method, crafts, outputAmount: yieldPerCraft } : {}),
	};
}

// ============== Leaf Aggregation (Shopping List) ==============

/** Recursively aggregate all leaf materials from the dependency tree */
function aggregateLeaves(
	node: PlannerNode,
	result: Map<string, ShoppingListItem>,
): void {
	if (node.isLeaf) {
		const key = node.id.toLowerCase();
		const existing = result.get(key);
		if (existing) {
			existing.quantityNeeded += node.quantityNeeded;
			// The tree has already allocated held stock across recipe nodes and leaves.
			existing.deficit += node.deficit;
			mergeSubstitutes(existing, node);
		} else {
			result.set(key, {
				itemId: node.id,
				name: node.name,
				stockName: node.stockName,
				...(node.substitutes && { substitutes: node.substitutes.map((item) => ({ ...item })) }),
				image: node.image,
				quantityNeeded: node.quantityNeeded,
				inventoryQuantity: node.inventoryQuantity,
				deficit: node.deficit,
			});
		}
		return;
	}

	for (const child of node.children) {
		aggregateLeaves(child, result);
	}
}

// ============== Step Generation (Bottom-Up) ==============

/** Compute the maximum depth for each recipe node in the tree */
function computeDepths(
	node: PlannerNode,
	depth: number,
	depths: Map<string, number>,
): void {
	if (!node.isRecipe) return;

	const key = node.id.toLowerCase();
	depths.set(key, Math.max(depths.get(key) ?? 0, depth));

	for (const child of node.children) {
		computeDepths(child, depth + 1, depths);
	}
}

/** Collect all recipe nodes as crafting steps, aggregating duplicate recipes */
function collectSteps(
	node: PlannerNode,
	result: Map<string, CraftingStep>,
	inventoryAware: boolean,
): void {
	if (!node.isRecipe) return;

	// Collect children first (deeper levels)
	for (const child of node.children) {
		collectSteps(child, result, inventoryAware);
	}

	const quantity = inventoryAware ? node.deficit : node.quantityNeeded;
	const key = node.id.toLowerCase();
	const existing = result.get(key);
	if (existing) {
		// Same recipe in multiple branches — aggregate quantities
		existing.quantity += quantity;
		if (node.crafts !== undefined) existing.crafts = (existing.crafts ?? 0) + node.crafts;
		// Tree expansion preserves the recipe's ingredient order, including repeated slots.
		for (const [index, child] of node.children.entries()) {
			existing.ingredients[index].totalAmount += child.quantityNeeded;
			mergeSubstitutes(existing.ingredients[index], child);
		}
	} else {
		result.set(key, {
			recipeId: node.id,
			recipeName: node.name,
			category: node.category!,
			image: node.image,
			quantity,
			ingredients: node.children.map((child) => ({
				itemId: child.id,
				name: child.name,
				stockName: child.stockName,
				...(child.substitutes && { substitutes: child.substitutes.map((item) => ({ ...item })) }),
				amount: child.quantityPerCraft,
				totalAmount: child.quantityNeeded,
			})),
			depth: 0,
			completed: false,
			...(node.method !== undefined || node.crafts !== undefined ? { method: node.method, crafts: node.crafts } : {}),
		});
	}
}

// ============== Derived Computed Stores ==============

/** Resolved dependency tree for the active plan */
export const plannerTreeStore = derived(
	[
		activePlanStore,
		recipeIndexStore,
		catalogsStore,
		inventoryStore,
		inventoryAwareStore,
		includeProcessingStore,
	],
	([$plan, $index, $catalogs, $inventory, $inventoryAware, $includeProcessing]) => {
		if (!$plan || $index.size === 0) return null;

		const entry =
			findRecipeById($plan.goalRecipeId, $index, $catalogs) ??
			lookupRecipe($plan.goalRecipeId, $index) ??
			lookupRecipe($plan.goalRecipeName, $index);
		if (!entry) return null;

		return resolveTree(
			entry.recipe,
			$plan.goalQuantity,
			$index,
			$catalogs,
			$inventory,
			$inventoryAware,
			new Set(),
			new Map(),
			$includeProcessing,
		);
	},
);

/** Aggregated shopping list of leaf materials, sorted by deficit */
export const shoppingListStore = derived(plannerTreeStore, ($tree) => {
	if (!$tree) return [];

	const leaves = new Map<string, ShoppingListItem>();
	aggregateLeaves($tree, leaves);

	return Array.from(leaves.values()).sort((a, b) => {
		// Deficit items first (most needed), then fulfilled, then alphabetical
		if (a.deficit !== b.deficit) return b.deficit - a.deficit;
		return a.name.localeCompare(b.name);
	});
});

/** Ordered crafting steps (deepest first = craft first) with completion status */
export const craftingStepsStore = derived(
	[plannerTreeStore, activePlanStore, inventoryAwareStore],
	([$tree, $plan, $inventoryAware]) => {
		if (!$tree || !$plan) return [];

		const depths = new Map<string, number>();
		computeDepths($tree, 0, depths);

		const stepsMap = new Map<string, CraftingStep>();
		collectSteps($tree, stepsMap, $inventoryAware);

		const steps = Array.from(stepsMap.values());
		for (const step of steps) {
			step.depth = depths.get(step.recipeId.toLowerCase()) ?? 0;
			step.completed = $plan.completedSteps.includes(step.recipeId);
		}

		// Filter out 0-quantity steps (already fulfilled in inventory-aware mode)
		// Sort by depth descending (deepest = craft first)
		return steps
			.filter((s) => s.quantity > 0)
			.sort((a, b) => b.depth - a.depth);
	},
);

// ============== Plan Management Actions ==============

/** Create a new plan and set it as active */
export function createPlan(
	goalRecipeId: string,
	goalRecipeName: string,
	goalCategory: RecipeCategory,
	goalQuantity: number,
): void {
	const plan: CraftingPlan = {
		id: generateId(),
		goalRecipeId,
		goalRecipeName,
		goalCategory,
		goalQuantity: toPositiveInt(goalQuantity),
		completedSteps: [],
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	};

	plannerPlansStore.update((plans) => [...plans, plan]);
	// Seed expansion with the goal recipe expanded so the tree opens useful by default
	plannerExpandedNodesStore.update((m) => ({ ...m, [plan.id]: [goalRecipeId] }));
	activePlanIdStore.set(plan.id);
	debouncedSavePlanner();
}

/** Delete a plan by ID */
export function deletePlan(planId: string): void {
	plannerPlansStore.update((plans) => plans.filter((p) => p.id !== planId));
	activePlanIdStore.update((id) => (id === planId ? null : id));
	plannerExpandedNodesStore.update((m) => {
		const { [planId]: _removed, ...rest } = m;
		return rest;
	});
	debouncedSavePlanner();
}

/** Set the active plan */
export function setActivePlan(planId: string | null): void {
	activePlanIdStore.set(planId);
	debouncedSavePlanner();
}

/** Update goal quantity for the active plan */
export function setGoalQuantity(quantity: number): void {
	const activeId = get(activePlanIdStore);
	if (!activeId) return;

	plannerPlansStore.update((plans) =>
		plans.map((p) =>
			p.id === activeId
				? {
						...p,
						goalQuantity: toPositiveInt(quantity), // saved as i32
						updatedAt: new Date().toISOString(),
					}
				: p,
		),
	);
	debouncedSavePlanner();
}

/** Toggle step completion for the active plan */
export function toggleStep(recipeId: string): void {
	const activeId = get(activePlanIdStore);
	if (!activeId) return;

	plannerPlansStore.update((plans) =>
		plans.map((p) => {
			if (p.id !== activeId) return p;
			const completed = p.completedSteps.includes(recipeId)
				? p.completedSteps.filter((id) => id !== recipeId)
				: [...p.completedSteps, recipeId];
			return {
				...p,
				completedSteps: completed,
				updatedAt: new Date().toISOString(),
			};
		}),
	);
	debouncedSavePlanner();
}

// ============== Persistence ==============

const PLANNER_GUARD = "planner";

// Registered with services/pending-saves while waiting, so quitting inside the
// 500ms debounce still writes the plans.
const debouncedSavePlanner = debouncedPendingSave(
	"planner",
	async () => {
		// The file could not be read this session: never overwrite it with the fallback.
		if (savesBlocked(PLANNER_GUARD)) return;
		const plans = get(plannerPlansStore);
		const activePlanId = get(activePlanIdStore) ?? null;
		await invoke("save_planner", { plans, activePlanId });
	},
	500,
	(error) => {
		console.error("Failed to save planner:", error);
		showSaveFailure(m.toast_save_failed({ label: m.toast_label_planner() }), "planner");
	},
);

/** Load planner data from disk */
export async function loadPlannerData(): Promise<void> {
	try {
		const data = await loadFile<{ plans: CraftingPlan[]; activePlanId: string | null }>("planner", "load_planner");
		data.plans = remapPlans(data.plans);
		plannerPlansStore.set(data.plans);
		allowSaves(PLANNER_GUARD);
		if (data.activePlanId && data.plans.some((p) => p.id === data.activePlanId)) {
			activePlanIdStore.set(data.activePlanId);
		} else if (data.plans.length > 0) {
			activePlanIdStore.set(data.plans[0].id);
		}
	} catch (error) {
		console.error("Failed to load planner data:", error);
		blockSaves(PLANNER_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.toast_label_planner() }), "error", 10000);
	}
}
