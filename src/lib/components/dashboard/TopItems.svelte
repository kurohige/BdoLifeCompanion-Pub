<script lang="ts">
	import DashCard from "./DashCard.svelte";
	import type { TopItem } from "$lib/services/dashboard-data";
	import type { ChartPalette } from "$lib/constants/chart-theme";
	import { formatNumber } from "$lib/utils/format";
	import { m } from "$lib/paraglide/messages";

	let { items, palette }: { palette: ChartPalette; items: TopItem[] } = $props();
</script>

<DashCard title={m.dashboard_top_items()}>
	<ul>
		{#each items as item (item.name)}
			<li>
				<span class="name" title={item.name}>{item.name}</span>
				<span class="bar" aria-hidden="true"><b style:width="{item.bar * 100}%" style:background={palette.itemBar}></b></span>
				<span class="count">{formatNumber(item.count)}</span>
			</li>
		{/each}
	</ul>
</DashCard>

<style>
	/* Subgrid: every row gets the width of the longest amount. */
	ul {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 54px auto;
		column-gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
		align-items: center;
		padding: 5px 0;
		border-top: 1px solid var(--hairline);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: var(--fw-title);
	}
	.bar {
		height: 8px;
		overflow: hidden;
		background: var(--track);
		border-radius: 4px;
	}
	.bar b {
		display: block;
		min-width: 1px;
		height: 100%;
		border-radius: 4px;
	}
	.count {
		color: var(--ink);
		text-align: right;
		font-family: "IBM Plex Mono", monospace;
		font-size: var(--fs-meta);
		font-weight: var(--fw-strong);
	}
	@container dash (min-width: 720px) {
		ul {
			grid-template-columns: minmax(0, 1fr) min(30%, 130px) auto;
		}
	}
</style>
