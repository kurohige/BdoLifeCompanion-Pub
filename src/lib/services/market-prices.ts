/**
 * Pure helpers for the recipe market prices (docs/MARKET_PRICES_DESIGN.md):
 * name to game id, batching, merging an answer, lookup, ordering and the compact
 * list format. No stores, no network.
 */

import type { MarketPricesFile } from "$lib/models/market-prices";
import { fmtClock } from "$lib/utils/time";
import { inventoryKey } from "./inventory-keys";

// The Siege crystal tooltip explicitly excludes it from the Central Market.
const NON_MARKET_PRODUCTS = new Set([768768]);

/**
 * The game id of a recipe's product, by name (same key as the item panel).
 * Null when the name is unknown, the item cannot be sold on the market, or the
 * recipe's stored `bdolyticsId` disagrees with the id found.
 */
export function productGameId(
	name: string,
	gameIds: ReadonlyMap<string, number>,
	bdolyticsId?: number,
): number | null {
	const id = gameIds.get(inventoryKey(name));
	if (id === undefined || NON_MARKET_PRODUCTS.has(id)) return null;
	if (bdolyticsId !== undefined && bdolyticsId !== id) return null;
	return id;
}

/** Remove duplicates (first seen wins) and cut into chunks of at most `size`. */
export function idBatches(ids: readonly number[], size = 100): number[][] {
	const unique = [...new Set(ids)];
	const out: number[][] = [];
	for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
	return out;
}

/**
 * Merge one market answer into a region's prices. Every asked id is deleted first,
 * so an item the answer leaves out (or prices at 0) loses its stale price. Returns a
 * new object.
 */
export function mergeBatch(
	prices: Record<string, number>,
	asked: readonly number[],
	answer: readonly { id: number; price: number }[],
): Record<string, number> {
	const next = { ...prices };
	const requested = new Set(asked);
	for (const id of requested) delete next[String(id)];
	for (const e of answer) {
		if (requested.has(e.id) && Number.isFinite(e.price) && e.price > 0) next[String(e.id)] = e.price;
	}
	return next;
}

/** The saved price of an item in a region, or null (no price is never 0). */
export function priceOf(
	file: MarketPricesFile | null,
	region: string,
	id: number | null,
): number | null {
	if (!file || id === null) return null;
	const p = file.regions[region]?.prices[String(id)];
	return typeof p === "number" && p > 0 ? p : null;
}

/**
 * The estimated market profit of a logged craft: the price of ONE product times the amount
 * yielded (docs/MARKET_PRICES_DESIGN.md: profit is the value of what was made, nothing else).
 * undefined when there is no price or nothing was yielded: such a craft stays without silver,
 * never 0. A whole number within the JS safe-integer range (silver passes the i32 limit; Rust
 * saves it as i64).
 */
export function craftSilver(price: number | null, yielded: number): number | undefined {
	if (price === null || !Number.isFinite(price) || price <= 0) return undefined;
	if (!Number.isFinite(yielded) || yielded <= 0) return undefined;
	const total = Math.round(price * yielded);
	return total > 0 ? Math.min(total, Number.MAX_SAFE_INTEGER) : undefined;
}

/** Order by profit; a missing price sorts last in both directions. */
export function compareProfit(
	a: number | null,
	b: number | null,
	dir: "desc" | "asc" = "desc",
): number {
	if (a === null && b === null) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return dir === "desc" ? b - a : a - b;
}

/** Look up each recipe's price once; equal and missing prices keep their input order. */
export function sortByProfit<T extends { name: string; bdolytics_id?: number }>(
	recipes: readonly T[],
	profitOf: (name: string, bdolyticsId?: number) => number | null,
): T[] {
	const priced = recipes.map((recipe) => ({ recipe, profit: profitOf(recipe.name, recipe.bdolytics_id) }));
	priced.sort((a, b) => compareProfit(a.profit, b.profit));
	return priced.map(({ recipe }) => recipe);
}

/** Show only the clock for today's prices. Older prices use the list date format too. */
export function formatMarketPriceTime(
	fetchedAt: number,
	localDayStart: number,
	use24h: boolean,
	formatDate: (when: Date, now: Date) => string,
): string {
	const date = new Date(fetchedAt);
	const today = new Date(localDayStart);
	const time = fmtClock(date, use24h);
	return date.toDateString() === today.toDateString() ? time : `${formatDate(date, today)} ${time}`;
}

// Rows in a recipe list share the current locale.
let profitFormat: { locale: string; formatter: Intl.NumberFormat } | undefined;

/** 950, 12.5K, 840K, 1.25M: three significant digits, decimal mark from `locale`. */
export function formatProfitCompact(n: number, locale: string): string {
	if (profitFormat?.locale !== locale) {
		profitFormat = { locale, formatter: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }) };
	}
	const fmt = profitFormat.formatter;
	if (n < 1000) return fmt.format(n);
	const units: [number, string][] = [
		[1e6, "M"],
		[1e3, "K"],
	];
	for (let i = 0; i < units.length; i++) {
		const [size, suffix] = units[i];
		if (n < size) continue;
		let v = parseFloat((n / size).toPrecision(3));
		if (v >= 1000 && i > 0) {
			// 999,999 rounds to 1000K: show 1M instead.
			const [bigSize, bigSuffix] = units[i - 1];
			v = parseFloat((n / bigSize).toPrecision(3));
			return fmt.format(v) + bigSuffix;
		}
		return fmt.format(v) + suffix;
	}
	return fmt.format(n);
}
