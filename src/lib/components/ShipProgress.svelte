<script lang="ts">
	import {
		shipUpgradesStore,
		shipStatsStore,
		shipProgressStore,
		updateShipMaterial,
		toggleShipStage,
		barterInventoryStore,
	} from "$lib/stores";
	import {
		shipSelectedVariantStore,
		shipStageCollapsedStore,
		shipStatsTierStore,
	} from "$lib/stores/ui-state";
	import type { CarrackVariant, ShipStatsTierKey, ShipUpgradePathDef } from "$lib/models/bartering";
	import { sourceBadge } from "$lib/constants/ship-sources";
	import { m } from "$lib/paraglide/messages";
	import { formatNumber } from "$lib/utils/format";
	import ChipGroup from "./ui/ChipGroup.svelte";
	import QuantityInput from "./ui/QuantityInput.svelte";
	import ShipMaterialTotals from "./ShipMaterialTotals.svelte";

	// Selection and per-stage collapse live in ui-state so they survive tab switches.
	let selectedVariant = $derived($shipSelectedVariantStore);
	let collapsed = $derived($shipStageCollapsedStore);
	let statsTier = $derived($shipStatsTierStore);

	// Derived: current path definition
	let currentPath = $derived<ShipUpgradePathDef | undefined>(
		$shipUpgradesStore?.paths.find((p) => p.variant === selectedVariant)
	);

	// Derived: current progress
	let currentProgress = $derived(
		$shipProgressStore.find((p) => p.variant === selectedVariant)
			?? { variant: selectedVariant, materials: {}, completedStages: {} }
	);

	// Calculate stage progress percentage
	function stageProgress(stage: { materials: { id: string; needed: number }[] }): number {
		if (!stage.materials.length) return 0;
		let totalNeeded = 0;
		let totalHave = 0;
		for (const mat of stage.materials) {
			totalNeeded += mat.needed;
			const have = Math.min(currentProgress.materials[mat.id] ?? 0, mat.needed);
			totalHave += have;
		}
		return totalNeeded > 0 ? Math.round((totalHave / totalNeeded) * 100) : 0;
	}

	let overallProgress = $derived.by(() => {
		if (!currentPath) return 0;
		let totalNeeded = 0;
		let totalHave = 0;
		for (const stage of currentPath.stages) {
			if (currentProgress.completedStages[stage.id]) {
				for (const mat of stage.materials) {
					totalNeeded += mat.needed;
					totalHave += mat.needed;
				}
			} else {
				for (const mat of stage.materials) {
					totalNeeded += mat.needed;
					totalHave += Math.min(currentProgress.materials[mat.id] ?? 0, mat.needed);
				}
			}
		}
		return totalNeeded > 0 ? Math.round((totalHave / totalNeeded) * 100) : 0;
	});

	function handleMaterialChange(materialId: string, value: string) {
		const qty = parseInt(value || "0", 10);
		updateShipMaterial(selectedVariant, materialId, isNaN(qty) ? 0 : qty);
	}

	function toggleCollapse(stageId: string, currentlyCollapsed: boolean) {
		shipStageCollapsedStore.update((c) => ({ ...c, [stageId]: !currentlyCollapsed }));
	}

	/** A stage counts as "tracked" once any of its materials has progress. */
	function isTracked(stage: { materials: { id: string }[] }): boolean {
		return stage.materials.some((m) => (currentProgress.materials[m.id] ?? 0) > 0);
	}

	const VARIANT_OPTIONS: { value: CarrackVariant; label: string; ship: string }[] = [
		{ value: "advance", label: "Advance", ship: "Caravel" },
		{ value: "balance", label: "Balance", ship: "Caravel" },
		{ value: "volante", label: "Volante", ship: "Galleass" },
		{ value: "valor", label: "Valor", ship: "Galleass" },
		{ value: "panokseon", label: "Panokseon", ship: "Panokseon" },
	];

	// The upgrade data carries no prose: the description is looked up by path variant.
	const PATH_DESCRIPTIONS: Record<CarrackVariant, () => string> = {
		advance: () => m.bartering_ships_path_desc_advance(),
		balance: () => m.bartering_ships_path_desc_balance(),
		volante: () => m.bartering_ships_path_desc_volante(),
		valor: () => m.bartering_ships_path_desc_valor(),
		panokseon: () => m.bartering_ships_path_desc_panokseon(),
	};

	const BASE_SHIP_LABELS: Record<string, string> = {
		caravel: "Caravel",
		galleass: "Galleass",
		panokseon: "Panokseon",
	};

	// label is a thunk so it re-translates when locale changes
	const STAT_LABELS: { key: string; label: () => string; format?: (v: number) => string }[] = [
		{ key: "weight", label: () => m.bartering_ships_stat_weight(), format: (v) => formatNumber(v) },
		{ key: "speed", label: () => m.bartering_ships_stat_speed() },
		{ key: "accel", label: () => m.bartering_ships_stat_accel() },
		{ key: "turn", label: () => m.bartering_ships_stat_turn() },
		{ key: "brake", label: () => m.bartering_ships_stat_brake() },
		{ key: "hp", label: () => m.bartering_ships_stat_hp(), format: (v) => (v / 1000).toFixed(0) + "K" },
		{ key: "inventory", label: () => m.bartering_ships_stat_inventory() },
		{ key: "reloadSeconds", label: () => m.bartering_ships_stat_reload(), format: (v) => v + "s" },
	];
</script>

<div class="space-y-3 ship-root">
	<!-- Variant Selector -->
	<div class="paper-card p-3">
		<div class="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
			<span class="text-fs-meta text-muted-foreground">{m.bartering_ships_carrack_path()}</span>
			<div class="flex flex-wrap gap-1 flex-1 min-w-[14rem]">
				{#each VARIANT_OPTIONS as opt}
					<button
						onclick={() => shipSelectedVariantStore.set(opt.value)}
						aria-pressed={selectedVariant === opt.value}
						class="ship-choice px-2 py-1 text-fs-body font-bold rounded transition-colors border
							{selectedVariant === opt.value
								? 'text-primary border-primary/40 bg-primary/10'
								: 'text-muted-foreground hover:bg-white/[0.03]'}"
					>
						{opt.label}
					</button>
				{/each}
			</div>
		</div>

		{#if currentPath}
			<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-fs-body">
				<span class="text-muted-foreground">
					{BASE_SHIP_LABELS[currentPath.baseShip] ?? currentPath.baseShip} &rarr; {currentPath.label}
				</span>
				<span class="text-[var(--ink-faint)]">{PATH_DESCRIPTIONS[currentPath.variant]()}</span>
			</div>

			<!-- Overall Progress Bar -->
			<div class="mt-2">
				<div class="flex items-center justify-between text-fs-body mb-1">
					<span class="text-muted-foreground">{m.bartering_ships_overall_progress()}</span>
					<span class="font-mono font-bold text-foreground">{overallProgress}%</span>
				</div>
				<div class="w-full h-2 bg-surface-lowest rounded-full overflow-hidden">
					<div
						class="h-full rounded-full transition-all duration-300 bg-primary"
						style="width: {overallProgress}%"
					></div>
				</div>
				<div class="flex justify-between text-fs-meta text-[var(--ink-faint)] mt-1">
					<span>{m.bartering_ships_crow_coins({ amount: formatNumber($barterInventoryStore.crowCoins) })}</span>
				</div>
			</div>
		{/if}
	</div>

	<!-- Rolled-up material totals + recipes -->
	<ShipMaterialTotals path={currentPath} progress={currentProgress} />

	<!-- Stages -->
	{#if currentPath}
		{#each currentPath.stages as stage (stage.id)}
			{@const progress = stageProgress(stage)}
			{@const isCompleted = currentProgress.completedStages[stage.id] ?? false}
			<!-- Default: collapsed. Only stages with entered material progress open themselves. -->
			{@const isCollapsed = collapsed[stage.id] ?? (isCompleted || !isTracked(stage))}
			<div class="paper-card overflow-hidden {isCompleted ? 'opacity-60' : ''}">
				<!-- Stage Header -->
				<button
					onclick={() => toggleCollapse(stage.id, isCollapsed)}
					aria-expanded={!isCollapsed && !isCompleted}
					class="ship-stage-head w-full px-3 py-2 flex items-center gap-2 hover:bg-white/[0.02] transition-colors cursor-pointer"
				>
					<span class="text-fs-body {isCollapsed ? 'rotate-0' : 'rotate-90'} transition-transform inline-block">&#9654;</span>

					<!-- Completed checkbox -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<span
						role="checkbox"
						aria-checked={isCompleted}
						tabindex="0"
						onclick={(e: MouseEvent) => { e.stopPropagation(); toggleShipStage(selectedVariant, stage.id); }}
						onkeydown={(e: KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') { e.stopPropagation(); toggleShipStage(selectedVariant, stage.id); } }}
						class="w-4 h-4 rounded border flex items-center justify-center text-fs-body shrink-0 cursor-pointer
							{isCompleted
								? 'bg-primary/20 border-primary/40 text-primary'
								: 'hover:border-primary/40'}"
						title={isCompleted ? m.bartering_ships_mark_incomplete() : m.bartering_ships_mark_complete()}
					>
						{#if isCompleted}&#10003;{/if}
					</span>

					{#if stage.image}
						<img src={"/" + stage.image} alt="" class="w-10 h-10 rounded-lg object-contain shrink-0 icon-frame" />
					{/if}
					<span class="text-fs-body font-headline font-bold text-foreground ship-stage-name flex-1 min-w-0 break-words text-left">{stage.pieceName}</span>

					<!-- Progress -->
					<div class="ship-stage-progress flex items-center gap-2 shrink-0">
						<div class="ship-minibar w-10 h-1.5 bg-surface-lowest rounded-full overflow-hidden">
							<div
								class="h-full rounded-full bg-primary"
								style="width: {isCompleted ? 100 : progress}%"
							></div>
						</div>
						<span class="text-fs-meta font-mono {isCompleted || progress >= 100 ? 'text-foreground' : 'text-muted-foreground'} min-w-[4ch] shrink-0 text-right">
							{isCompleted ? 100 : progress}%
						</span>
					</div>
				</button>

				<!-- Materials List -->
				{#if !isCollapsed && !isCompleted}
					<div class="border-t px-3 py-1">
						{#each stage.materials as mat (mat.id)}
							{@const have = currentProgress.materials[mat.id] ?? 0}
							{@const pct = Math.min(100, Math.round((have / mat.needed) * 100))}
							{@const done = have >= mat.needed}
							{@const badge = sourceBadge(mat.source)}
							<div class="material-row flex flex-wrap items-center gap-2 py-1">
								<!-- Source badge -->
								<span class="text-fs-body font-mono px-1 rounded {badge.chip}" title={badge.title()}>
									{badge.code}
								</span>

								{#if mat.image}
									<img src={"/" + mat.image} alt="" class="w-9 h-9 rounded-md object-contain shrink-0 icon-frame" />
								{/if}

								<span class="text-fs-body text-foreground flex-1 min-w-[6rem] break-words {done ? 'line-through' : ''}">{mat.name}</span>

								<!-- Quantity input -->
								<div class="flex items-center gap-2 ml-auto max-w-full">
									<QuantityInput
										aria-label={mat.name}
										value={have}
										oncommit={(digits) => handleMaterialChange(mat.id, digits)}
										fit={[3, 14]}
										class="paper-input box-content text-fs-body font-mono px-1 py-0.5 text-center min-w-0 shrink"
									/>
									<span class="text-fs-meta text-muted-foreground">/</span>
									<span class="text-fs-meta font-mono text-muted-foreground min-w-8 text-right shrink-0">{mat.needed}</span>
								</div>

								<!-- Mini progress -->
								<div class="ship-minibar w-10 h-1 shrink-0 bg-surface-lowest rounded-full overflow-hidden">
									<div class="h-full rounded-full {done ? 'bg-primary' : 'bg-primary/60'}" style="width: {pct}%"></div>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	{/if}

	<!-- Carrack Stats Comparison -->
	{#if $shipStatsStore}
		<div class="paper-card p-3">
			<h3 class="text-fs-meta font-headline font-bold text-muted-foreground mb-2">{m.bartering_ships_comparison_title()}</h3>
			<div class="mb-2">
				<ChipGroup
					label={m.bartering_ships_tier_aria()}
					items={[
						{ id: "blue+10", label: m.bartering_ships_tier_blue() },
						{ id: "yellow+10", label: m.bartering_ships_tier_yellow() },
					]}
					value={statsTier}
					onSelect={(id) => shipStatsTierStore.set(id as ShipStatsTierKey)}
				/>
			</div>
			<div class="overflow-x-auto ship-stats-table">
				<table class="w-full text-fs-body">
					<thead>
						<tr class="border-b">
							<th class="text-left text-muted-foreground py-1 pr-2">{m.bartering_ships_stat_col()}</th>
							{#each $shipStatsStore.variants as v}
								<th class="text-center py-1 px-1 {v.variant === selectedVariant ? 'text-[var(--gold-ink)] font-bold' : 'text-muted-foreground'}">
									{v.label.replace("Carrack ", "")}
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each STAT_LABELS as stat}
							{@const values = $shipStatsStore.variants.map((v) => (v.tiers[statsTier] as unknown as Record<string, number>)[stat.key])}
							{@const maxVal = Math.max(...values)}
							<tr class="border-b">
								<td class="text-muted-foreground py-0.5 pr-2">{stat.label()}</td>
								{#each $shipStatsStore.variants as v, i}
									{@const val = values[i]}
									<td class="text-center font-mono py-0.5 px-1
										{val === maxVal ? 'text-foreground font-bold' : 'text-foreground'}
										{v.variant === selectedVariant ? 'bg-[var(--gold-wash)]' : ''}">
										{stat.format ? stat.format(val) : val}
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<!-- Narrow: each stat is a block, its name as a title and one line per variant. -->
			<div class="ship-stats-stack">
				{#each STAT_LABELS as stat}
					{@const values = $shipStatsStore.variants.map((v) => (v.tiers[statsTier] as unknown as Record<string, number>)[stat.key])}
					{@const maxVal = Math.max(...values)}
					<div class="ship-stat-block">
						<div class="ship-stat-name">{stat.label()}</div>
						{#each $shipStatsStore.variants as v, i}
							{@const val = values[i]}
							<div class="ship-stat-line {v.variant === selectedVariant ? 'ship-stat-selected' : ''}">
								<span class="ship-stat-variant">{v.label.replace("Carrack ", "")}</span>
								<span class="font-mono ship-stat-value {val === maxVal ? 'font-bold' : ''}">{stat.format ? stat.format(val) : val}</span>
							</div>
						{/each}
					</div>
				{/each}
			</div>
			<div class="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-fs-meta text-[var(--ink-faint)]">
				{#each $shipStatsStore.variants as v}
					<span class="{v.variant === selectedVariant ? 'text-primary' : ''}">{v.label.replace("Carrack ", "")}: {v.bestFor}</span>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.ship-root { container: ship / inline-size; }
	.ship-stats-stack { display: none; }
	/* Narrow: the small bars go, the number beside each already says the same. */
	@container ship (max-width: 460px) {
		.ship-minibar { display: none; }
	}
	/* Smallest window: no room for a name beside the percentage, which takes a second line. */
	@container ship (max-width: 220px) {
		.ship-stage-head { flex-wrap: wrap; row-gap: 0.25rem; }
		.ship-stage-progress { flex-basis: 100%; justify-content: flex-end; }
	}
	/* Below ~460 px the comparison table would squeeze its columns, so it becomes
	   stacked blocks: the stat name, then one line per variant with its value. */
	@container ship (max-width: 460px) {
		.ship-stats-table { display: none; }
		.ship-stats-stack {
			display: flex;
			flex-direction: column;
			gap: 10px;
		}
		.ship-stat-block { display: flex; flex-direction: column; gap: 2px; }
		.ship-stat-name {
			font-size: var(--fs-body);
			line-height: var(--lh-body);
			font-weight: var(--fw-title);
			color: var(--ink);
			padding-bottom: 2px;
			border-bottom: 1px solid var(--divider);
		}
		.ship-stat-line {
			display: flex;
			align-items: baseline;
			justify-content: space-between;
			gap: 12px;
			padding: 1px 6px;
			border-radius: 6px;
			font-size: var(--fs-body);
			line-height: var(--lh-body);
		}
		.ship-stat-variant { color: var(--ink-muted); font-weight: var(--fw-body); }
		.ship-stat-value { color: var(--ink); text-align: right; font-variant-numeric: tabular-nums; }
		.ship-stat-selected { background: var(--gold-selected); }
		.ship-stat-selected .ship-stat-variant { color: var(--gold-ink); font-weight: var(--fw-title); }
	}

	.ship-root > .paper-card:first-child { background: linear-gradient(110deg, var(--gold-wash), transparent), var(--card-bg); }
	.ship-stage-head[aria-expanded="true"], .material-row:focus-within { background: var(--gold-wash); }
	.ship-stage-head:hover, .ship-choice:hover { background: var(--gold-selected); }
	.ship-stage-head:focus-visible { outline-offset: -3px; }
	.material-row + .material-row { border-top: 1px solid var(--divider); }
</style>
