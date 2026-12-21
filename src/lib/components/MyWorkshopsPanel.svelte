<!--
	My workshops (Furniture W4; docs/WORKSHOP_CRAFTING_DESIGN.md, docs/mockups/workshops artboards 4-6): every
	house in furniture.json, grouped by region in data order, each with a level picker. It takes the place of the
	search card, list and card, the way Craft log does; Done (or the head pill) goes back. Each pick saves at once.
	Folded regions are a session store (all open on the first visit).
-->
<script lang="ts">
	import type { Recipe, Workshop } from "$lib/models/recipe";
	import { m } from "$lib/paraglide/messages";
	import { settingsStore, setMyWorkshopLevel } from "$lib/stores/settings";
	import { myWorkshopsFoldedStore } from "$lib/stores/ui-state";
	import { regionsInOrder, workshopsInRegion } from "$lib/services/furniture-filter";
	import {
		type HouseReach,
		houseReach,
		orphanEntries,
		otherUsages,
		ownedHouseCount,
		ownedLevel,
		recipesInReach,
		sameRecipeHouses,
	} from "$lib/services/my-workshops";
	import { Button } from "$lib/components/ui";
	import WorkshopLevelPicker from "./WorkshopLevelPicker.svelte";
	import { workshopTypeFull, workshopTypeShort } from "./furniture-labels";

	let {
		workshops,
		recipes,
		onDone,
	}: {
		workshops: ReadonlyMap<string, Workshop>;
		/** Every furniture recipe (not the search result). */
		recipes: readonly Recipe[];
		onDone: () => void;
	} = $props();

	const owned = $derived($settingsStore.my_workshops ?? {});
	const folded = $derived($myWorkshopsFoldedStore);
	const regions = $derived(regionsInOrder(workshops));
	const setCount = $derived(ownedHouseCount(owned, workshops));
	const inReach = $derived(recipesInReach(recipes, owned, workshops).length);
	const orphans = $derived(orphanEntries(owned, workshops));
	// Static per catalog: which houses craft exactly the same list.
	const same = $derived(sameRecipeHouses(recipes, workshops));

	function toggleRegion(region: string) {
		myWorkshopsFoldedStore.update((f) => ({ ...f, [region]: !f[region] }));
	}

	function pick(w: Workshop, level: number | null) {
		setMyWorkshopLevel(w.id, level, otherUsages(workshops, w.id).map((o) => o.id));
	}

	function recipesText(count: number): string {
		return count === 1 ? m.furniture_head_recipes_one() : m.furniture_head_recipes({ count });
	}

	function regionMeta(houses: Workshop[]): string {
		const set = houses.filter((w) => ownedLevel(owned, w.id, workshops) !== null).length;
		if (set > 0) return m.my_workshops_region_set({ set, total: houses.length });
		return houses.length === 1 ? m.furniture_workshop_count_one() : m.furniture_workshop_count({ count: houses.length });
	}

	function summaryText(): string {
		const args = { recipes: inReach.toLocaleString(), total: recipes.length.toLocaleString() };
		return setCount === 1 ? m.my_workshops_summary_one(args) : m.my_workshops_summary({ count: setCount, ...args });
	}

	// "Calpheon City · Furniture · 12 of 95 recipes at level 2" (the "level 3 adds 15" part is drawn in teal after it).
	function subLine(w: Workshop, level: number | null, reach: HouseReach): string {
		const what =
			level === null
				? recipesText(reach.total)
				: reach.at === reach.total
					? m.my_workshops_reach_all({ total: reach.total })
					: m.my_workshops_reach({ at: reach.at, total: reach.total, level });
		return [w.town, workshopTypeShort(w), what].filter(Boolean).join(" · ");
	}

	// "{id}, level {level}." with the id drawn in mono: the message is split around a marker.
	function orphanParts(id: string, level: number): [string, string] {
		const marker = "\u0000";
		const [before = "", after = ""] = m.my_workshops_orphan_item({ id: marker, level }).split(marker);
		return [before, after];
	}

	const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
</script>

<section class="mw-card" aria-labelledby="mw-title">
	<div class="mw-head">
		<div class="mw-head-text">
			<h3 class="mw-title" id="mw-title" tabindex="-1">{m.my_workshops_title()}</h3>
			<p class="mw-intro">{m.my_workshops_intro()}</p>
		</div>
		<Button variant="primary" onclick={onDone}>{m.my_workshops_done()}</Button>
	</div>
	<p class="mw-summary" role="status">{setCount === 0 ? m.my_workshops_summary_none() : summaryText()}</p>

	{#if orphans.length > 0}
		<!-- A saved house the data no longer has (an import renamed or removed it): kept, never silently deleted. -->
		<div class="mw-orphans">
			<p>{orphans.length === 1 ? m.my_workshops_orphan_one() : m.my_workshops_orphan({ count: orphans.length })}</p>
			{#each orphans as o (o.id)}
				{@const parts = orphanParts(o.id, o.level)}
				<p class="mw-orphan">
					<span>{parts[0]}<code>{o.id}</code>{parts[1]}</span>
					<button type="button" class="text-action" onclick={() => setMyWorkshopLevel(o.id, null)}>{m.my_workshops_orphan_remove()}</button>
				</p>
			{/each}
		</div>
	{/if}

	{#each regions as region (region)}
		{@const houses = workshopsInRegion(workshops, region)}
		{@const open = !folded[region]}
		<div class="mw-region">
			<button
				type="button"
				class="mw-region-head"
				aria-expanded={open}
				aria-controls="mw-region-{slug(region)}"
				title={m.my_workshops_region_toggle({ region })}
				onclick={() => toggleRegion(region)}
			>
				<span class="eyebrow mw-region-name">{region}</span>
				<span class="mw-region-meta">{regionMeta(houses)}</span>
				<svg class="mw-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d={open ? "M1 2.5l3 3 3-3" : "M2.5 1l3 3-3 3"} />
				</svg>
			</button>
			{#if open}
				<div class="mw-rows" id="mw-region-{slug(region)}">
					{#each houses as w (w.id)}
						{@const level = ownedLevel(owned, w.id, workshops)}
						{@const reach = houseReach(recipes, w, owned, workshops)}
						{@const twins = same.get(w.id) ?? []}
						{@const usages = otherUsages(workshops, w.id)}
						<div class="mw-row {level !== null ? 'is-set' : ''}">
							<div class="mw-main">
								<div class="mw-house">{w.house}</div>
								<div class="mw-sub">{subLine(w, level, reach)}{#if reach.next}{" · "}<span class="mw-next">{m.my_workshops_next({ level: reach.next.level, count: reach.next.adds })}</span>{/if}</div>
							</div>
							<div class="mw-pick">
								<WorkshopLevelPicker label={w.house} maxLevel={w.maxLevel} value={level} onPick={(l) => pick(w, l)} />
							</div>
							{#if twins.length > 0 || usages.length > 0}
								<p class="mw-note">
									{#if twins.length > 0}{m.my_workshops_same({ list: twins.map((t) => t.house).join(", ") })}{/if}
									{#each usages as u (u.id)}{" "}{m.my_workshops_dual({ type: workshopTypeFull(u) })}{/each}
								</p>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{/each}
</section>

<style>
	.mw-card {
		padding: 17px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
		box-shadow: none;
	}
	.mw-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}
	.mw-head-text { min-width: 0; }
	.mw-title {
		font: var(--fw-title) var(--fs-screen)/var(--lh-screen) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-screen);
		color: var(--gold-ink);
		overflow-wrap: anywhere;
	}
	.mw-intro {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-muted);
		margin-top: 3px;
	}
	.mw-summary {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-muted);
		margin-top: 10px;
		padding-bottom: 12px;
		border-bottom: 1px solid var(--divider);
	}

	/* A house the data lost: the rust "short" ground, the id in mono. */
	.mw-orphans {
		margin-top: 12px;
		padding: 9px 12px;
		background: var(--rust-tint);
		border: 1px solid var(--rust-tint-border);
		border-radius: 10px;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--rust-deep);
	}
	.mw-orphan {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 12px;
		margin-top: 3px;
		overflow-wrap: anywhere;
	}
	.mw-orphan code { font-family: 'IBM Plex Mono', monospace; }
	.text-action {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--gold-ink);
		background: none;
		border: none;
		padding: 0;
		white-space: nowrap;
		cursor: pointer;
	}
	.text-action:hover { text-decoration: underline; }

	.mw-region { border-bottom: 1px solid var(--divider); }
	.mw-region:last-child { border-bottom: none; }
	.mw-region-head {
		display: flex;
		align-items: baseline;
		gap: 8px;
		width: 100%;
		padding: 12px 0 9px;
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
		color: inherit;
	}
	.mw-region-head:is(:hover, :focus-visible) { background: var(--gold-wash); }
	.mw-region-head[aria-expanded="true"] { color: var(--gold-ink); }
	.mw-region-name { flex: 1; min-width: 0; }
	.mw-region-meta {
		flex: none;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-faint);
		white-space: nowrap;
	}
	.mw-caret { flex: none; color: var(--ink-faint); align-self: center; }
	.mw-region-head:hover .mw-caret,
	.mw-region-head:hover .mw-region-meta { color: var(--ink); }

	.mw-rows {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-bottom: 12px;
	}
	/* Wide: name and sub-line left, the picker right, the notes across under both. */
	.mw-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		grid-template-areas: "main pick" "note note";
		align-items: center;
		column-gap: 12px;
		padding: 8px 11px;
		background: var(--row);
		border-radius: 10px;
	}
	.mw-row.is-set { background: var(--gold-selected); box-shadow: inset 3px 0 var(--gold-ink); }
	.mw-main { grid-area: main; min-width: 0; }
	.mw-pick { grid-area: pick; }
	.mw-house {
		font: var(--fw-title) var(--fs-body)/1.3 'IBM Plex Sans', sans-serif;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.mw-sub {
		font-size: var(--fs-meta);
		line-height: 1.35;
		color: var(--ink-muted);
		margin-top: 2px;
	}
	.is-set .mw-sub { color: var(--ink-muted); }
	.mw-next { color: var(--gold-ink); font-weight: var(--fw-title); }
	.mw-note {
		grid-area: note;
		margin-top: 6px;
		font-size: var(--fs-meta);
		line-height: 1.4;
		color: var(--ink-muted);
	}

	/* Narrow column (378 px window): the picker drops under the house name, the notes under the picker. */
	@container crafting (max-width: 460px) {
		.mw-head { flex-direction: column; gap: 8px; }
		.mw-row {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: "main" "pick" "note";
			align-items: start;
		}
		.mw-pick { margin-top: 7px; }
	}
	@container crafting (max-width: 330px) {
		.mw-card { padding: 13px; }
	}
</style>
