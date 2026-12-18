<!--
	An item's picture by name, for the item panel. Tries each known source in turn
	(the recipe's own icon, the catalog's, then gathering, grinding and hunting), so
	Corn, Barley and Sweet Potato, which exist only under gathering/, still show.
	Draws nothing when every source fails; the box around it stays.
	`fallback` is the caller's own image path (the Planner passes the node's or recipe's), tried last,
	so a failed or empty item index still shows a picture.
-->
<script lang="ts">
	import { itemIndexStore } from "$lib/stores/item-info";
	import { imageCandidates } from "$lib/services/item-usage";

	let { name, fallback }: { name: string; fallback?: string } = $props();

	const sources = $derived.by(() => {
		const found = imageCandidates($itemIndexStore, name);
		return fallback && !found.includes(fallback) ? [...found, fallback] : found;
	});
	// How many sources failed, for which name: a new name starts again at the first.
	let failed = $state<{ name: string; count: number }>({ name: "", count: 0 });
	const src = $derived(sources[failed.name === name ? failed.count : 0]);
</script>

{#if src}
	<img
		src="/{src}"
		alt=""
		class="item-icon-img"
		onerror={() => (failed = { name, count: (failed.name === name ? failed.count : 0) + 1 })}
	/>
{/if}

<style>
	.item-icon-img {
		width: 100%;
		height: 100%;
		object-fit: contain;
		display: block;
	}
</style>
