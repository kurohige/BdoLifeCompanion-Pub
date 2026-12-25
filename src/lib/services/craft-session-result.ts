import {
	checkedSessionSum, isAdditionalOutputs, isPictureSource, isRecipeTiming,
	type PictureSource, type RecipeKey, type RecordedOutput,
} from "$lib/models/session-sharing";
import type { Recipe, RecipeCategory } from "$lib/models/recipe";
import type { CraftingSession, PendingCraftSharing } from "$lib/stores/crafting-log";

type CraftResultSource = Extract<PictureSource, { kind: "craft" | "timedRecipe" }>;
type CraftEntrySource = Extract<CraftResultSource, { kind: "craft" }>;

export interface CraftSessionResult extends RecipeKey {
	recipeName: string;
	entryIds: string[];
	yielded: number;
	additionalOutputs: RecordedOutput[];
	elapsedMs?: number;
}

function craftCategory(category: string): string {
	const key = category.toLowerCase();
	return key === "draught" ? "draughts" : key;
}

function matchesRecipe(row: CraftingSession, source: RecipeKey): boolean {
	return craftCategory(row.category) === source.category && row.recipeId === source.recipeId;
}

export function craftEntrySource(row: CraftingSession): CraftEntrySource | null {
	const source = { kind: "craft", entryId: row.id, category: craftCategory(row.category), recipeId: row.recipeId };
	return isPictureSource(source) && source.kind === "craft" ? source : null;
}

/** Processing can display a recipe from another category. Match the displayed catalog object first. */
export function selectedCraftRecipe(
	recipe: Recipe | null,
	activeCategory: RecipeCategory,
	catalogs: ReadonlyMap<string, { recipes: Recipe[] }>,
): RecipeKey | null {
	if (!recipe) return null;
	const category = activeCategory === "processing"
		? [...catalogs].find(([, catalog]) => catalog.recipes.includes(recipe))?.[0] ?? activeCategory
		: activeCategory;
	const source = { kind: "recipe", category, recipeId: recipe.id };
	return isPictureSource(source) && source.kind === "recipe"
		&& catalogs.get(source.category)?.recipes.some((candidate) => candidate.id === recipe.id)
		? { category: source.category, recipeId: source.recipeId }
		: null;
}

function timerPending(timerId: string, pending?: PendingCraftSharing): boolean {
	return !!pending && (pending.timers.has(timerId)
		|| [...pending.entries.values()].some((change) => change.timerId === timerId));
}

function reliableElapsed(
	group: readonly CraftingSession[],
	timerRows: readonly CraftingSession[],
	yielded: number,
): number | undefined {
	const final = group[0]?.timing?.final;
	if (!final || group.length !== timerRows.length || group.length !== final.originalRows
		|| yielded !== final.originalYield) return undefined;
	const complete = group.every(({ timing }) => isRecipeTiming(timing)
		&& timing.final?.originalRows === final.originalRows && timing.final.originalYield === final.originalYield
		&& timing.final.elapsedMs === final.elapsedMs);
	return complete ? final.elapsedMs : undefined;
}

/** Rebuild a result from the live log. Pass the pending store state for shareable local recaps. */
export function selectCraftResult(
	rows: readonly CraftingSession[],
	source: CraftResultSource,
	pending?: PendingCraftSharing,
): CraftSessionResult | null {
	const entries = source.kind === "craft" ? rows.filter((row) => row.id === source.entryId) : [];
	const entry = entries[0];
	if (source.kind === "craft"
		&& (entries.length !== 1 || !matchesRecipe(entry, source) || pending?.entries.has(entry.id))) return null;
	const timerId = source.kind === "timedRecipe" ? source.timerId : entry?.timing?.timerId;
	if (timerId && timerPending(timerId, pending)) return null;
	const timerRows = timerId ? rows.filter((row) => row.timing?.timerId === timerId) : [];
	const group = entry ? [entry] : timerRows.filter((row) => matchesRecipe(row, source));
	if (!group.length || new Set(group.map((row) => row.id)).size !== group.length) return null;
	// A timer without saved final metadata was interrupted, mixed, or is still running.
	if (!entry && !group.every(({ timing }) => isRecipeTiming(timing) && timing.final)) return null;

	try {
		const yielded = checkedSessionSum(group.map((row) => row.yielded));
		const outputs = new Map<string, RecordedOutput>();
		for (const { additionalOutputs } of group) {
			if (additionalOutputs === undefined) continue;
			if (!isAdditionalOutputs(additionalOutputs)) return null;
			for (const output of additionalOutputs) {
				const prior = outputs.get(output.itemId);
				outputs.set(output.itemId, {
					...output,
					name: prior?.name ?? output.name,
					count: checkedSessionSum([prior?.count ?? 0, output.count]),
				});
			}
		}
		const elapsedMs = reliableElapsed(group, timerRows, yielded);
		return {
			category: source.category,
			recipeId: source.recipeId,
			recipeName: group[0].recipeName,
			entryIds: group.map((row) => row.id),
			yielded,
			additionalOutputs: [...outputs.values()],
			...(elapsedMs === undefined ? {} : { elapsedMs }),
		};
	} catch (error) {
		if (error instanceof RangeError) return null;
		throw error;
	}
}
