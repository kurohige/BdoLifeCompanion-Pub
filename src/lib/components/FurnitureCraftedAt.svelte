<!--
	"Crafted at" on the recipe card (docs/mockups/furniture, artboard 2): a grid of rows on the
	ingredient-row ground, reflowing with the crafting column. Rows are information, not buttons:
	there is no house picture and no place to go to. (The item panel draws its own text rows.)
	My workshops (W4, artboard 3): a house of yours in reach is on the teal ground ("Yours · level 5"),
	one too low on the rust "short" ground ("Yours at level 2 · needs level 3"). Levels are set in the panel.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { CraftedAtRow } from "$lib/services/furniture-filter";
	import { cpText, cpTitle, workshopPlace, workshopTypeFull } from "./furniture-labels";

	let { rows }: { rows: CraftedAtRow[] } = $props();
</script>

<div class="ca-grid">
	{#each rows as row, i (`${i}:${row.workshop.id}`)}
		{@const w = row.workshop}
		<div class="ca-row {row.reach === 'yours' ? 'ca-yours' : row.reach === 'low' ? 'ca-low' : ''}">
			<div class="ca-main">
				<div class="ca-house">{w.house}</div>
				<div class="ca-sub">{workshopPlace(w)} · {workshopTypeFull(w)}</div>
				{#if row.reach === "yours" && row.owned !== null}
					<div class="ca-mine">
						<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 5.2 4 7.6 8.6 2.4" /></svg>
						<span>{m.furniture_ca_yours({ level: row.owned })}</span>
					</div>
				{:else if row.reach === "low" && row.owned !== null}
					<div class="ca-mine">
						<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8.8V1.6M1.8 4.6 5 1.4l3.2 3.2" /></svg>
						<span>{m.furniture_ca_yours_low({ owned: row.owned, level: row.level })}</span>
					</div>
				{/if}
			</div>
			<div class="ca-side">
				<div class="ca-lvl">{m.furniture_level_of({ level: row.level, max: w.maxLevel })}</div>
				<div class="ca-cp" title={cpTitle(w)}>{cpText(w)}</div>
			</div>
		</div>
	{/each}
</div>

<style>
	.ca-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.ca-row {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 9px 12px;
		background: var(--row);
		border-radius: 10px;
		min-width: 0;
	}
	/* Yours, in reach: the app's "active / yours" teal. Yours, too low: the rust tint an ingredient you lack uses. */
	.ca-yours { background: var(--gold-selected); box-shadow: inset 3px 0 var(--gold-ink); }
	.ca-low {
		background: var(--rust-tint);
		box-shadow: inset 0 0 0 1px var(--rust-tint-border);
	}
	.ca-mine {
		display: flex;
		align-items: center;
		gap: 5px;
		margin-top: 3px;
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
	}
	.ca-mine svg { flex: none; }
	.ca-yours .ca-mine { color: var(--gold-ink); }
	.ca-low .ca-mine { color: var(--rust-ink); }
	.ca-yours .ca-sub { color: var(--ink-muted); }
	.ca-main { flex: 1; min-width: 0; }
	.ca-house {
		font: var(--fw-body) var(--fs-body)/1.3 'IBM Plex Sans', sans-serif;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.ca-sub {
		font-size: var(--fs-meta);
		line-height: 1.35;
		color: var(--ink-muted);
		margin-top: 2px;
	}
	.ca-side { flex: none; text-align: right; }
	.ca-lvl {
		font: var(--fw-title) var(--fs-body)/1.3 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		white-space: nowrap;
		margin-top: 1px;
	}
	.ca-cp {
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-faint);
		margin-top: 3px;
		white-space: nowrap;
	}
	/* Narrow crafting column: level and CP move under the name. */
	@container crafting (max-width: 460px) {
		.ca-row { flex-direction: column; gap: 3px; }
		.ca-side { text-align: left; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; }
		.ca-cp { margin-top: 0; }
	}
	@container crafting (max-width: 330px) {
		.ca-row { padding: 8px 10px; }
	}

</style>
