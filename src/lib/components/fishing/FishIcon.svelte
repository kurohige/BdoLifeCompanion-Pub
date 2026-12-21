<!--
	A fish's icon from static/items/<icon>.png. A fish the app has no icon for (about 100 until the owner
	fetches them) or whose file fails to load shows a neutral tile with a fish silhouette: the
	item-frame ground the other item boxes use, never an emoji. The size is the caller's.
-->
<script lang="ts">
	/** `generic`: not a fish (a key, a relic shard): the plain item frame, no silhouette. */
	let { icon, size, generic = false }: { icon: string; size: number; generic?: boolean } = $props();

	// The stem that failed, so a new fish starts again at its own icon.
	let failedFor = $state("");
	const src = $derived(icon && failedFor !== icon ? `/items/${icon}.png` : "");
</script>

<span class="fish-icon" style="width:{size}px;height:{size}px" aria-hidden="true">
	{#if src}
		<img {src} alt="" onerror={() => (failedFor = icon)} />
	{:else if !generic}
		<svg viewBox="0 0 24 24" width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
			<path d="M2.5 12c3-4.2 7-6 11-5.2 2.4.5 4.3 2.2 6 5.2-1.7 3-3.6 4.7-6 5.2-4 .8-8-1-11-5.2z" />
			<path d="M19.5 12 23 8.6M19.5 12 23 15.4" />
			<circle cx="7.6" cy="10.6" r="0.9" fill="currentColor" stroke="none" />
		</svg>
	{/if}
</span>

<style>
	.fish-icon {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		border-radius: 4px;
		background: var(--gold-well, var(--overlay-chip));
		color: var(--gold-caption, var(--ink-faint));
		box-shadow: inset 0 0 0 1px var(--gold-trim), 0 0 0 1px #322b20;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: contain;
		display: block;
		box-sizing: border-box;
		padding: 2px;
	}
</style>
