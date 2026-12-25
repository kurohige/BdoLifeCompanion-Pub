import type { RouteLog } from "$lib/models/bartering";
import type { RecipeCategory, ProcessingMethod, Workshop } from "$lib/models/recipe";
import type { RecipeCatalog } from "$lib/models/recipe-catalog";
import {
	checkedSessionSum, isAdditionalOutputs, isFishingFile, isGatheringFile, isPictureRequest,
	type FishingEntry, type GatheringEntry, type PictureRequest, type PreviewItem, type RecordedOutput,
} from "$lib/models/session-sharing";
import type { CraftingSession, PendingCraftSharing } from "$lib/stores/crafting-log";
import type { GrindingSession } from "$lib/stores/grinding";
import type { HuntingSession } from "$lib/stores/hunting";
import { selectCraftResult } from "./craft-session-result";
import type { ItemIndex } from "./item-usage";
import { mergeDuplicateIngredients } from "./recipe-ingredients";
import { stockAlternatives } from "./recipe-stock";

type Amount = { count: number; max?: number };
type ItemLine = RecordedOutput & { primary?: true };

export interface RecipePicture {
	kind: "recipe";
	category: RecipeCategory;
	name: string;
	image?: string;
	method?: ProcessingMethod;
	batches: 1;
	output?: Amount;
	ingredients: Array<RecordedOutput & { alternatives: RecordedOutput[]; remainingAlternatives: number }>;
	possibleByproducts: Array<RecordedOutput & { max?: number }>;
	workshops: Array<{ type: Workshop["type"]; label?: string; level: number }>;
}

/** Item IDs are selection keys for the renderer. Only the names and counts are display text. */
export interface ActivityPicture {
	kind: "activity";
	activity: RecipeCategory | "fishing" | "gathering" | "grinding" | "hunting" | "barter";
	name?: string;
	items: ItemLine[];
	elapsedMs?: number;
	totalCount?: number;
	location?: string;
	silver?: number;
	parleySpent?: number;
}

export interface SessionPictureData {
	catalogs?: ReadonlyMap<string, RecipeCatalog>;
	itemIndex?: Pick<ItemIndex, "usage">;
	/** Optional translation of a verified catalog name. */
	catalogName?: (id: string, name: string, locale: PictureRequest["locale"]) => string;
	/** Translates the reserved Other fish group without looking up a species. */
	otherFishName?: (locale: PictureRequest["locale"]) => string;
	craft?: { rows: readonly CraftingSession[]; pending: PendingCraftSharing };
	fishing?: readonly FishingEntry[];
	gathering?: readonly GatheringEntry[];
	grinding?: readonly GrindingSession[];
	hunting?: readonly HuntingSession[];
	barter?: readonly RouteLog[];
}

const MAX_ALTERNATIVES_PER_SLOT = 4;
export const OTHER_FISH_PREVIEW_ID = "other-fish";

function unique<T extends { id: string }>(rows: readonly T[] | undefined, id: string): T | undefined {
	const matches = rows?.filter((row) => row.id === id);
	return matches?.length === 1 ? matches[0] : undefined;
}

function whole(value: unknown, min = 0): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function nonBlank(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function range(count: number, max?: number): Amount {
	if (!whole(count, 1) || (max !== undefined && !whole(max, count))) throw new RangeError("Invalid recipe amount");
	return max === undefined ? { count } : { count, max };
}

export function selectRecipePicture(request: PictureRequest, data: SessionPictureData): RecipePicture | null {
	const { source, locale } = request;
	if (!isPictureRequest(request) || source.kind !== "recipe" || request.previewItems !== undefined) return null;
	const catalog = data.catalogs?.get(source.category);
	const recipe = unique(catalog?.recipes, source.recipeId);
	if (!catalog || !recipe || !nonBlank(recipe.name) || recipe.ingredients.length === 0) return null;

	const translate = (id: string, name: string) => data.catalogName?.(id, name, locale) || name;
	const namedLine = (itemId: string, count: number) => ({
		itemId, name: translate(itemId, catalog.itemFor(itemId).name), ...range(count),
	});

	try {
		const ingredients = mergeDuplicateIngredients(recipe.ingredients).map((ingredient) => {
			const alternatives = stockAlternatives(ingredient)
				.filter(({ amount }) => whole(amount, 1))
				.map(({ itemId, amount }) => namedLine(itemId, amount));
			return {
				...namedLine(ingredient.itemId, ingredient.amount),
				alternatives: alternatives.slice(0, MAX_ALTERNATIVES_PER_SLOT),
				remainingAlternatives: Math.max(0, alternatives.length - MAX_ALTERNATIVES_PER_SLOT),
			};
		});
		const workshops = new Map<string, RecipePicture["workshops"][number]>();
		for (const { workshop, level } of recipe.craftedAt ?? []) {
			const known = catalog.workshops.get(workshop);
			if (!known || !whole(level, 1)) return null;
			const label = known.type === "specialty" ? known.label : undefined;
			workshops.set(JSON.stringify([known.type, label, level]), { type: known.type, label, level });
		}

		// Processing without a stated amount can mean an unknown yield (including Jar of Plenty).
		const output = recipe.outputAmount === undefined && recipe.outputAmountMax === undefined
			? undefined
			: range(recipe.outputAmount ?? 1, recipe.outputAmountMax);
		return {
			kind: "recipe", category: source.category, name: translate(recipe.id, recipe.name),
			image: recipe.image, method: recipe.method, batches: 1, output,
			ingredients,
			workshops: [...workshops.values()],
			possibleByproducts: (recipe.byproducts ?? []).map(({ itemId, amount, amountMax }) => ({
				...namedLine(itemId, amount), ...range(amount, amountMax),
			})),
		};
	} catch (error) {
		if (error instanceof RangeError) return null;
		throw error;
	}
}

function editItems(items: ItemLine[], edits: readonly PreviewItem[] | undefined): ItemLine[] | null {
	if (edits === undefined) return items;
	const counts = new Map(edits.map(({ itemId, count }) => [itemId, count]));
	if (edits.some(({ itemId }) => !items.some((item) => item.itemId === itemId))) return null;
	return items.filter(({ itemId, primary }) => primary || counts.has(itemId))
		.map((item) => ({ ...item, count: item.primary ? item.count : counts.get(item.itemId)! }));
}

function activity(picture: Omit<ActivityPicture, "kind">): ActivityPicture {
	return { kind: "activity", ...picture };
}

function barterItems(row: RouteLog): ItemLine[] | null {
	const items = new Map<string, ItemLine>();
	const trades = new Set<string>();
	for (const { id, receiveItemId, receiveName, qty } of row.trades) {
		if (!nonBlank(id) || trades.has(id) || !nonBlank(receiveName) || !whole(qty, 1)) return null;
		trades.add(id);
		const key = nonBlank(receiveItemId) ? `item:${receiveItemId}` : `trade:${id}`;
		const prior = items.get(key);
		items.set(key, { itemId: key, name: prior?.name ?? receiveName, count: checkedSessionSum([prior?.count ?? 0, qty]) });
	}
	return [...items.values()];
}

/** Combine exact saved IDs only. Differently keyed items may legitimately share the same name. */
function lootPicture(
	request: PictureRequest, kind: "grinding" | "hunting", row: GrindingSession | HuntingSession,
): ActivityPicture | null {
	const grouped = new Map<string, RecordedOutput>();
	for (const { itemId, itemName, count } of row.loot) {
		if (!nonBlank(itemId) || !nonBlank(itemName) || !whole(count, 1)) return null;
		const prior = grouped.get(itemId);
		grouped.set(itemId, { itemId, name: prior?.name ?? itemName, count: checkedSessionSum([prior?.count ?? 0, count]) });
	}
	if (row.durationSeconds !== undefined && !whole(row.durationSeconds)) return null;
	// The existing trackers write zero when logging loot without a timer.
	const elapsedMs = row.durationSeconds > 0 ? row.durationSeconds * 1000 : undefined;
	if (elapsedMs !== undefined && !whole(elapsedMs)) return null;
	const items = editItems([...grouped.values()], request.previewItems);
	if (!items || (!items.length && elapsedMs === undefined)) return null;

	// An incomplete or overflowing price affects only the optional total.
	let silver: number | undefined;
	if (request.includeSilver && !request.previewItems && row.loot.length) {
		silver = 0;
		for (const { count, value } of row.loot) {
			if (!whole(value) || !whole(silver + count * value)) {
				silver = undefined;
				break;
			}
			silver += count * value;
		}
	}
	return activity({
		activity: kind, items, elapsedMs,
		location: request.includeLocation && nonBlank(row.spotName) ? row.spotName : undefined,
		silver,
	});
}

export function selectActivityPicture(request: PictureRequest, data: SessionPictureData): ActivityPicture | null {
	if (!isPictureRequest(request)) return null;
	const { source, previewItems } = request;
	try {
		switch (source.kind) {
			case "craft":
			case "timedRecipe": {
				if (!data.craft) return null;
				const result = selectCraftResult(data.craft.rows, source, data.craft.pending);
				if (!result || !nonBlank(result.recipeName)) return null;
				const primary = { itemId: source.recipeId, name: result.recipeName, count: result.yielded, primary: true } as const;
				if (result.additionalOutputs.some(({ itemId }) => itemId === primary.itemId)) return null;
				const outputs: ItemLine[] = [primary, ...result.additionalOutputs];
				const ids = new Set(outputs.map(({ itemId }) => itemId));
				for (const { itemId, count } of previewItems ?? []) {
					if (ids.has(itemId)) continue;
					const known = data.itemIndex?.usage.get(itemId);
					if (!known || known.isGroup) return null;
					const name = data.catalogName?.(itemId, known.name, request.locale) || known.name;
					outputs.push({ itemId, name, count });
				}
				const items = editItems(outputs, previewItems);
				if (!items) return null;
				return activity({ activity: result.category, name: result.recipeName, items, elapsedMs: result.elapsedMs });
			}
			case "fishing": {
				const row = unique(data.fishing, source.entryId);
				if (!row || !isFishingFile({ version: 1, draft: null, history: [row] })) return null;
				const catches = row.catches.map(({ fishId, name, count }) => ({
					itemId: fishId === null ? OTHER_FISH_PREVIEW_ID : String(fishId),
					name: fishId === null ? data.otherFishName?.(request.locale) || name : name,
					count,
				}));
				const items = editItems(catches, previewItems);
				return items && activity({
					activity: "fishing", items, elapsedMs: row.elapsedMs,
					totalCount: checkedSessionSum(items.map(({ count }) => count)),
					location: request.includeLocation ? row.zone?.name : undefined,
					silver: request.includeSilver && previewItems === undefined ? row.silverReceived : undefined,
				});
			}
			case "gathering": {
				const row = unique(data.gathering, source.entryId);
				if (!row || !isGatheringFile({ version: 1, draft: null, history: [row] })) return null;
				const items = editItems(row.items.map(({ itemId, name, count }) => ({ itemId, name, count })), previewItems);
				if (!items?.length || !isAdditionalOutputs(items)) return null;
				return activity({ activity: "gathering", items, elapsedMs: row.elapsedMs });
			}
			case "grinding":
			case "hunting": {
				const row = unique(data[source.kind], source.entryId);
				return row ? lootPicture(request, source.kind, row) : null;
			}
			case "barter": {
				const row = unique(data.barter, source.entryId);
				if (!row || !whole(row.totalQty) || (row.legacy && previewItems !== undefined)) return null;
				const receipts = row.legacy ? [] : barterItems(row);
				const items = receipts && editItems(receipts, previewItems);
				if (!items) return null;
				const elapsedMs = row.legacy || row.durationSeconds === undefined ? undefined : row.durationSeconds * 1000;
				if (elapsedMs !== undefined && (!whole(row.durationSeconds) || !whole(elapsedMs))) return null;
				const totalCount = previewItems !== undefined ? checkedSessionSum(items.map(({ count }) => count))
					: row.legacy && row.totalQty === 0 ? undefined : row.totalQty;
				const parleySpent = !row.legacy && whole(row.parleySpent) ? row.parleySpent : undefined;
				const silver = request.includeSilver && previewItems === undefined
					&& whole(row.totalSilver) && (!row.legacy || row.totalSilver > 0)
					? row.totalSilver : undefined;
				if (totalCount === undefined && elapsedMs === undefined && parleySpent === undefined && silver === undefined) return null;
				return activity({ activity: "barter", items, elapsedMs, totalCount, parleySpent, silver });
			}
			case "recipe":
				return null;
		}
	} catch (error) {
		if (error instanceof RangeError) return null;
		throw error;
	}
}

export function selectSessionPicture(request: PictureRequest, data: SessionPictureData): RecipePicture | ActivityPicture | null {
	if (!isPictureRequest(request)) return null;
	return request.source.kind === "recipe" ? selectRecipePicture(request, data) : selectActivityPicture(request, data);
}
