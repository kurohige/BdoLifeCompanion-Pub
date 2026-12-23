<script lang="ts">
	import { itemPanelStore, openItemPanel } from "$lib/stores/item-info";
	import { m } from "$lib/paraglide/messages";

	let { name, image, note, size = 32 }: {
		name: string;
		image?: string;
		note: string;
		size?: number;
	} = $props();
	let trigger = $state<HTMLButtonElement>();
</script>

<button
	type="button"
	bind:this={trigger}
	class="item-trigger detail-button shrink-0 rounded"
	class:is-open={!!trigger && $itemPanelStore?.trigger === trigger}
	class:icon-frame={!!image}
	style:width={image ? size + "px" : undefined}
	style:height={image ? size + "px" : undefined}
	aria-label={m.item_panel_open({ name })}
	title={m.item_panel_open({ name })}
	onclick={(e) => openItemPanel(name, e.currentTarget, { detail: { image, note } })}
>
	{#if image}
		<img src={"/" + image} alt="" class="w-full h-full rounded object-contain" />
	{:else}
		<span aria-hidden="true">ⓘ</span>
	{/if}
</button>

<style>
	.detail-button { cursor: pointer; color: var(--gold-ink); }
	.detail-button:hover, .detail-button:focus-visible { outline: 2px solid var(--gold-ink); outline-offset: 1px; }
	.detail-button span { display: grid; place-items: center; width: 24px; height: 24px; font-size: 18px; }
</style>
