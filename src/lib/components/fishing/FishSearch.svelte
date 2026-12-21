<!--
	The fish search of the Fishing tab: the autocomplete pattern (opens at 2 characters, at most 15
	rows with icon, name, grade and zone count, arrow keys, Home/End, Enter, Esc, hover moves the
	highlight, the active row scrolls into view, combobox/listbox roles, `data-app-search` so "/"
	focuses it). Picking sets the fish; the clear button empties it.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { FishingFish } from "$lib/models/fishing";
	import type { FishingData } from "$lib/services/fishing-load";
	import { hitTier, searchFish } from "$lib/services/fishing-zones";
	import { goalListKey, goalListTyped } from "$lib/services/goal-search";
	import { fishingFishStore, fishingSearchStore } from "$lib/stores/ui-state";
	import FishIcon from "./FishIcon.svelte";
	import { gradeLabel, zonesText } from "./fishing-labels";

	let { data, onPick, onClear }: { data: FishingData; onPick: (f: FishingFish) => void; onClear: () => void } = $props();

	let listOpen = $state(false);
	let listIndex = $state(0);
	let inputEl = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLDivElement | null>(null);
	let blurTimer: ReturnType<typeof setTimeout> | undefined;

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
	const activeIdx = $derived(Math.min(listIndex, Math.max(rows.length - 1, 0)));
	const selected = $derived($fishingFishStore === null ? null : (data.fishById.get($fishingFishStore) ?? null));

	$effect(() => {
		const idx = activeIdx;
		if (!listOpen || !listEl) return;
		requestAnimationFrame(() => {
			(listEl?.querySelector(`[data-idx="${idx}"]`) as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
		});
	});

	function pick(f: FishingFish) {
		fishingSearchStore.set(f.en);
		listOpen = false;
		listIndex = 0;
		onPick(f);
	}

	function clear() {
		fishingSearchStore.set("");
		listOpen = false;
		listIndex = 0;
		onClear();
		inputEl?.focus();
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === "Enter" && e.repeat) {
			e.preventDefault();
			return;
		}
		if (e.key === "Escape" && listOpen) {
			e.preventDefault();
			e.stopPropagation();
			listOpen = false;
			return;
		}
		const hit = goalListKey({ open: listOpen, index: activeIdx }, e.key, rows.length);
		if (!hit) return;
		e.preventDefault();
		listOpen = hit.state.open;
		listIndex = hit.state.index;
		const row = hit.pick === undefined ? undefined : rows[hit.pick];
		if (row) pick(row.fish);
	}
</script>

<div class="fish-search">
	<input
		bind:this={inputEl}
		type="text"
		class="search-input"
		class:has-clear={$fishingSearchStore !== "" || selected}
		bind:value={$fishingSearchStore}
		onfocus={() => {
			clearTimeout(blurTimer);
			// A picked fish's own name does not need its list again.
			listOpen = !(selected && $fishingSearchStore === selected.en);
		}}
		oninput={() => {
			const s = goalListTyped();
			listOpen = s.open;
			listIndex = s.index;
		}}
		onblur={() => (blurTimer = setTimeout(() => (listOpen = false), 200))}
		onkeydown={onKeyDown}
		data-app-search
		autocomplete="off"
		placeholder={m.fishing_search_placeholder()}
		aria-label={m.fishing_search_label()}
		role="combobox"
		aria-expanded={listOpen && rows.length > 0}
		aria-autocomplete="list"
		aria-controls="fish-search-listbox"
		aria-activedescendant={listOpen && rows.length > 0 ? `fish-row-${activeIdx}` : undefined}
	/>
	{#if $fishingSearchStore !== "" || selected}
		<button type="button" class="clear-btn" onclick={clear} aria-label={m.fishing_search_clear()}>
			<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
				<path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
			</svg>
		</button>
	{/if}
	{#if listOpen && $fishingSearchStore.trim().length >= 2}
		<div bind:this={listEl} id="fish-search-listbox" role="listbox" class="search-list paper-dropdown">
			{#each rows as row, i (row.fish.id)}
				<!-- mousedown + preventDefault: the box keeps focus until the pick is made. -->
				<button
					id="fish-row-{i}"
					type="button"
					role="option"
					tabindex="-1"
					aria-selected={i === activeIdx}
					data-idx={i}
					class="search-opt"
					class:active={i === activeIdx}
					onmousedown={(e) => {
						e.preventDefault();
						pick(row.fish);
					}}
					onmousemove={() => (listIndex = i)}
				>
					<FishIcon icon={row.fish.icon} size={28} />
					<span class="opt-name">
						{row.fish.en}
						{#if row.viaSpanish && row.fish.es}<span class="opt-es">{row.fish.es}</span>{/if}
					</span>
					<span class="opt-meta" class:no-rates={noRates.has(row.fish.id)}>
						{gradeLabel(row.fish.grade)}
						<span class="opt-sep" aria-hidden="true">·</span>
						{#if noRates.has(row.fish.id)}
							{m.fishing_tag_no_rates()}
						{:else}
							{zonesText(row.zones)}
						{/if}
					</span>
				</button>
			{/each}
			{#if rows.length === 0}
				<div class="search-none">{m.fishing_search_none()}</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.fish-search {
		position: relative;
		flex: none;
		z-index: 30;
	}
	.search-input {
		width: 100%;
		padding: 4px 8px;
		background: hsl(var(--input));
		color: hsl(var(--foreground));
		border: 1px solid var(--gold-line);
		border-radius: 4px;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.search-input.has-clear {
		padding-right: 30px;
	}
	.search-input:focus-visible {
		outline: 2px solid var(--gold-ink);
		outline-offset: 1px;
	}
	.clear-btn {
		position: absolute;
		top: 50%;
		right: 4px;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--ink-muted);
		cursor: pointer;
	}
	.clear-btn:hover {
		background: var(--surface-container);
		color: var(--on-surface);
	}
	.clear-btn:focus-visible {
		outline: 2px solid hsl(var(--primary));
	}
	.search-list {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		margin-top: 2px;
		max-height: 320px;
		overflow-y: auto;
	}
	.search-opt {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-width: 0;
		padding: 3px 8px;
		background: none;
		border: 0;
		text-align: left;
		color: var(--on-surface);
		cursor: pointer;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.search-opt.active {
		background: var(--gold-selected);
		box-shadow: inset 3px 0 var(--gold-ink);
	}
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
	.opt-sep {
		margin: 0 2px;
	}
	.search-none {
		padding: 6px 8px;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-faint);
	}

	.search-list { border-color: var(--gold-line); }
	.opt-meta.no-rates { color: var(--gold-ink); font-weight: var(--fw-strong); }
	.search-opt + .search-opt { border-top: 1px solid var(--divider); }
</style>
