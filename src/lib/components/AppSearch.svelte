<!--
	Search across the app (docs/COMPARE_AND_SEARCH_DESIGN.md): the title bar's magnifier or Ctrl+K.
	A modal with one field; the rules are in services/app-search.ts. The focus stays in the field, the
	arrow keys move the highlight. Mounted only while it is open.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { REGION_LABELS, type IslandRegion } from "$lib/models/bartering";
	import { SECTION_ROWS_ALL, noteName, searchApp, searchEntries, type SearchKind, type SearchTarget } from "$lib/services/app-search";
	import { goalListKey } from "$lib/services/goal-search";
	import { openNoteEditor } from "$lib/services/note-window";
	import { activeTabStore, barterMapLayoutStore, catalogsStore, grindingDataStore, huntingDataStore, islandsDataStore } from "$lib/stores";
	import { fishingDataStore, loadFishingData } from "$lib/stores/fishing";
	import { closeItemPanel, ensureItemIndex, itemIndexStore, navigateToSpotStore, openItemPanel, openRecipe } from "$lib/stores/item-info";
	import { notesStore } from "$lib/stores/notes";
	import { routesIslandRequest } from "$lib/stores/routes-map-command";
	import { appSearchOpenStore, appSearchTextStore, barterSubTabStore } from "$lib/stores/ui-state";
	import { zonesText } from "./fishing/fishing-labels";
	import FishIcon from "./fishing/FishIcon.svelte";
	import ItemIcon from "./ItemIcon.svelte";
	import { processingMethodLabel } from "$lib/utils/processing-labels";
	import { formatNumber } from "$lib/utils/format";
	import { m } from "$lib/paraglide/messages";

	let dialog: HTMLDialogElement;
	let inputEl: HTMLInputElement;
	let listEl = $state<HTMLElement | null>(null);
	let index = $state(0);
	let expanded = $state<SearchKind | null>(null);
	/** What had the focus before: an opened item panel gives it back there. */
	let opener: HTMLElement | null = null;

	const entries = $derived(
		searchEntries({
			catalogs: $catalogsStore.values(),
			items: $itemIndexStore?.usage.values() ?? [],
			fish: $fishingDataStore?.fish.fish ?? [],
			grinding: $grindingDataStore?.spots ?? [],
			hunting: $huntingDataStore?.spots ?? [],
			islands: [...($islandsDataStore?.nodes ?? []), ...$barterMapLayoutStore.customNodes],
		}),
	);
	const sections = $derived(searchApp(entries, $notesStore, $appSearchTextStore, expanded));

	type Row = { key: number; target: SearchTarget } | { key: number; more: SearchKind; total: number };
	/** The sections with their rows numbered through, for the arrow keys. */
	const groups = $derived.by(() => {
		let key = 0;
		return sections.map((s) => {
			const rows: Row[] = s.hits.map((target) => ({ key: key++, target }));
			if (s.total > s.hits.length && expanded !== s.kind) rows.push({ key: key++, more: s.kind, total: s.total });
			return { kind: s.kind, total: s.total, rows };
		});
	});
	const rows = $derived(groups.flatMap((g) => g.rows));
	const active = $derived(Math.min(index, Math.max(rows.length - 1, 0)));

	const TITLES: Record<SearchKind, () => string> = {
		recipe: m.app_search_recipes,
		item: m.app_search_items,
		fish: m.app_search_fish,
		spot: m.app_search_spots,
		island: m.app_search_islands,
		note: m.app_search_notes,
	};
	const CATEGORIES: Record<string, () => string> = {
		cooking: m.log_filter_cooking,
		alchemy: m.log_filter_alchemy,
		draughts: m.log_filter_draughts,
		furniture: m.log_filter_furniture,
		processing: m.log_filter_processing,
	};

	onMount(() => {
		opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		void ensureItemIndex();
		void loadFishingData();
		dialog.showModal();
		inputEl.focus();
		inputEl.select();
		return () => dialog.close();
	});

	$effect(() => {
		const at = active;
		if (!listEl || rows.length === 0) return;
		listEl.querySelector(`[data-idx="${at}"]`)?.scrollIntoView({ block: "nearest" });
	});

	function close() {
		appSearchOpenStore.set(false);
	}

	function nameOf(t: SearchTarget): string {
		if (t.kind === "recipe") return t.recipe.name;
		if (t.kind === "fish") return t.fish.en;
		if (t.kind === "note") return noteName(t.note) || m.app_search_note_untitled();
		return t.name;
	}

	function detailOf(t: SearchTarget): string {
		switch (t.kind) {
			case "recipe": {
				const category = CATEGORIES[t.category]?.() ?? "";
				return t.recipe.method ? `${category} · ${processingMethodLabel(t.recipe.method)}` : category;
			}
			case "item":
				return t.group ? m.item_panel_group_kind() : "";
			case "fish":
				return zonesText($fishingDataStore?.byFish.get(t.fish.id)?.hits.length ?? 0);
			case "spot":
				return t.activity === "grinding" ? m.item_panel_spot_grinding() : m.item_panel_spot_hunting();
			case "island":
				return REGION_LABELS[t.region as IslandRegion] ?? "";
			case "note":
				return "";
		}
	}

	function pick(row: Row) {
		if ("more" in row) {
			// The highlight stays on this place: the first row that was hidden.
			expanded = row.more;
			index = row.key;
			return;
		}
		const t = row.target;
		// Closed first: the modal gives the focus back before the new screen takes it.
		dialog.close();
		close();
		if (t.kind !== "item") closeItemPanel(false);
		switch (t.kind) {
			case "recipe":
				return openRecipe(t.recipe, t.category);
			case "item":
				return openItemPanel(t.name, opener);
			case "fish":
				return navigateToSpotStore.set({ kind: "fishing", fishId: t.fish.id, zone: null });
			case "spot":
				return navigateToSpotStore.set({ kind: t.activity, spotId: t.id });
			case "island":
				activeTabStore.set("bartering");
				barterSubTabStore.set("routes");
				return routesIslandRequest.set(t.id);
			case "note":
				return void openNoteEditor(t.note.id);
		}
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === "Enter" && e.repeat) return e.preventDefault();
		if (e.key === "Escape" && !e.isComposing) {
			// Not also the item panel or the trade box behind the search.
			e.preventDefault();
			e.stopPropagation();
			return close();
		}
		// Home and End belong to the text, as long as there is text to move in.
		if (e.key === "Home" || e.key === "End") return;
		const hit = goalListKey({ open: true, index: active }, e.key, rows.length, e);
		if (!hit) return;
		e.preventDefault();
		index = hit.state.index;
		const row = hit.pick === undefined ? undefined : rows[hit.pick];
		if (row) pick(row);
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -- a click beside the box closes it; Escape does the same -->
<dialog
	bind:this={dialog}
	class="modern-gold"
	aria-label={m.app_search_label()}
	oncancel={(e) => { e.preventDefault(); close(); }}
	onclick={(e) => { if (e.target === dialog) close(); }}
>
	<div class="box">
		<div class="field">
			<svg class="glass" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.8" /><path d="M10.4 10.4 14.5 14.5" /></svg>
			<input
				bind:this={inputEl}
				bind:value={$appSearchTextStore}
				type="text"
				autocomplete="off"
				spellcheck="false"
				placeholder={m.app_search_placeholder()}
				aria-label={m.app_search_label()}
				role="combobox"
				aria-expanded={rows.length > 0}
				aria-autocomplete="list"
				aria-controls="app-search-list"
				aria-activedescendant={rows.length > 0 ? `app-search-${active}` : undefined}
				oninput={() => { index = 0; expanded = null; }}
				onkeydown={onKeyDown}
			/>
			<button type="button" class="close" onclick={close} aria-label={m.app_search_close()}>
				<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
			</button>
		</div>
		<div class="list" id="app-search-list" role="listbox" aria-label={m.app_search_label()} bind:this={listEl}>
			{#each groups as group (group.kind)}
				<div role="group" aria-labelledby="app-search-{group.kind}">
					<p class="title" id="app-search-{group.kind}">{TITLES[group.kind]()} <span>{formatNumber(group.total)}</span></p>
					{#each group.rows as row (row.key)}
						<!-- mousedown is prevented so that the field keeps the focus. -->
						<button
							type="button"
							role="option"
							tabindex="-1"
							id="app-search-{row.key}"
							data-idx={row.key}
							aria-selected={row.key === active}
							class="row"
							class:active={row.key === active}
							onmousedown={(e) => e.preventDefault()}
							onmousemove={() => (index = row.key)}
							onclick={() => pick(row)}
						>
							{#if "more" in row}
								<span class="more">{row.total > SECTION_ROWS_ALL
									? m.app_search_more_cut({ shown: SECTION_ROWS_ALL, count: formatNumber(row.total) })
									: m.app_search_more({ count: formatNumber(row.total) })}</span>
							{:else}
								{@const t = row.target}
								<span class="icon" aria-hidden="true">
									{#if t.kind === "fish"}
										<FishIcon icon={t.fish.icon} size={28} />
									{:else if t.kind === "recipe"}
										<ItemIcon name={t.recipe.name} fallback={t.recipe.image} />
									{:else if t.kind === "item"}
										<ItemIcon name={t.name} />
									{:else if t.kind === "island"}
										<img src="/icons/bartering.png" alt="" />
									{:else if t.kind === "spot"}
										<img src="/icons/grinding.png" alt="" />
									{:else}
										<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3 1.5h10v13H3zM5.5 5h5M5.5 8h5" /></svg>
									{/if}
								</span>
								<span class="name">
									{nameOf(t)}
									{#if t.kind === "fish" && t.fish.es && t.fish.es !== t.fish.en}<span class="also">{t.fish.es}</span>{/if}
								</span>
								<span class="detail">{detailOf(t)}</span>
							{/if}
						</button>
					{/each}
				</div>
			{:else}
				<p class="none" role="status">
					{$appSearchTextStore.trim().length < 2 ? m.app_search_hint() : m.app_search_none({ text: $appSearchTextStore.trim() })}
				</p>
			{/each}
		</div>
	</div>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		margin: min(9vh, 64px) auto auto;
		width: min(520px, calc(100vw - 20px));
		max-width: none;
		padding: 0;
		border: 1px solid var(--gold-trim);
		border-radius: 12px;
		background: var(--card-bg);
		color: var(--ink);
		box-shadow: var(--shadow-overlay);
		overflow: hidden;
	}
	dialog::backdrop { background: rgb(9 17 20 / 45%); }
	.box {
		display: flex;
		flex-direction: column;
		max-height: calc(100dvh - min(9vh, 64px) - 20px);
	}
	.field {
		display: flex;
		flex: none;
		align-items: center;
		gap: 8px;
		padding: 8px 8px 8px 12px;
		border-bottom: 1px solid var(--gold-line);
	}
	.glass { flex: none; color: var(--gold-ink); }
	input {
		flex: 1;
		min-width: 0;
		padding: 4px 0;
		border: 0;
		background: none;
		color: var(--ink);
		font-size: var(--fs-title);
		line-height: var(--lh-title);
		text-overflow: ellipsis;
	}
	/* The only control that ever has the focus here, and the caret shows it. */
	input:focus { outline: none; }
	.close {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: 6px;
		color: var(--ink-muted);
		cursor: pointer;
	}
	.close:hover { background: var(--gold-wash); color: var(--ink); }
	.list { min-height: 0; padding: 4px 0 8px; overflow-y: auto; }
	.title {
		padding: 8px 12px 2px;
		color: var(--gold-ink);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-strong);
	}
	.title span { margin-left: 4px; color: var(--ink-muted); font-weight: var(--fw-meta); }
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: 34px;
		padding: 3px 12px;
		text-align: left;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		cursor: pointer;
	}
	.row.active { background: var(--gold-selected); box-shadow: inset 3px 0 var(--gold-ink); }
	.icon {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		color: var(--ink-muted);
	}
	.icon img { width: 24px; height: 24px; object-fit: contain; }
	.name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
	.also { margin-left: 6px; }
	.also, .detail {
		color: var(--ink-muted);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
	}
	.detail { flex: none; max-width: 42%; text-align: right; overflow-wrap: anywhere; }
	.more { padding-left: 36px; color: var(--gold-ink); font-weight: var(--fw-title); }
	.none { padding: 10px 12px; color: var(--ink-muted); font-size: var(--fs-body); overflow-wrap: anywhere; }
</style>
