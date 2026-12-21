<script lang="ts">
	import RoutesView from "./RoutesView.svelte";
	import LogsView from "./LogsView.svelte";
	import BarterInventory from "./BarterInventory.svelte";
	import ShipProgress from "./ShipProgress.svelte";
	import ParleyCalculator from "./ParleyCalculator.svelte";
	import SailorTracker from "./SailorTracker.svelte";
	import { barterSubTabStore, type BarterSubTab } from "$lib/stores";
	import { m } from "$lib/paraglide/messages";
	import ErrorGuard from "./ErrorGuard.svelte";
	import SubTabs from "$lib/components/ui/SubTabs.svelte";

	// Migrate legacy "tracker" selection from older app versions to the new "routes" tab.
	$effect(() => {
		if ($barterSubTabStore === "tracker") barterSubTabStore.set("routes");
	});

	// Labels resolved at render so they re-translate on locale change.
	let subTabs = $derived([
		{ id: "routes", label: m.bartering_subtab_routes() },
		{ id: "logs", label: m.bartering_subtab_logs() },
		{ id: "inventory", label: m.bartering_subtab_inventory() },
		{ id: "ships", label: m.bartering_subtab_ships() },
		{ id: "parley", label: m.bartering_subtab_parley() },
		{ id: "sailors", label: m.bartering_subtab_sailors() },
	]);
</script>

<div class="bartering flex flex-col flex-1 min-h-0">
	<!-- Sub-tabs (unified, sticky) -->
	<div class="subtab-bar sticky top-3 z-10 mb-2 -mx-2 px-2 border-b border-outline-variant shrink-0" style="background: var(--surface-lowest);">
		<SubTabs
			tabs={subTabs}
			active={$barterSubTabStore}
			onSelect={(id) => barterSubTabStore.set(id as BarterSubTab)}
		/>
	</div>

	<div class="flex-1 min-h-0 flex flex-col">
		<ErrorGuard resetKey={$barterSubTabStore}>
		{#if $barterSubTabStore === "routes" || $barterSubTabStore === "tracker"}
			<RoutesView />
		{:else if $barterSubTabStore === "logs"}
			<LogsView />
		{:else if $barterSubTabStore === "inventory"}
			<BarterInventory />
		{:else if $barterSubTabStore === "ships"}
			<ShipProgress />
		{:else if $barterSubTabStore === "parley"}
			<ParleyCalculator />
		{:else}
			<SailorTracker />
		{/if}
		</ErrorGuard>
	</div>
</div>

<style>
	.bartering :global(.paper-card) { border-color: var(--gold-line); }
	.bartering :global(.icon-frame) {
		background: var(--gold-well);
		border-color: var(--gold-trim);
		box-shadow: 0 0 0 1px #322b20, 0 0 0 2px var(--gold-trim);
	}
	.bartering :global(.font-mono) { font-variant-numeric: tabular-nums; }
	.bartering :global(.ledger-head) { flex-wrap: wrap; column-gap: 6px; }
	.bartering :global(.ledger-title),
	.bartering :global(.ledger-total) { color: var(--gold-ink); }
	.bartering :global(.ledger-row:is(:hover, :focus-within)) { background: var(--gold-selected); }
	.bartering :global(.ledger-row .row-name),
	.bartering :global(.ledger-row .row-node) { white-space: normal; overflow-wrap: anywhere; }
	.bartering :global(.ledger-row .row-silver) { font-weight: var(--fw-strong); }
	.bartering :global(.ship-choice[aria-pressed="true"]) {
		background: var(--gold-selected);
		border-color: var(--gold-ink);
		color: var(--gold-ink);
	}
</style>
