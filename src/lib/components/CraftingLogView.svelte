<script lang="ts">
	/**
	 * The crafting log, shown on the Crafting screen behind the "Craft log" button
	 * in the page head. Grinding and hunting sessions have their own place in the
	 * dashboard, so this view lists crafting sessions only. The search text and the
	 * category filter live in ui-state, so they survive navigation.
	 */
	import { onMount, onDestroy, tick } from "svelte";
	import {
		craftingLogStore,
		openCraftingLog,
		deleteCraftingSession,
		clearCraftingLog,
		getCraftingStats,
		pendingCraftSharingStore,
	} from "$lib/stores/crafting-log";
	import { logCraftingSearchStore, logCraftingCategoryStore } from "$lib/stores/ui-state";
	import { formatDate, formatYieldRate } from "$lib/utils/format";
	import { Button, ConfirmPanel } from "$lib/components/ui";
	import { createArmConfirm } from "$lib/utils/arm-confirm";
	import { m } from "$lib/paraglide/messages";
	import { showingSessionsText } from "$lib/utils/count-labels";
	import { allRecipesStore } from "$lib/stores/planner";
	import { filterCraftLog } from "$lib/services/log-filters";
	import { sameNameDifferences } from "$lib/services/recipe-index";
	import { craftEntrySource, selectCraftResult } from "$lib/services/craft-session-result";
	import { openPicture } from "$lib/stores/picture-request";
	import { showToast } from "$lib/stores/toast";
	import type { PictureSource } from "$lib/models/session-sharing";

	onMount(() => {
		openCraftingLog();
	});

	const filteredSessions = $derived(
		filterCraftLog($craftingLogStore, $logCraftingCategoryStore, $logCraftingSearchStore),
	);
	const pendingTimers = $derived.by(() => {
		const { timers, entries } = $pendingCraftSharingStore;
		const ids = new Set(timers);
		for (const { timerId } of entries.values()) if (timerId) ids.add(timerId);
		return ids;
	});

	function shareResult(source: Extract<PictureSource, { kind: "craft" | "timedRecipe" }>) {
		if (selectCraftResult($craftingLogStore, source, $pendingCraftSharingStore)) openPicture(source);
		else showToast(m.craft_share_result_unavailable(), "info");
	}

	// Two recipes with one name (Makgeolli) get "uses Dough" under the name; no other row changes.
	const sameName = $derived(sameNameDifferences($allRecipesStore.filter((r) => r.category !== "furniture").map((r) => r.recipe)));

	// Recomputed whenever the log changes.
	const stats = $derived.by(() => {
		void $craftingLogStore;
		return getCraftingStats();
	});

	// Row delete: first press arms ("Delete?"), a second press within 3 s deletes.
	let armedId = $state<string | null>(null);
	const arm = createArmConfirm((id) => (armedId = id));
	onDestroy(() => arm.disarm());

	function handleDelete(id: string) {
		if (arm.press(id)) deleteCraftingSession(id);
	}

	// Clear all: an in-app panel that names what is lost; Cancel changes nothing.
	let clearOpen = $state(false);
	let searchEl = $state<HTMLInputElement | null>(null);
	async function confirmClearAll() {
		clearOpen = false;
		clearCraftingLog();
		// The Clear All button is disabled now (empty log): put focus on the search field, not the page.
		await tick();
		searchEl?.focus();
	}

	// The badge shows the translated name, never the raw id.
	function getCategoryLabel(category: string): string {
		switch (category.toLowerCase()) {
			case "cooking":
				return m.log_filter_cooking();
			case "alchemy":
				return m.log_filter_alchemy();
			case "draught":
			case "draughts":
				return m.log_filter_draughts();
			case "furniture":
				return m.log_filter_furniture();
			case "processing":
				return m.log_filter_processing();
			default:
				return category;
		}
	}
</script>

<div class="craft-history space-y-3">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<h3 tabindex="-1" class="text-fs-title font-bold text-foreground">{m.log_subtab_crafting()}</h3>
		<Button variant="danger" size="sm" onclick={() => (clearOpen = true)} disabled={$craftingLogStore.length === 0}>
			{m.log_clear_all_btn()}
		</Button>
	</div>

	{#if clearOpen}
		<ConfirmPanel
			message={m.log_clear_crafting_confirm()}
			confirmLabel={m.log_clear_all_btn()}
			cancelLabel={m.log_clear_cancel()}
			onConfirm={confirmClearAll}
			onCancel={() => (clearOpen = false)}
		/>
	{/if}

	<div class="history-totals grid grid-cols-2 gap-2">
		<div class="paper-stats p-2 text-center">
			<p class="text-fs-figure font-bold font-mono text-foreground">{stats.totalSessions}</p>
			<p class="text-fs-meta text-muted-foreground">{m.log_stat_sessions()}</p>
		</div>
		<div class="paper-stats p-2 text-center">
			<p class="text-fs-figure font-bold font-mono text-foreground">{stats.totalCrafted}</p>
			<p class="text-fs-meta text-muted-foreground">{m.log_stat_crafted()}</p>
		</div>
		<div class="paper-stats p-2 text-center">
			<p class="text-fs-figure font-bold font-mono text-foreground">{stats.totalYielded}</p>
			<p class="text-fs-meta text-muted-foreground">{m.log_stat_yielded()}</p>
		</div>
		<div class="paper-stats p-2 text-center">
			<p class="text-fs-figure font-bold font-mono text-foreground">{stats.avgYieldRate.toFixed(1)}x</p>
			<p class="text-fs-meta text-muted-foreground">{m.log_stat_avg_yield()}</p>
		</div>
	</div>

	<div class="flex flex-wrap gap-2">
		<input
			type="text"
			bind:this={searchEl}
			bind:value={$logCraftingSearchStore}
			data-app-search
			placeholder={m.log_search_recipe_placeholder()}
			aria-label={m.log_search_recipe_placeholder()}
			class="flex-1 min-w-[10rem] paper-input text-foreground rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
		/>
		<select
			bind:value={$logCraftingCategoryStore}
			aria-label={m.log_filter_all_categories()}
			class="bg-input text-foreground border border-border rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
		>
			<option value="all">{m.log_filter_all_categories()}</option>
			<option value="cooking">{m.log_filter_cooking()}</option>
			<option value="alchemy">{m.log_filter_alchemy()}</option>
			<option value="draughts">{m.log_filter_draughts()}</option>
			<option value="furniture">{m.log_filter_furniture()}</option>
			<option value="processing">{m.log_filter_processing()}</option>
		</select>
	</div>

	<div class="max-h-[420px] overflow-auto">
		{#if filteredSessions.length === 0}
			<div class="text-center py-6 text-muted-foreground text-fs-meta">
				{#if $craftingLogStore.length === 0}
					<img src="/icons/crafting.png" alt="" class="h-11 w-auto mx-auto mb-1" />
					<p>{m.log_empty_no_crafting()}</p>
					<p class="mt-1">{m.log_empty_no_crafting_subtitle()}</p>
				{:else}
					<p>{m.log_empty_no_match_filters()}</p>
				{/if}
			</div>
		{:else}
			{#each filteredSessions as session (session.id)}
				{@const armed = armedId === session.id}
				{@const category = session.category.toLowerCase()}
				{@const source = craftEntrySource(session)}
				{@const timerId = session.timing?.timerId}
				{@const timedResult = session.timing?.final && session.timing.final.originalRows > 1}
				{@const saving = $pendingCraftSharingStore.entries.has(session.id) || (timerId !== undefined && pendingTimers.has(timerId))}
				<div class="gold-row history-row transition-colors">
					<div class="flex items-start justify-between gap-2">
						<div class="flex-1 min-w-0">
							<div class="log-recipe flex items-center gap-2 mb-1 min-w-0">
								<span class="flex-none px-1.5 py-0.5 text-fs-meta font-bold rounded bg-secondary text-secondary-foreground">
									{getCategoryLabel(session.category)}
								</span>
								<span class="min-w-0 flex flex-col">
									<span class="font-semibold text-fs-body">{session.recipeName}</span>
									{#if sameName.get(session.recipeId)}
										<span class="text-fs-meta text-muted-foreground">{m.crafting_match_uses({ name: sameName.get(session.recipeId) ?? "" })}</span>
									{/if}
								</span>
							</div>
							<div class="flex flex-wrap gap-x-4 gap-y-1 text-fs-meta text-muted-foreground">
								<!-- Furniture has no mastery and no proc rate: those two would always read blank and 1.00x.
								     Processing has no mastery either (logged as 0), but its yield is real, so the rate stays. -->
								{#if category !== "furniture" && category !== "processing"}
									<span>{m.log_field_mastery()} <span class="text-foreground">{session.mastery}</span></span>
								{/if}
								<span>{m.log_field_crafted()} <span class="text-foreground">{session.crafted}</span></span>
								<span>{m.log_field_yielded()} <span class="text-foreground font-mono">{session.yielded}</span></span>
								{#if category !== "furniture"}
									<span>{m.log_field_rate()} <span class="text-foreground font-mono">{formatYieldRate(session.crafted, session.yielded)}</span></span>
								{/if}
							</div>
							<p class="text-fs-meta text-muted-foreground mt-1">{formatDate(session.timestamp)}</p>
						</div>
						<button
							type="button"
							onclick={() => handleDelete(session.id)}
							onblur={() => arm.disarm()}
							class="flex-none h-6 flex items-center justify-center text-destructive hover:bg-destructive hover:text-destructive-foreground rounded transition-colors whitespace-nowrap text-fs-meta font-bold {armed ? 'px-1.5 bg-destructive text-destructive-foreground' : 'w-6'}"
							title={m.log_delete_title()}
							aria-label={armed ? m.confirm_row_delete_armed() : m.log_delete_title()}
						>
							{#if armed}
								{m.confirm_row_delete_armed()}
							{:else}
								<svg width="10" height="10" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" /></svg>
							{/if}
						</button>
					</div>
					{#if session.additionalOutputs?.length}
						<ul class="flex flex-wrap gap-x-4 gap-y-1 text-fs-meta">
							{#each session.additionalOutputs as output (output.itemId)}
								<li>{output.count.toLocaleString()} × {output.name}</li>
							{/each}
						</ul>
					{/if}
					{#if source && !saving}
						<div class="flex flex-wrap gap-2 mt-1">
							<Button variant="secondary" size="sm" onclick={() => shareResult(source)}
								aria-label={m.craft_share_result_named({ name: session.recipeName, date: formatDate(session.timestamp) })}>
								{timedResult ? m.craft_share_this_entry() : m.craft_share_result()}
							</Button>
							{#if timerId && timedResult}
								<Button variant="secondary" size="sm" onclick={() => shareResult({
									kind: "timedRecipe", category: source.category, recipeId: source.recipeId, timerId,
								})}
									aria-label={m.craft_share_timed_named({ name: session.recipeName, date: formatDate(session.timestamp) })}>
									{m.craft_share_timed_result()}
								</Button>
							{/if}
						</div>
					{/if}
				</div>
			{/each}
		{/if}
	</div>

	<div class="text-fs-meta text-muted-foreground text-center">
		{showingSessionsText(filteredSessions.length, $craftingLogStore.length)}
	</div>
</div>

<style>
	.craft-history {
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.craft-history h3, .history-totals .font-mono { color: var(--gold-ink); }
	.history-totals .paper-stats {
		background: linear-gradient(120deg, var(--gold-wash), transparent), var(--card-bg);
		border: 1px solid var(--gold-line);
		border-radius: 8px;
	}
	.craft-history select { max-width: 100%; }
	.history-row .log-recipe > span:first-child {
		color: var(--gold-ink);
		background: var(--gold-selected);
	}
	@container crafting (min-width: 560px) {
		.history-totals { grid-template-columns: repeat(4, minmax(0, 1fr)); }
	}
	@container crafting (max-width: 460px) {
		.log-recipe { flex-wrap: wrap; gap: 4px; }
		.log-recipe > span:last-child { flex-basis: 100%; }
	}
</style>
