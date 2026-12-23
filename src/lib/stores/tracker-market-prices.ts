import { get, writable, type Readable, type Writable } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { clampSavedInt } from "$lib/utils/quantity";
import { currentMarketRegion, resolveMarketRegion } from "./market-region";
import { settingsStore } from "./settings";

type MarketItem = { id: string; source_id: number };
type MarketPrice = { id: number; price: number };

// Grinding and Hunting use the same session clock.
export const trackerTimerReset = writable(0);

export function createTrackerMarketPrices(
	values: Writable<Map<string, number>>,
	spot: Readable<unknown>,
) {
	const loading = writable(false);
	const feedback = writable<"failed" | "switched" | null>(null);
	const automatic = new Set<string>();
	let active: { edited: Set<string> } | null = null;
	let market = currentMarketRegion();

	function invalidate() {
		active = null;
		loading.set(false);
	}

	function resetFeedback() {
		invalidate();
		feedback.set(null);
	}

	spot.subscribe(resetFeedback);
	trackerTimerReset.subscribe(resetFeedback);
	settingsStore.subscribe((settings) => {
		const next = resolveMarketRegion(settings);
		if (next === market) return;
		market = next;
		if (automatic.size) {
			const nextValues = new Map(get(values));
			for (const id of automatic) nextValues.delete(id);
			automatic.clear();
			values.set(nextValues);
		}
		invalidate();
		feedback.set(get(spot) ? "switched" : null);
	});

	function resetValues() {
		resetFeedback();
		automatic.clear();
		values.set(new Map());
	}

	function setManualValue(id: string, value: number) {
		automatic.delete(id);
		active?.edited.add(id);
		const clamped = clampSavedInt(value);
		values.update((previous) => {
			const next = new Map(previous);
			if (clamped > 0) next.set(id, clamped);
			else next.delete(id);
			return next;
		});
	}

	async function refresh(items: readonly MarketItem[]) {
		if (!items.length) return;
		const region = market;
		if (!region) throw new Error("Unsupported market region");

		const request = { edited: new Set<string>() };
		active = request;
		feedback.set(null);
		loading.set(true);
		try {
			const sourceIds = new Set(items.map(({ source_id }) => source_id));
			const result = await invoke<MarketPrice[]>("fetch_market_prices", {
				region,
				itemIds: [...sourceIds].join(","),
			});
			if (active !== request) return;

			if (!Array.isArray(result)) throw new Error("Invalid market price response");
			const prices = new Map<number, number>();
			for (const entry of result) {
				if (!entry || !Number.isSafeInteger(entry.id) || entry.id <= 0 ||
					!Number.isInteger(entry.price) || entry.price < 0) {
					throw new Error("Invalid market price response");
				}
				if (sourceIds.has(entry.id)) prices.set(entry.id, clampSavedInt(entry.price));
			}

			const previous = get(values);
			let next: Map<string, number> | undefined;
			for (const { id, source_id } of items) {
				const price = prices.get(source_id);
				// An omitted price can fall back to the last value from this market.
				if (price === undefined || request.edited.has(id) || (previous.has(id) && !automatic.has(id))) continue;
				if (price === 0) {
					if (automatic.delete(id)) (next ??= new Map(previous)).delete(id);
				} else if (price !== previous.get(id)) {
					automatic.add(id);
					(next ??= new Map(previous)).set(id, price);
				}
			}
			if (next) values.set(next);
		} catch (error) {
			if (active === request) {
				feedback.set("failed");
				throw error;
			}
		} finally {
			if (active === request) invalidate();
		}
	}

	return { loading, feedback, resetValues, setManualValue, refresh };
}
