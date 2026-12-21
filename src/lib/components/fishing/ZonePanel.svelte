<!--
	The zone panel of the Fishing tab (docs/FISHING_ZONES_DESIGN.md section 4): what a clicked water
	zone can give. Rod groups in slot order with their share (0 % groups included), each with its rows
	(icon 28, name, share of the group, chance per cast); the harpoon in its own section with no
	per-cast figure; non-fish rows inside their group (they are part of its 100 %); the fish the
	community has seen here, each a link that picks that fish; or "no data". The picked fish's row is
	marked. Zone names stay English in both languages.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { FishingZone } from "$lib/models/fishing";
	import type { FishingData } from "$lib/services/fishing-load";
	import { lootIconStem, zoneLootView, type LootRow } from "$lib/services/fishing-zones";
	import FishIcon from "./FishIcon.svelte";
	import { fmtPerCast, fmtShare, gradeLabel } from "./fishing-labels";

	let {
		zone,
		data,
		selectedFish,
		onClose,
		onPickFish,
	}: {
		zone: FishingZone;
		data: FishingData;
		/** The fish picked in the search, whose row is marked. */
		selectedFish: number | null;
		onClose: () => void;
		onPickFish: (id: number) => void;
	} = $props();

	const view = $derived(zoneLootView(zone));
	const noData = $derived(!view.hasRates && view.seen.length === 0);

	function nameOf(r: LootRow): string {
		const f = data.fishById.get(r.item);
		if (f) return f.en;
		return r.label ?? m.fishing_panel_unknown_item({ id: r.item });
	}
</script>

{#snippet lootRow(r: LootRow, harpoon: boolean)}
	{@const f = data.fishById.get(r.item)}
	<li class="loot" class:harpoon class:picked={r.item === selectedFish} aria-current={r.item === selectedFish ? "true" : undefined}>
		<FishIcon icon={lootIconStem(f?.icon, r.icon)} size={28} generic={!f} />
		<span class="lname" title={r.item === selectedFish ? m.fishing_panel_selected() : undefined}>{nameOf(r)}</span>
		{#if harpoon}
			<span class="lshare">{m.fishing_panel_harpoon_share({ pct: fmtShare(r.pct) })}</span>
		{:else}
			<span class="nums">
				<span class="lshare">{m.fishing_panel_of_group({ pct: fmtShare(r.pct) })}</span>
				{#if r.perCast !== null}<span class="lcast">{m.fishing_row_per_cast({ pct: fmtPerCast(r.perCast) })}</span>{/if}
			</span>
		{/if}
	</li>
{/snippet}

<aside class="zone-panel paper-card" aria-label={m.fishing_panel_label()}>
	<div class="head">
		<div class="who">
			<span class="zname">{zone.name}</span>
			{#if !view.hasRates && !noData}
				<span class="sub">{m.fishing_panel_no_rates()}</span>
			{/if}
		</div>
		<button type="button" class="close-btn" onclick={onClose} aria-label={m.fishing_panel_close()} title={m.fishing_panel_close()}>
			<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
				<path d="M6 6l12 12M18 6L6 18" />
			</svg>
		</button>
	</div>

	<div class="body">
		{#if noData}
			<p class="note">{m.fishing_panel_no_data()}</p>
		{/if}

		{#each view.groups as g (g.slot)}
			<section class="group">
				<h4>{m.fishing_panel_group_head({ group: gradeLabel(g.group), pct: fmtShare(g.pct) })}</h4>
				<ul>
					{#each g.rows as r (r.item)}
						{@render lootRow(r, false)}
					{/each}
				</ul>
			</section>
		{/each}

		{#if view.harpoon.length > 0}
			<section class="group">
				<h4>{m.fishing_method_harpoon()}</h4>
				<p class="hint">{m.fishing_panel_harpoon_hint()}</p>
				<ul>
					{#each view.harpoon as r (r.item)}
						{@render lootRow(r, true)}
					{/each}
				</ul>
			</section>
		{/if}

		{#if view.seen.length > 0}
			<section class="group">
				<h4>{m.fishing_panel_seen()}</h4>
				<p class="hint">{m.fishing_panel_seen_hint()}</p>
				<ul class="seen-list">
					{#each view.seen as id (id)}
						{@const f = data.fishById.get(id)}
						<li class="loot" class:picked={id === selectedFish}>
							<FishIcon icon={f?.icon ?? ""} size={28} generic={!f} />
							{#if f}
								<button type="button" class="fish-link" title={m.fishing_panel_pick({ name: f.en })} onclick={() => onPickFish(id)}>{f.en}</button>
							{:else}
								<span class="lname">{m.fishing_panel_unknown_item({ id })}</span>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		<p class="incomplete">{m.fishing_incomplete_note()}</p>
	</div>
</aside>

<style>
	.zone-panel {
		display: flex;
		flex-direction: column;
		min-height: 0;
		max-height: 100%;
		padding: 6px 10px 8px;
		gap: 4px;
	}
	.head {
		flex: none;
		display: flex;
		align-items: flex-start;
		gap: 6px;
	}
	.who {
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.zname {
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		font-weight: var(--fw-strong);
		color: var(--gold-heading);
		overflow-wrap: anywhere;
	}
	.sub {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--gold-caption);
	}
	.close-btn {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--gold-caption);
		cursor: pointer;
	}
	.close-btn:hover {
		background: #ffffff20;
		color: var(--gold-heading);
	}
	.close-btn:focus-visible { outline: 2px solid var(--gold-heading); }
	.fish-link:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.group h4 {
		margin: 0;
		padding-bottom: 2px;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-strong);
		color: var(--gold-ink);
		border-bottom: 1px solid var(--gold-line);
	}
	.group ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.hint,
	.note,
	.incomplete {
		margin: 0;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.incomplete {
		color: var(--ink-faint);
	}
	.loot {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 0 8px;
		padding: 2px 4px;
		border-radius: 4px;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--on-surface);
	}
	.loot > :global(.fish-icon) {
		grid-row: 1 / span 2;
	}
	.lname,
	.fish-link {
		grid-column: 2 / -1;
		min-width: 0;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		overflow-wrap: break-word;
	}
	/* Name on the first line; the share and the chance per cast under it (the panel can be narrow). */
	.nums {
		grid-column: 2 / -1;
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0 8px;
	}
	.lshare {
		color: var(--ink-muted);
	}
	.lcast {
		margin-left: auto;
		font-weight: var(--fw-strong);
		white-space: nowrap;
	}
	/* The harpoon has one figure: on the name's line. */
	.loot.harpoon .lname {
		grid-column: 2;
	}
	.loot.harpoon .lshare {
		grid-column: 3;
		grid-row: 1;
	}
	.loot.picked {
		background: var(--gold-selected);
		box-shadow: inset 3px 0 0 var(--gold-ink);
	}
	.loot.picked .lname,
	.loot.picked .fish-link {
		font-weight: var(--fw-strong);
	}
	.fish-link {
		padding: 0;
		border: 0;
		background: none;
		text-align: left;
		color: var(--teal);
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.seen-list .loot {
		grid-template-columns: auto minmax(0, 1fr);
	}
	.seen-list .loot > :global(.fish-icon) {
		grid-row: auto;
	}

	.zone-panel { border-color: var(--gold-line); box-shadow: var(--shadow-float); }
	.head {
		margin: -6px -10px 0;
		padding: 6px 10px 4px;
		background: var(--gold-header);
		border-radius: 9px 9px 0 0;
		box-shadow: inset 0 -1px var(--gold-trim);
	}
	.nums, .lshare { font-variant-numeric: tabular-nums; }
	.loot + .loot { border-top: 1px solid var(--divider); }
	.loot:not(.picked):hover { background: var(--gold-wash); }
</style>
