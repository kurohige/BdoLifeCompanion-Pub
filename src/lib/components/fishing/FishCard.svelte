<!--
	The fish card, the main result of the Fishing tab: the picked fish (icon 32, name, the Spanish name
	small, grade, methods) and one row per water zone, best first. Pointing at a row marks that zone
	on the map, clicking it goes there. Eight rows, then "Show all N". On a narrow window it folds to
	one line ("Snakehead · 10 zones") that opens with a tap.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { FishingFish } from "$lib/models/fishing";
	import type { FishingData } from "$lib/services/fishing-load";
	import { fishZoneRows, unmarkedRegions, type FishZoneRow } from "$lib/services/fishing-zones";
	import { fishingCardFoldedStore, fishingListExpandedStore } from "$lib/stores/ui-state";
	import FishIcon from "./FishIcon.svelte";
	import { fmtPerCast, fmtShare, gradeLabel, methodLabel, zonesText } from "./fishing-labels";

	let {
		fish,
		data,
		narrow,
		onHover,
		onZoneClick,
	}: {
		fish: FishingFish;
		data: FishingData;
		/** The window is at its narrowest: the card folds unless the user opened it. */
		narrow: boolean;
		onHover: (zone: number | null) => void;
		onZoneClick: (zone: number) => void;
	} = $props();

	const VISIBLE_ROWS = 8;

	const fz = $derived(data.byFish.get(fish.id));
	const rows = $derived(fishZoneRows(fz, data.zones.zones));
	const regions = $derived(unmarkedRegions(fz, data.zones.zones));
	const hasRates = $derived(rows.some((r) => r.tier === "rates"));
	const folded = $derived($fishingCardFoldedStore ?? narrow);
	const shown = $derived($fishingListExpandedStore ? rows : rows.slice(0, VISIBLE_ROWS));

	function detail(r: FishZoneRow): string {
		switch (r.kind) {
			case "rod": {
				const e = r.rod[0];
				return m.fishing_row_rod({ group: gradeLabel(e.group), group_pct: fmtShare(e.groupPct), pct: fmtShare(e.pct) });
			}
			case "harpoon":
				return m.fishing_row_harpoon({ pct: fmtShare(r.harpoon ?? 0) });
			case "zero": {
				const e = r.rod[0];
				return e ? m.fishing_row_zero({ group: gradeLabel(e.group) }) : "";
			}
			default:
				return m.fishing_row_seen();
		}
	}

	function chance(r: FishZoneRow): string {
		return r.kind === "rod" || r.kind === "zero" ? m.fishing_row_per_cast({ pct: fmtPerCast(r.perCast) }) : "";
	}

	function toggleFold() {
		fishingCardFoldedStore.set(!folded);
	}
</script>

<section class="fish-card paper-card" class:narrow aria-label={fish.en}>
	<div class="head">
		<FishIcon icon={fish.icon} size={32} />
		<div class="who">
			<span class="title">
				<span class="name">{fish.en}</span>
				{#if !folded && fish.es && fish.es !== fish.en}<span class="es">{fish.es}</span>{/if}
			</span>
			{#if folded}
				<span class="sub">{zonesText(rows.length)}</span>
			{:else}
				<span class="sub tags">
					<span>{gradeLabel(fish.grade)}</span>
					{#each fish.methods as meth (meth)}
						<span class="sep" aria-hidden="true">·</span><span>{methodLabel(meth)}</span>
					{/each}
				</span>
			{/if}
		</div>
		<button type="button" class="fold-btn" onclick={toggleFold} aria-expanded={!folded}>
			{folded ? m.fishing_card_show() : m.fishing_card_hide()}
		</button>
	</div>

	{#if !folded}
		{#if !hasRates}
			<p class="note">{m.fishing_card_no_rates()}</p>
		{/if}
		<ul class="rows">
			{#each shown as r (r.zone)}
				<li>
					<button
						type="button"
						class="zone-row"
						class:seen={r.tier === "seen"}
						onmouseenter={() => onHover(r.zone)}
						onmouseleave={() => onHover(null)}
						onfocus={() => onHover(r.zone)}
						onblur={() => onHover(null)}
						onclick={() => onZoneClick(r.zone)}
					>
						<span class="zname">{r.name}</span>
						<span class="zdetail">{detail(r)}</span>
						<span class="zchance">{chance(r)}</span>
					</button>
				</li>
			{/each}
		</ul>
		{#if rows.length > VISIBLE_ROWS}
			<button type="button" class="more-btn" onclick={() => fishingListExpandedStore.set(!$fishingListExpandedStore)}>
				{$fishingListExpandedStore ? m.fishing_card_show_fewer() : m.fishing_card_show_all({ count: rows.length })}
			</button>
		{/if}
		{#if regions.length > 0}
			<p class="note">{m.fishing_card_unmarked({ regions: regions.join(", ") })}</p>
		{/if}
		<p class="incomplete">{m.fishing_incomplete_note()}</p>
	{/if}
</section>

<style>
	.fish-card {
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-height: 0;
		padding: 6px 10px;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.who {
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.title {
		display: flex;
		align-items: baseline;
		gap: 8px;
		min-width: 0;
	}
	.name {
		flex: none;
		max-width: 100%;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		font-weight: var(--fw-strong);
		color: var(--gold-heading);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.es {
		min-width: 0;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--gold-caption);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sub {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--gold-caption);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tags {
		display: flex;
		gap: 5px;
	}
	.fold-btn,
	.more-btn {
		flex: none;
		padding: 2px 8px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--gold-ink);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		cursor: pointer;
	}
	.fold-btn { color: var(--gold-heading); box-shadow: inset 0 0 0 1px var(--gold-trim); }
	.fold-btn:hover { background: #ffffff20; }
	.more-btn:hover {
		background: var(--gold-selected);
	}
	.fold-btn:focus-visible { outline: 2px solid var(--gold-heading); outline-offset: 1px; }
	.more-btn:focus-visible,
	.zone-row:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.more-btn {
		align-self: flex-start;
	}
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
		/* Eight rows must not push the map out on a short window. */
		max-height: clamp(72px, 17vh, 160px);
		overflow-y: auto;
	}
	.zone-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		align-items: baseline;
		gap: 2px 10px;
		width: 100%;
		padding: 2px 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		text-align: left;
		color: var(--on-surface);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		cursor: pointer;
	}
	.zone-row:is(:hover, :focus-visible) {
		background: var(--gold-selected);
		box-shadow: inset 3px 0 var(--gold-ink);
	}
	.zname {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.zdetail {
		color: var(--ink-muted);
		white-space: nowrap;
	}
	.zchance {
		min-width: 9ch;
		text-align: right;
		font-weight: var(--fw-strong);
		white-space: nowrap;
	}
	.zone-row.seen .zname {
		font-style: italic;
	}
	@container fish-card (max-width: 545px) {
		.zone-row { grid-template-columns: minmax(0, 1fr) auto; }
		.zname { grid-column: 1 / -1; }
		.zdetail { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
	}
	.narrow .zchance {
		min-width: 0;
	}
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

	.fish-card { container: fish-card / inline-size; border-color: var(--gold-line); }
	.head {
		margin: -6px -10px -2px;
		padding: 6px 10px 2px;
		background: var(--gold-header);
		border-radius: 9px 9px 0 0;
		box-shadow: inset 0 -1px var(--gold-trim);
	}
	.head:last-child { border-radius: 9px; margin-bottom: -6px; padding-bottom: 6px; }
	.zchance { color: var(--gold-ink); font-variant-numeric: tabular-nums; }
	.zchance:empty { display: none; }
	.zone-row:has(.zchance:empty) .zdetail { grid-column: 2 / -1; text-align: right; }
	@container fish-card (max-width: 545px) {
		.zone-row:has(.zchance:empty) .zdetail { grid-column: 1 / -1; text-align: left; }
	}
	.zone-row.seen .zdetail { color: var(--ink-mid); font-weight: var(--fw-strong); }
	.zone-row:focus-visible { outline-offset: -2px; }
</style>
