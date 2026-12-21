<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { RouteMode } from "$lib/models/detached-map";
	import type { MapMarker } from "$lib/models/world-map";
	import { Button, ChipGroup, ConfirmPanel } from "./ui";

	let { mode, draft, markers, setMode, undo, clear }: {
		mode: RouteMode;
		draft: readonly string[];
		markers: MapMarker[];
		setMode: (mode: RouteMode) => void;
		undo: () => void;
		clear: () => void;
	} = $props();
	let confirming = $state(false);
	let stops = $state<HTMLOListElement>();
	const stopCount = $derived(draft.length);
	$effect(() => {
		if (stopCount && stops) stops.scrollLeft = stops.scrollWidth;
		if (!stopCount) confirming = false;
	});
	const names = $derived(new Map(markers.map(({ id, name }) => [id, name])));
</script>

<div class="route-plan">
	<div class="route-plan-controls">
		<ChipGroup label={m.map_route_mode()} look="track" value={mode}
			items={[{ id: "trade", label: m.map_trade_mode() }, { id: "plan", label: m.map_plan_mode() }]}
			onSelect={(value) => setMode(value === "plan" ? "plan" : "trade")} />
		{#if draft.length}
			<Button size="sm" onclick={undo}>{m.map_plan_undo()}</Button>
			<Button size="sm" onclick={() => (confirming = true)}>{m.map_plan_clear()}</Button>
		{/if}
	</div>
	{#if draft.length && !confirming}
		<ol bind:this={stops} aria-label={m.map_plan_mode()}>
			{#each draft as id, index (index)}
				<li><b>{index + 1}</b> {names.get(id) ?? id}</li>
			{/each}
		</ol>
	{/if}
	{#if confirming && draft.length}
		<ConfirmPanel message={m.map_plan_confirm()} confirmLabel={m.map_plan_clear()}
			cancelLabel={m.bartering_routes_clear_cancel()} onCancel={() => (confirming = false)}
			onConfirm={() => { confirming = false; clear(); }} />
	{/if}
</div>

<style>
	.route-plan { min-width: 0; }
	.route-plan-controls { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
	ol {
		margin: 4px 0 0;
		display: flex;
		gap: 10px;
		padding: 0;
		white-space: nowrap;
		overflow-x: auto;
		font-size: var(--fs-meta);
	}
	li b {
		color: var(--gold-ink, var(--teal));
		font-variant-numeric: tabular-nums;
	}
	li + li { border-left: 1px solid var(--gold-line, var(--divider)); padding-left: 8px; }
	li:last-child { font-weight: var(--fw-strong); }
</style>
