import { get } from "svelte/store";
import { DEFAULT_SETTINGS, isMarketRegion, type AppSettings, type MarketRegion } from "$lib/services/persistence";
import { settingsStore } from "./settings";

export function resolveMarketRegion(settings: Pick<AppSettings, "market_region" | "server_region">): MarketRegion | null {
	if (settings.market_region) return isMarketRegion(settings.market_region) ? settings.market_region : null;
	if (isMarketRegion(settings.server_region)) return settings.server_region;
	return isMarketRegion(DEFAULT_SETTINGS.market_region) ? DEFAULT_SETTINGS.market_region : null;
}

export function currentMarketRegion(): MarketRegion | null {
	return resolveMarketRegion(get(settingsStore));
}
