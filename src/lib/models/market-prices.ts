/**
 * Saved Central Market prices (market_prices.json). Mirrors the Rust
 * `MarketPricesFile` / `RegionPrices` exactly: a field added here must be added
 * there too, or the next save deletes it.
 */

export interface RegionPrices {
	/** Price of one item, by game id (as a string key). */
	prices: Record<string, number>;
	/** Time (ms since epoch) of each category's last complete refresh. */
	fetchedAt: Record<string, number>;
}

export interface MarketPricesFile {
	version: number;
	regions: Record<string, RegionPrices>;
}
