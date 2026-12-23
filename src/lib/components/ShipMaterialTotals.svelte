<script lang="ts">
	import ItemDetailButton from "./ItemDetailButton.svelte";
	import { shipMaterialName } from "$lib/services/ship-item-names";
	/**
	 * Rolls the selected upgrade path up into one material list, with each
	 * craftable entry expandable into its recipe, and a flat raw-ingredient
	 * shopping list at the bottom.
	 *
	 * The arithmetic lives in services/ship-materials.ts (tested); this file only
	 * renders it.
	 */
	import type {
		ShipUpgradePathDef,
		ShipProgress,
		ShipRecipeNoteKey,
	} from "$lib/models/bartering";
	import { shipMaterialRecipesStore, shipIngredientsStore, updateShipIngredient } from "$lib/stores";
	import {
		shipTotalsOpenStore,
		shipTotalsGrossStore,
		shipTotalsExpandedStore,
	} from "$lib/stores/ui-state";
	import {
		computeShipMaterialTotals,
		rollUpIngredients,
		massProcessBatches,
		type ShipMaterialTotal,
	} from "$lib/services/ship-materials";
	import { sourceBadge } from "$lib/constants/ship-sources";
	import { m } from "$lib/paraglide/messages";
	import { massProcessText } from "$lib/utils/count-labels";
	import { formatNumber } from "$lib/utils/format";
	import QuantityInput from "./ui/QuantityInput.svelte";

	interface Props {
		path: ShipUpgradePathDef | undefined;
		progress: ShipProgress;
	}

	let { path, progress }: Props = $props();

	let totals = $derived(
		computeShipMaterialTotals(
			path,
			progress,
			$shipMaterialRecipesStore,
			$shipTotalsGrossStore,
			$shipIngredientsStore
		)
	);

	/** Rows worth showing: in remaining mode, hide anything already covered. */
	let visibleTotals = $derived(
		$shipTotalsGrossStore ? totals : totals.filter((t) => t.remaining > 0)
	);

	let rawList = $derived(rollUpIngredients(visibleTotals));

	let stageNames = $derived.by(() => {
		const map: Record<string, string> = {};
		for (const stage of path?.stages ?? []) map[stage.id] = stage.pieceName;
		return map;
	});

	const METHOD_LABELS: Record<string, () => string> = {
		manufacture: () => m.bartering_ships_recipe_method_manufacture(),
		simpleAlchemy: () => m.bartering_ships_recipe_method_simple_alchemy(),
		enhance: () => m.bartering_ships_recipe_method_enhance(),
	};

	// The recipe data ships untranslated, so it carries a key and the prose lives here.
	const NOTE_LABELS: Record<ShipRecipeNoteKey, () => string> = {
		enhance_stage: () => m.bartering_ships_recipe_note_enhance_stage(),
		untracked_chain: () => m.bartering_ships_recipe_note_untracked_chain(),
	};

	/** A row opens only if there is something behind the arrow. */
	function hasDetail(total: ShipMaterialTotal): boolean {
		return Boolean(total.recipe);
	}

	function toggleRow(baseId: string): void {
		shipTotalsExpandedStore.update((s) => ({ ...s, [baseId]: !s[baseId] }));
	}

	function handleIngredientChange(ingredientId: string, value: string): void {
		const qty = parseInt(value || "0", 10);
		updateShipIngredient(ingredientId, isNaN(qty) ? 0 : qty);
	}
</script>

<!-- Nothing to total until the path data has loaded; the stage list below guards the same way. -->
{#if path}
<div class="paper-card overflow-hidden">
	<!-- Panel header -->
	<div class="totals-head w-full px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
		<button
			onclick={() => shipTotalsOpenStore.set(!$shipTotalsOpenStore)}
			aria-expanded={$shipTotalsOpenStore}
			class="flex flex-wrap items-center gap-2 flex-1 text-left hover:bg-white/[0.02] transition-colors cursor-pointer -mx-1 px-1 py-0.5 rounded"
			title={$shipTotalsOpenStore ? m.bartering_ships_totals_hide() : m.bartering_ships_totals_show()}
		>
			<span class="text-fs-body {$shipTotalsOpenStore ? 'rotate-90' : 'rotate-0'} transition-transform inline-block">&#9654;</span>
			<h3 class="text-fs-title font-headline font-bold text-foreground">
				{m.bartering_ships_totals_title()}
			</h3>
			<span class="text-fs-meta font-mono text-[var(--ink-faint)]">
				{visibleTotals.length}
			</span>
		</button>

		<!-- Remaining / full-path toggle -->
		<div class="flex flex-wrap gap-1 ml-auto">
			{#each [{ gross: false, label: m.bartering_ships_totals_toggle_remaining() }, { gross: true, label: m.bartering_ships_totals_toggle_gross() }] as opt}
				<button
					onclick={() => shipTotalsGrossStore.set(opt.gross)}
					aria-pressed={$shipTotalsGrossStore === opt.gross}
					class="ship-choice px-2 py-0.5 text-fs-body font-bold rounded transition-colors border
						{$shipTotalsGrossStore === opt.gross
							? 'text-primary border-primary/40 bg-primary/10'
							: 'text-muted-foreground hover:bg-white/[0.03]'}"
				>
					{opt.label}
				</button>
			{/each}
		</div>
	</div>

	{#if $shipTotalsOpenStore}
		<div class="border-t px-3 py-2">
			<p class="text-fs-meta text-[var(--ink-faint)] mb-2">
				{$shipTotalsGrossStore
					? m.bartering_ships_totals_subtitle_gross({ ship: path?.label ?? "" })
					: m.bartering_ships_totals_subtitle_remaining({ ship: path?.label ?? "" })}
			</p>

			{#if visibleTotals.length === 0}
				<p class="text-fs-meta text-muted-foreground py-2">{m.bartering_ships_totals_all_done()}</p>
			{:else}
				{#each visibleTotals as total (total.baseId)}
					{@const badge = sourceBadge(total.source)}
					{@const expandable = hasDetail(total)}
					{@const expanded = ($shipTotalsExpandedStore[total.baseId] ?? false) && expandable}
					{@const batches = massProcessBatches(total)}
					<div class="border-b last:border-b-0">
						<div class="flex items-center gap-2 py-1">
							<ItemDetailButton
								name={shipMaterialName(total.name, path?.variant ?? "", total.stageIds.length === 1 ? total.stageIds[0] : undefined)}
								image={total.image} size={36} note={badge.title()}
							/>
							<button
								type="button"
								disabled={!expandable}
								aria-expanded={expandable ? expanded : undefined}
								onclick={() => toggleRow(total.baseId)}
								class="flex-1 min-w-0 text-left flex flex-wrap items-center gap-x-2 gap-y-0.5 {expandable ? 'cursor-pointer hover:bg-white/[0.02]' : 'cursor-default'}"
							>
								<span class="text-fs-meta w-3 shrink-0 {expanded ? 'rotate-90' : 'rotate-0'} transition-transform inline-block text-[var(--ink-faint)]">
									{expandable ? "▶" : ""}
								</span>
								<span class="text-fs-body font-mono px-1 rounded shrink-0 {badge.chip}" title={badge.title()}>
									{badge.code}
								</span>

								<span class="text-fs-body text-foreground flex-1 min-w-[6rem]" title={total.name}>{total.name}</span>

								<span class="text-fs-meta text-[var(--ink-faint)] shrink-0 hidden sm:inline">
									{total.stageIds.length === 1
										? m.bartering_ships_totals_stage_count_one()
										: m.bartering_ships_totals_stage_count({ count: total.stageIds.length })}
								</span>

								<span class="flex items-center ml-auto shrink-0">
								<span class="text-fs-body font-mono font-bold text-foreground min-w-14 text-right shrink-0">
									{formatNumber(total.basis)}
								</span>
								<!-- In full-path mode the basis IS the requirement, so the "/ needed" half would just repeat it. -->
								<span class="text-fs-meta font-mono text-[var(--ink-faint)] min-w-16 text-right shrink-0">
									{$shipTotalsGrossStore ? "" : `/ ${formatNumber(total.needed)}`}
								</span>
								</span>
							</button>
						</div>

						<!-- Recipe -->
						{#if expanded && total.recipe}
							{@const recipe = total.recipe}
							<div class="pl-8 pr-1 pb-2 pt-0.5">
								<div class="flex items-center gap-2 mb-1">
									<span class="text-fs-meta text-muted-foreground font-bold">
										{(METHOD_LABELS[recipe.method] ?? METHOD_LABELS.manufacture)()}
									</span>
									{#if recipe.ingredients.length > 0 && total.crafts > 0}
										<span class="text-fs-body font-mono text-primary">
											{m.bartering_ships_recipe_crafts_needed({ count: formatNumber(total.crafts) })}
										</span>
									{/if}
								</div>

								{#if recipe.ingredients.length > 0}
									{#each total.ingredients as ing (ing.id)}
										{@const ingBadge = sourceBadge(ing.source)}
										{@const done = ing.short === 0}
										<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5">
											<span class="text-fs-body font-mono px-1 rounded shrink-0 {ingBadge.chip}" title={ingBadge.title()}>
												{ingBadge.code}
											</span>
											<ItemDetailButton name={ing.name} image={ing.image} size={28} note={ingBadge.title()} />
											<span class="text-fs-meta flex-1 min-w-[6rem] {done ? 'text-muted-foreground line-through' : 'text-muted-foreground'}">
												{ing.name}
											</span>
											<span class="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 ml-auto max-w-full">
											<QuantityInput
												value={ing.held}
												oncommit={(digits) => handleIngredientChange(ing.id, digits)}
												fit={[4, 14]}
												title={m.bartering_ships_ingredient_hint()}
												class="paper-input box-content text-fs-body font-mono px-1 py-0.5 text-center min-w-0 shrink"
											/>
											<span class="text-fs-meta text-muted-foreground">/</span>
											<span class="text-fs-meta font-mono text-muted-foreground min-w-14 text-right shrink-0">
												{formatNumber(ing.amount)}
											</span>
											</span>
										</div>
									{/each}

									{#if total.crafts > 0}
										<p class="text-fs-body text-primary font-mono mt-1">
											{m.bartering_ships_recipe_can_craft({ count: formatNumber(total.craftableNow) })}
										</p>
									{/if}
								{/if}

								{#if recipe.massProcess?.extra && batches}
									<div class="flex items-center gap-1.5 mt-1">
										<ItemDetailButton name={recipe.massProcess.extra.name} image={recipe.massProcess.extra.image} size={20} note={recipe.name} />
										<p class="text-fs-meta text-[var(--ink-faint)]">
											{massProcessText({
												batch: recipe.massProcess.batch,
												amount: recipe.massProcess.extra.amount,
												extra: recipe.massProcess.extra.name,
												batches,
											})}
										</p>
									</div>
								{/if}

								{#if recipe.alternative}
									<p class="text-fs-meta text-[var(--ink-faint)] mt-1 flex items-center gap-1">
										<ItemDetailButton name={recipe.alternative.exchangeWith} note={recipe.name} />
										{m.bartering_ships_recipe_alternative({
											source: recipe.alternative.exchangeWith,
											amount: formatNumber(recipe.alternative.gives),
										})}
									</p>
								{/if}

								{#if total.producedByStageId}
									<p class="text-fs-meta text-[var(--ink-faint)] mt-1">
										{m.bartering_ships_recipe_built_by_stage({
											stage: stageNames[total.producedByStageId] ?? total.producedByStageId,
										})}
									</p>
								{:else if recipe.noteKey && NOTE_LABELS[recipe.noteKey]}
									<p class="text-fs-meta text-[var(--ink-faint)] mt-1">
										{NOTE_LABELS[recipe.noteKey]()}
									</p>
								{/if}
							</div>
						{/if}
					</div>
				{/each}

				<!-- Flat raw ingredient roll-up -->
				{#if rawList.length > 0}
					<div class="mt-3 pt-2 border-t">
						<h4 class="text-fs-meta font-headline font-bold text-muted-foreground">
							{m.bartering_ships_raw_title()}
						</h4>
						<p class="text-fs-meta text-[var(--ink-faint)]">{m.bartering_ships_raw_subtitle()}</p>
						<p class="text-fs-meta text-[var(--ink-faint)] mb-1">{m.bartering_ships_raw_shared_note()}</p>
						{#each rawList as ing (ing.id)}
							{@const ingBadge = sourceBadge(ing.source)}
							{@const covered = ing.short === 0}
							<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5">
								<span class="text-fs-body font-mono px-1 rounded shrink-0 {ingBadge.chip}" title={ingBadge.title()}>
									{ingBadge.code}
								</span>
								<ItemDetailButton name={ing.name} image={ing.image} size={28} note={ingBadge.title()} />
								<span class="text-fs-body flex-1 min-w-[6rem] {covered ? 'text-foreground line-through' : 'text-foreground'}">
									{ing.name}
								</span>
								<span class="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 ml-auto max-w-full">
								<span class="text-fs-meta font-mono w-20 text-right shrink-0 {covered ? 'text-[var(--ink-faint)]' : 'text-primary'}">
									{covered
										? m.bartering_ships_raw_covered()
										: m.bartering_ships_raw_short({ count: formatNumber(ing.short) })}
								</span>
								<QuantityInput
									value={ing.held}
									oncommit={(digits) => handleIngredientChange(ing.id, digits)}
									fit={[4, 14]}
									title={m.bartering_ships_ingredient_hint()}
									class="paper-input box-content text-fs-body font-mono px-1 py-0.5 text-center min-w-0 shrink"
								/>
								<span class="text-fs-meta text-muted-foreground">/</span>
								<span class="text-fs-body font-mono font-bold text-foreground min-w-14 text-right shrink-0">
									{formatNumber(ing.amount)}
								</span>
								</span>
							</div>
						{/each}
					</div>
				{/if}
			{/if}
		</div>
	{/if}
</div>
{/if}

<style>
	.totals-head { background: var(--gold-wash); }
	.totals-head h3 { color: var(--gold-ink); }
	button[aria-expanded="true"], button:not(:disabled):hover { background: var(--gold-selected); }
	button[aria-expanded] { overflow-wrap: anywhere; }
</style>
