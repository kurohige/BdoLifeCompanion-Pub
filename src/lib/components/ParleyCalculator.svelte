<script lang="ts">
	import {
		parleyMasteryStore,
		settingsStore,
	} from "$lib/stores";
	import ToggleSwitch from "./ui/ToggleSwitch.svelte";
	import QuantityInput from "./ui/QuantityInput.svelte";
	import { BARTER_LEVELS } from "$lib/models/bartering";
	import type { ParleyBaseCosts } from "$lib/models/bartering";
	import { m } from "$lib/paraglide/messages";
	import { formatNumber } from "$lib/utils/format";

	// NPC route definitions
	const REGULAR_ROUTES: { id: string; name: string; costKey: string }[] = [
		{ id: "hakoven", name: "Hakoven", costKey: "hakoven" },
		{ id: "halmad", name: "Halmad", costKey: "halmad" },
		{ id: "kashuma", name: "Kashuma", costKey: "kashuma" },
		{ id: "derko", name: "Derko", costKey: "derko" },
	];

	const MARGORIA_ROUTES: { id: string; name: string; costKey: string }[] = [
		{ id: "shipwrecked_cargo", name: "Shipwrecked Cargo", costKey: "margoriaLow" },
		{ id: "old_moon", name: "Old Moon x3", costKey: "regular" },
		{ id: "incomplete_ship", name: "Incomplete Ship", costKey: "margoriaLow" },
		{ id: "lantinia", name: "Lantinia", costKey: "margoriaLow" },
	];

	const CROW_ROUTES: { id: string; name: string; costKey: string }[] = [
		{ id: "crows_nest", name: "Crow's Nest", costKey: "crowCoin" },
		{ id: "crow_merchant", name: "Crow Merchant", costKey: "margoriaHigh" },
		{ id: "rikkun", name: "Rikkun", costKey: "margoriaHigh" },
		{ id: "shipwrecked_pirate", name: "Shipwrecked Pirate", costKey: "margoriaHigh" },
		{ id: "shipwreck_naval", name: "Shipwreck Naval", costKey: "margoriaHigh" },
	];

	const LAND_ROUTES: { id: string; name: string; costKey: string }[] = [
		{ id: "pakio_raft", name: "Pakio Raft", costKey: "margoriaHigh" },
		{ id: "wandering_merc", name: "Wandering Merc x3", costKey: "margoriaHigh" },
		{ id: "cholace", name: "Cholace x3", costKey: "margoriaHigh" },
		{ id: "ancient_relic", name: "Ancient Relic x3", costKey: "margoriaHigh" },
	];

	// State
	let barterLevel = $state($settingsStore.barter_level || "Beginner 1");
	let hasValuePack = $state($settingsStore.has_value_pack || false);
	let parleyBudgetText = $state("1000000");
	const parleyBudget = $derived(Number(parleyBudgetText || 0));

	// Route selections
	let selectedRegular = $state<Record<string, boolean>>({});
	let selectedMargoria = $state<Record<string, boolean>>({});
	let selectedCrow = $state<Record<string, boolean>>({});
	let selectedLand = $state<Record<string, boolean>>({});

	// Core calculation functions
	function getMasteryReduction(level: string): number {
		const data = $parleyMasteryStore;
		if (!data) return 0;
		const entry = data.levels.find((e) => e.level === level);
		return entry?.reduction ?? 0;
	}

	function calcCost(baseCost: number, reduction: number, vp: boolean): number {
		return Math.floor(baseCost * (1 - reduction) * (vp ? 0.9 : 1.0));
	}

	let masteryReduction = $derived(getMasteryReduction(barterLevel));
	let totalReductionPct = $derived((masteryReduction * 100) + (hasValuePack ? 10 : 0));

	let costs = $derived.by(() => {
		const data = $parleyMasteryStore;
		if (!data) return null;
		const bc = data.baseCosts;
		const r = masteryReduction;
		const vp = hasValuePack;
		return {
			regular: calcCost(bc.regular, r, vp),
			crowCoin: calcCost(bc.crowCoin, r, vp),
			kashuma: calcCost(bc.kashuma, r, vp),
			halmad: calcCost(bc.halmad, r, vp),
			derko: calcCost(bc.derko, r, vp),
			hakoven: calcCost(bc.hakoven, r, vp),
			margoriaLow: calcCost(bc.margoriaLow, r, vp),
			margoriaHigh: calcCost(bc.margoriaHigh, r, vp),
		};
	});

	let regularBartersAvailable = $derived(costs ? Math.floor(parleyBudget / costs.regular) : 0);
	let crowCoinBartersAvailable = $derived(costs ? Math.floor(parleyBudget / costs.crowCoin) : 0);

	function routeCost(routes: { id: string; costKey: string }[], selected: Record<string, boolean>): number {
		if (!costs) return 0;
		let total = 0;
		for (const route of routes) {
			if (selected[route.id]) {
				total += (costs as unknown as Record<string, number>)[route.costKey] ?? 0;
			}
		}
		return total;
	}

	let totalRouteCost = $derived.by(() => {
		return routeCost(REGULAR_ROUTES, selectedRegular)
			+ routeCost(MARGORIA_ROUTES, selectedMargoria)
			+ routeCost(CROW_ROUTES, selectedCrow)
			+ routeCost(LAND_ROUTES, selectedLand);
	});

	let parleyAfterRoutes = $derived(parleyBudget - totalRouteCost);

	let bartersAfterRoutes = $derived(
		costs && parleyAfterRoutes > 0 ? Math.floor(parleyAfterRoutes / costs.regular) : 0
	);

	// Thunks resolve at render so labels re-translate on locale change.
	// NPC names (Kashuma/Halmad/Derko/Hakoven) stay as proper nouns in both locales.
	const COST_TABLE: { label: () => string; key: string }[] = [
		{ label: () => m.bartering_parley_cost_regular(), key: "regular" },
		{ label: () => m.bartering_parley_cost_crow_coin(), key: "crowCoin" },
		{ label: () => "Kashuma", key: "kashuma" },
		{ label: () => "Halmad", key: "halmad" },
		{ label: () => "Derko", key: "derko" },
		{ label: () => "Hakoven", key: "hakoven" },
		{ label: () => m.bartering_parley_cost_margoria_low(), key: "margoriaLow" },
		{ label: () => m.bartering_parley_cost_margoria_high(), key: "margoriaHigh" },
	];
</script>

<div class="parley-root space-y-3">
	<!-- Settings -->
	<div class="paper-card p-3 space-y-2">
		<div class="flex flex-wrap gap-2 items-center justify-between">
			<h3 class="text-fs-title font-headline font-bold text-foreground">{m.bartering_parley_calc_title()}</h3>
			<label class="flex items-center gap-1.5 text-fs-meta text-muted-foreground cursor-pointer" title={m.bartering_parley_value_pack_title()}>
				<ToggleSwitch checked={hasValuePack} onchange={(v) => (hasValuePack = v)} />
				{m.bartering_parley_value_pack_label()}
			</label>
		</div>

		<div class="flex gap-2 items-center">
			<span class="text-fs-meta text-muted-foreground min-w-14 shrink-0">{m.bartering_parley_level()}</span>
			<select aria-label={m.bartering_parley_level()} bind:value={barterLevel} class="paper-input text-fs-body px-2 py-1 flex-1">
				{#each BARTER_LEVELS as level}
					<option value={level}>{level}</option>
				{/each}
			</select>
		</div>

		<div class="flex gap-2 items-center">
			<span class="text-fs-meta text-muted-foreground min-w-14 shrink-0">{m.bartering_parley_budget()}</span>
			<QuantityInput
				aria-label={m.bartering_parley_budget()}
				value={parleyBudgetText}
				oninput={(digits) => (parleyBudgetText = digits)}
				class="paper-input text-fs-body font-mono px-2 py-1 flex-1 min-w-0"
			/>
		</div>

		<!-- Reduction summary -->
		<div class="flex flex-wrap gap-x-4 gap-y-1 text-fs-body pt-1 border-t">
			<span class="text-muted-foreground">{m.bartering_parley_mastery()} <span class="text-foreground font-mono">{(masteryReduction * 100).toFixed(2)}%</span></span>
			{#if hasValuePack}
				<span class="text-muted-foreground">{m.bartering_parley_plus_value_pack()} <span class="text-foreground font-mono">10%</span></span>
			{/if}
			<span class="text-muted-foreground">{m.bartering_parley_total()} <span class="text-foreground font-mono font-bold">{totalReductionPct.toFixed(2)}%</span></span>
		</div>
	</div>

	<!-- Cost Per Barter Table -->
	{#if costs}
		<div class="paper-card p-3">
			<h3 class="text-fs-meta font-headline font-bold text-muted-foreground mb-2">{m.bartering_parley_cost_per_barter()}</h3>
			<div class="route-grid grid grid-cols-2 gap-x-4 gap-y-1">
				{#each COST_TABLE as { label, key } (key)}
					<div class="flex items-center justify-between">
						<span class="text-fs-meta text-muted-foreground">{label()}</span>
						<span class="text-fs-body font-mono text-foreground">{formatNumber((costs as Record<string, number>)[key])}</span>
					</div>
				{/each}
			</div>
			<div class="flex flex-wrap gap-x-4 gap-y-1 mt-2 pt-2 border-t text-fs-body">
				<span class="text-muted-foreground">{m.bartering_parley_regular_barters()} <span class="text-foreground font-mono font-bold">{regularBartersAvailable}</span></span>
				<span class="text-muted-foreground">{m.bartering_parley_crow_barters()} <span class="text-foreground font-mono font-bold">{crowCoinBartersAvailable}</span></span>
			</div>
		</div>
	{/if}

	<!-- Route Planner -->
	<div class="paper-card p-3 space-y-2">
		<h3 class="text-fs-meta font-headline font-bold text-muted-foreground">{m.bartering_parley_route_planner()}</h3>
		<p class="text-fs-meta text-[var(--ink-faint)]">{m.bartering_parley_route_planner_subtitle()}</p>

		<!-- Regular Routes -->
		<div>
			<span class="text-fs-meta text-muted-foreground">{m.bartering_parley_section_regular()}</span>
			<div class="route-grid grid grid-cols-2 gap-1 mt-1">
				{#each REGULAR_ROUTES as route}
					{@const cost = costs ? (costs as Record<string, number>)[route.costKey] : 0}
					<label class="flex items-center gap-1.5 text-fs-body cursor-pointer hover:bg-white/[0.02] px-1.5 py-1 rounded">
						<input type="checkbox" bind:checked={selectedRegular[route.id]} class="w-3 h-3 accent-primary" />
						<span class="flex-1 {selectedRegular[route.id] ? 'text-foreground' : 'text-muted-foreground'}">{route.name}</span>
						<span class="font-mono text-fs-meta text-[var(--ink-faint)]">{formatNumber(cost)}</span>
					</label>
				{/each}
			</div>
		</div>

		<!-- Margoria Routes -->
		<div>
			<span class="text-fs-meta text-muted-foreground">{m.bartering_parley_section_margoria()}</span>
			<div class="route-grid grid grid-cols-2 gap-1 mt-1">
				{#each MARGORIA_ROUTES as route}
					{@const cost = costs ? (costs as Record<string, number>)[route.costKey] : 0}
					<label class="flex items-center gap-1.5 text-fs-body cursor-pointer hover:bg-white/[0.02] px-1.5 py-1 rounded">
						<input type="checkbox" bind:checked={selectedMargoria[route.id]} class="w-3 h-3 accent-primary" />
						<span class="flex-1 {selectedMargoria[route.id] ? 'text-foreground' : 'text-muted-foreground'}">{route.name}</span>
						<span class="font-mono text-fs-meta text-[var(--ink-faint)]">{formatNumber(cost)}</span>
					</label>
				{/each}
			</div>
		</div>

		<!-- Crow Coin Routes -->
		<div>
			<span class="text-fs-meta text-muted-foreground">{m.bartering_parley_section_crow()}</span>
			<div class="route-grid grid grid-cols-2 gap-1 mt-1">
				{#each CROW_ROUTES as route}
					{@const cost = costs ? (costs as Record<string, number>)[route.costKey] : 0}
					<label class="flex items-center gap-1.5 text-fs-body cursor-pointer hover:bg-white/[0.02] px-1.5 py-1 rounded">
						<input type="checkbox" bind:checked={selectedCrow[route.id]} class="w-3 h-3 accent-primary" />
						<span class="flex-1 {selectedCrow[route.id] ? 'text-foreground' : 'text-muted-foreground'}">{route.name}</span>
						<span class="font-mono text-fs-meta text-[var(--ink-faint)]">{formatNumber(cost)}</span>
					</label>
				{/each}
			</div>
		</div>

		<!-- Land Coin Routes -->
		<div>
			<span class="text-fs-meta text-muted-foreground">{m.bartering_parley_section_land()}</span>
			<div class="route-grid grid grid-cols-2 gap-1 mt-1">
				{#each LAND_ROUTES as route}
					{@const cost = costs ? (costs as Record<string, number>)[route.costKey] : 0}
					<label class="flex items-center gap-1.5 text-fs-body cursor-pointer hover:bg-white/[0.02] px-1.5 py-1 rounded">
						<input type="checkbox" bind:checked={selectedLand[route.id]} class="w-3 h-3 accent-primary" />
						<span class="flex-1 {selectedLand[route.id] ? 'text-foreground' : 'text-muted-foreground'}">{route.name}</span>
						<span class="font-mono text-fs-meta text-[var(--ink-faint)]">{formatNumber(cost)}</span>
					</label>
				{/each}
			</div>
		</div>

		<!-- Route Summary -->
		<div class="pt-2 border-t space-y-1">
			<div class="flex items-center justify-between text-fs-body">
				<span class="text-muted-foreground">{m.bartering_parley_route_cost()}</span>
				<span class="font-mono font-bold {totalRouteCost > 0 ? 'text-foreground' : 'text-muted-foreground'}">{formatNumber(totalRouteCost)}</span>
			</div>
			<div class="flex items-center justify-between text-fs-body">
				<span class="text-muted-foreground">{m.bartering_parley_remaining()}</span>
				<span class="font-mono font-bold {parleyAfterRoutes >= 0 ? 'text-foreground' : 'text-destructive'}">{formatNumber(parleyAfterRoutes)}</span>
			</div>
			{#if parleyAfterRoutes > 0}
				<div class="flex items-center justify-between text-fs-body">
					<span class="text-muted-foreground">{m.bartering_parley_regular_left()}</span>
					<span class="font-mono font-bold text-foreground">{bartersAfterRoutes}</span>
				</div>
			{/if}

			<!-- Parley usage bar -->
			{#if parleyBudget > 0}
				{@const usagePct = Math.min(100, Math.round((totalRouteCost / parleyBudget) * 100))}
				<div class="w-full h-2 bg-surface-lowest rounded-full overflow-hidden mt-1">
					<div
						class="h-full rounded-full transition-all duration-300 {usagePct > 90 ? 'bg-destructive' : 'bg-primary'}"
						style="width: {usagePct}%"
					></div>
				</div>
				<div class="text-fs-meta text-[var(--ink-faint)] text-right">{m.bartering_parley_budget_pct({ pct: usagePct })}</div>
			{/if}
		</div>
	</div>
</div>

<style>
	.parley-root {
		container-type: inline-size;
	}
	@container (max-width: 420px) {
		.parley-root :global(.route-grid) {
			grid-template-columns: 1fr;
		}
	}

	.parley-root h3 { color: var(--gold-ink); }
	.parley-root select { min-width: 0; }
	.parley-root > .paper-card:first-child { background: linear-gradient(110deg, var(--gold-wash), transparent), var(--card-bg); }
	.route-grid > div { column-gap: 6px; border-bottom: 1px solid var(--divider); }
	.route-grid label:is(:hover, :focus-within) { background: var(--gold-wash); }
	.route-grid label:has(:checked) { background: var(--gold-selected); box-shadow: inset 2px 0 var(--gold-ink); }
	.route-grid input { flex-shrink: 0; accent-color: var(--gold-ink); }
	.route-grid .font-mono { color: var(--ink-mid); }
	.route-grid span:not(.font-mono) { overflow-wrap: anywhere; }
</style>
