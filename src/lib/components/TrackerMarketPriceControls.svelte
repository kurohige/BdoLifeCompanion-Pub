<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import { Button } from "$lib/components/ui";
	import { settingsStore } from "$lib/stores/settings";
	import { resolveMarketRegion } from "$lib/stores/market-region";

	let { loading, feedback, hasPrices, missingValues, refresh }: {
		loading: boolean;
		feedback: "failed" | "switched" | null;
		hasPrices: boolean;
		missingValues: boolean;
		refresh: () => Promise<void>;
	} = $props();

	const region = $derived(resolveMarketRegion($settingsStore));
	const status = $derived(
		!region ? m.market_prices_invalid()
			: loading ? m.market_prices_refreshing()
			: feedback === "failed" ? m.market_prices_failed()
			: feedback === "switched" ? m.market_prices_switched()
			: hasPrices ? m.market_prices_available()
			: m.market_prices_none()
	);

	async function handleRefresh() {
		try {
			await refresh();
		} catch {
			// The tracker store exposes feedback for the active request.
		}
	}
</script>

<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
	<Button type="button" variant="secondary" size="sm" onclick={handleRefresh} disabled={loading || !region} aria-busy={loading} title={m.grinding_fetch_prices_title()}>
		{m.grinding_prices_btn()}
	</Button>
	<p class="text-fs-meta text-muted-foreground" role="status">
		{#if region}<strong>{m.market_prices_market({ region })}</strong>{" · "}{/if}{status}
		{#if missingValues}<span class="block">{m.market_prices_partial_total()}</span>{/if}
	</p>
</div>
