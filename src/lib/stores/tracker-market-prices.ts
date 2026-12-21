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
			const result = await invoke<MarketPrice[]>("fetch_market_prices", {
				region,
				itemIds: items.map((item) => item.source_id).join(","),
			});
			if (active !== request) return;

			const prices = new Map(result.map(({ id, price }) => [id, price]));
			const next = new Map(get(values));
			for (const { id, source_id } of items) {
				const price = clampSavedInt(prices.get(source_id) ?? 0);
				if (price <= 0 || request.edited.has(id) || (next.has(id) && !automatic.has(id))) continue;
				automatic.add(id);
				next.set(id, price);
			}
			values.set(next);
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
