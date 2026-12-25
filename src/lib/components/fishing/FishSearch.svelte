<!--
	The fish search of the Fishing tab: the shared search box, at most 15 rows with icon, name,
	grade and zone count. Picking sets the fish; the clear button empties it.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { FishingFish } from "$lib/models/fishing";
	import type { FishingData } from "$lib/services/fishing-load";
	import { hitTier, searchFish } from "$lib/services/fishing-zones";
	import { fishingFishStore, fishingSearchStore } from "$lib/stores/ui-state";
	import { SearchCombo } from "$lib/components/ui";
	import FishIcon from "./FishIcon.svelte";
	import { gradeLabel, zonesText } from "./fishing-labels";

	let { data, onPick, onClear }: { data: FishingData; onPick: (f: FishingFish) => void; onClear: () => void } = $props();

	/** Fish whose every zone is a sighting without a rate: marked "no rates". */
	const noRates = $derived.by(() => {
		const out = new Set<number>();
		for (const f of data.fish.fish) {
			const hits = data.byFish.get(f.id)?.hits ?? [];
			if (!hits.some((h) => hitTier(h) === "rates")) out.add(f.id);
		}
		return out;
	});

	const rows = $derived(searchFish(data.fish.fish, $fishingSearchStore, data.byFish, { spanish: true, limit: 15 }));
	const selected = $derived($fishingFishStore === null ? null : (data.fishById.get($fishingFishStore) ?? null));
</script>

<SearchCombo
	id="fish-search"
	bind:value={$fishingSearchStore}
	{rows}
	keyOf={(r) => r.fish.id}
	onPick={(r) => {
		fishingSearchStore.set(r.fish.en);
		onPick(r.fish);
	}}
	placeholder={m.fishing_search_placeholder()}
	label={m.fishing_search_label()}
	emptyText={m.fishing_search_none()}
	minChars={2}
	picked={selected?.en ?? null}
	{onClear}
	clearLabel={m.fishing_search_clear()}
	--combo-list-height="320px"
	--combo-row-pad="3px"
	--combo-row-gap="8px"
	--combo-divider="1px solid var(--divider)"
>
	{#snippet row(r)}
		<FishIcon icon={r.fish.icon} size={28} />
		<span class="opt-name">
			{r.fish.en}
			{#if r.viaSpanish && r.fish.es}<span class="opt-es">{r.fish.es}</span>{/if}
		</span>
		<span class="opt-meta" class:no-rates={noRates.has(r.fish.id)}>
			{gradeLabel(r.fish.grade)}
			<span class="opt-sep" aria-hidden="true">·</span>
			{#if noRates.has(r.fish.id)}
				{m.fishing_tag_no_rates()}
			{:else}
				{zonesText(r.zones)}
			{/if}
		</span>
	{/snippet}
</SearchCombo>

<style>
	.opt-name {
		flex: 1 1 auto;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.opt-es {
		margin-left: 6px;
		font-size: var(--fs-meta);
		color: var(--ink-muted);
	}
	.opt-meta {
		flex: none;
		max-width: 46%;
		overflow-wrap: anywhere;
		text-align: right;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.opt-meta.no-rates { color: var(--gold-ink); font-weight: var(--fw-strong); }
	.opt-sep { margin: 0 2px; }
</style>
