/**
 * Saved Central Market prices for the recipe lists (docs/MARKET_PRICES_DESIGN.md).
 *
 * Plain writables and functions only: components combine them with `$derived`.
 * The market is called only from `refreshCategoryPrices`, which the "Refresh prices"
 * button runs. Nothing here fetches on load, on a category change or on a timer.
 */

import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import type { MarketPricesFile } from "$lib/models/market-prices";
import { idBatches, mergeBatch, productGameId } from "$lib/services/market-prices";
import { currentMarketRegion } from "./market-region";
import { itemIndexStore, ensureItemIndex } from "./item-info";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { createOwedWrite } from "$lib/services/owed-write";

const EMPTY: MarketPricesFile = { version: 1, regions: {} };

/** The saved prices, per region. */
export const marketPricesStore = writable<MarketPricesFile>({ version: 1, regions: {} });

/** The category being refreshed right now, or null. */
export const marketPricesRefreshingStore = writable<string | null>(null);

export async function loadMarketPrices(): Promise<void> {
	try {
		const file = await loadFile<MarketPricesFile>("market-prices", "load_market_prices");
		marketPricesStore.set({ ...EMPTY, ...file, regions: file.regions ?? {} });
	} catch (error) {
		// A cache: an unreadable file just means "No prices yet".
		console.error("Failed to load market prices:", error);
		marketPricesStore.set({ version: 1, regions: {} });
	}
}

export { currentMarketRegion } from "./market-region";

/** Bumped by every refresh start and every cancel; a run that sees a changed value is cancelled. */
let runId = 0;

export const MARKET_PRICES_PENDING_KEY = "market-prices";

const save = createOwedWrite(
	MARKET_PRICES_PENDING_KEY,
	async () => {
		await invoke("save_market_prices", { data: get(marketPricesStore) });
	},
	() => m.toast_save_failed_prices(),
);

/**
 * Stop the refresh that is running (Clear All Data does, before deleting). No request is
 * sent after it and an answer that arrives later is ignored. A save already on its way is
 * not waited for here: the flush that follows does that, with its time limit.
 */
export async function cancelMarketPriceRefresh(): Promise<void> {
	runId++;
	marketPricesRefreshingStore.set(null);
}

/** While true no refresh starts: its save could land after the delete. */
let paused = false;

/** Clear All Data, before the delete: stop the running refresh and let no new one start. */
export async function pauseMarketPriceRefresh(): Promise<void> {
	paused = true;
	await cancelMarketPriceRefresh();
}

/** The clear is over, whatever its result. */
export function resumeMarketPriceRefresh(): void {
	paused = false;
}

export interface RefreshResult {
	priced: number;
	unpriced: number;
	failedBatches: number;
	/** True when Clear All Data stopped the run: nothing was reported or marked complete. */
	cancelled?: boolean;
	invalidRegion?: boolean;
}

/**
 * Fetch the market price of every product in one category, batch after batch, and save
 * after each batch. The category's time is set only when every batch succeeded; a failed
 * batch keeps what the finished ones saved and shows a toast.
 */
export async function refreshCategoryPrices(
	category: string,
	products: readonly { name: string; bdolyticsId?: number }[],
): Promise<RefreshResult> {
	if (paused || get(marketPricesRefreshingStore) !== null) return { priced: 0, unpriced: 0, failedBatches: 0 };
	// All requests, cache updates and reporting belong to this starting market.
	const region = currentMarketRegion();
	if (!region) {
		showToast(m.toast_prices_none(), "error", 8000);
		return { priced: 0, unpriced: products.length, failedBatches: 0, invalidRegion: true };
	}
	marketPricesRefreshingStore.set(category);
	const myRun = ++runId;
	const cancelled = () => runId !== myRun;
	const cancelledResult: RefreshResult = { priced: 0, unpriced: 0, failedBatches: 0, cancelled: true };
	let failedBatches = 0;
	try {
		await ensureItemIndex();
		if (cancelled()) return cancelledResult;
		const gameIds = get(itemIndexStore)?.gameIds ?? new Map<string, number>();
		const productIds = products.map((p) => productGameId(p.name, gameIds, p.bdolyticsId));
		const ids = productIds.filter((id): id is number => id !== null);
		const batches = idBatches(ids);

		for (const batch of batches) {
			if (cancelled()) return cancelledResult;
			try {
				const answer = await invoke<Array<{ id: number; price: number }>>("fetch_market_prices", {
					region,
					itemIds: batch.join(","),
				});
				if (cancelled()) return cancelledResult;
				marketPricesStore.update((file) => {
					const current = file.regions[region] ?? { prices: {}, fetchedAt: {} };
					return {
						...file,
						regions: {
							...file.regions,
							[region]: { ...current, prices: mergeBatch(current.prices, batch, answer) },
						},
					};
				});
				await save();
			} catch (error) {
				if (cancelled()) return cancelledResult;
				console.error("Failed to fetch market prices:", error);
				failedBatches++;
			}
		}

		if (cancelled()) return cancelledResult;
		if (batches.length > 0 && failedBatches === 0) {
			marketPricesStore.update((file) => {
				const current = file.regions[region] ?? { prices: {}, fetchedAt: {} };
				return {
					...file,
					regions: {
						...file.regions,
						[region]: { ...current, fetchedAt: { ...current.fetchedAt, [category]: Date.now() } },
					},
				};
			});
			await save();
		}
		if (cancelled()) return cancelledResult;
		if (failedBatches > 0) {
			// Every request failed: "the others were saved" would be false.
			const message = failedBatches === batches.length ? m.toast_prices_none() : m.toast_prices_partial();
			showToast(`[${region}] ${message}`, "error", 8000);
		}

		const prices = get(marketPricesStore).regions[region]?.prices ?? {};
		const priced = productIds.filter((id) => id !== null && prices[String(id)] > 0).length;
		return { priced, unpriced: products.length - priced, failedBatches };
	} finally {
		// A cancelled run already switched it off; a newer run may own it now.
		if (!cancelled()) marketPricesRefreshingStore.set(null);
	}
}
