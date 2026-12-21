<script lang="ts">
	// The real game map: Leaflet behind the MapViewProps contract (the sketch map is the other
	// implementation, SketchMapView). RoutesView builds the markers; this component draws them on
	// the tile set from the manifest. Leaflet loads in onMount, so adapter-static prerender never
	// touches `window`. Phase 7 mounts it; until then nothing in the app imports it.
	import { onMount, untrack } from "svelte";
	import "./real-map.css";
	import { m } from "$lib/paraglide/messages";
	import type { RealMapViewProps } from "$lib/models/world-map";
	import { createRealMap, type RealMapEngine } from "./real-map-engine.svelte";

	let {
		markers,
		route,
		planned = [],
		command,
		onCommandHandled,
		onSelect,
		onPaneClick,
		manifest,
		tileUrl,
		onReady,
		onCamera,
		onFail,
		home,
		startView,
		onMapClick,
		onMapHover,
	}: RealMapViewProps = $props();

	let box: HTMLDivElement | undefined = $state();
	let view = $state.raw<RealMapEngine | null>(null);
	/** True once the markers were fitted for the first time (then only "All" and a resize refit). */
	let fitted = false;

	// Sync, so the cleanup is returned: the async part checks `gone` after each await.
	onMount(() => {
		let gone = false;
		let engine: RealMapEngine | null = null;
		void (async () => {
			const L = (await import("leaflet")).default;
			if (gone || !box) return;
			engine = createRealMap(L, box, {
				manifest,
				tileUrl,
				// Closures, so the latest callbacks run, not the ones from mount.
				onSelect: (id) => onSelect(id),
				onPaneClick: () => onPaneClick(),
				onMapClick: onMapClick ? (pt) => onMapClick?.(pt) : undefined,
				onMapHover: onMapHover ? (pt) => onMapHover?.(pt) : undefined,
			});
			const activeEngine = engine;
			engine.map.on("moveend", () => onCamera?.(activeEngine.getView()));
			view = engine;
			onReady?.(engine);
		})().catch((error: unknown) => {
			if (gone) return;
			if (onFail) onFail(error);
			else console.error("Could not start the 2D map:", error);
		});
		return () => {
			gone = true;
			view = null;
			engine?.destroy();
		};
	});

	// Markers and the route lines follow the props.
	$effect(() => {
		const v = view;
		if (!v) return;
		v.setMarkers(markers);
		const pos = new Map(markers.map((mk) => [mk.id, { x: mk.x, y: mk.y }]));
		v.setRoute(route, pos, planned);
		// With no markers (the Fishing tab) the `home` box's corners stand in for them.
		const pts =
			markers.length > 0 || !home
				? markers.map((mk) => ({ x: mk.x, y: mk.y }))
				: [
						{ x: home[0], y: home[1] },
						{ x: home[2], y: home[3] },
					];
		const first = !fitted && pts.length > 0;
		if (first) fitted = true;
		// A camera to restore: the first fit is skipped, the floor still follows the points.
		const saved = first ? untrack(() => startView) : null;
		v.setAllPoints(pts, first && !saved);
		if (saved) v.setView(saved);
	});

	// The island search's moves.
	$effect(() => {
		const v = view;
		const c = command;
		if (!v || !c) return;
		const pos = new Map(markers.map((mk) => [mk.id, { x: mk.x, y: mk.y }]));
		v.run(c, (id) => pos.get(id));
		onCommandHandled?.(c.seq);
	});

	const sources = $derived(manifest.attribution.join(", "));
</script>

<div class="real-map" bind:this={box}></div>
{#if sources}
	<div class="real-map-credit">{m.bartering_map_attribution({ sources })}</div>
{/if}

<style>
	/* Fills the map shell, as the sketch map does. */
	.real-map {
		position: absolute;
		inset: 0;
		/* Leaflet's panes use z-index 200 to 800: keep them inside the map so the trade box
		   (z-index 10 in RoutesView) stays above the markers. */
		isolation: isolate;
	}
	/* Bottom left, small, never in the way of a click. */
	.real-map-credit {
		position: absolute;
		left: 6px;
		bottom: 4px;
		z-index: 5;
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--surface-lowest);
		color: var(--on-surface-variant);
		font-size: 10px;
		line-height: 14px;
		pointer-events: none;
		user-select: none;
	}
</style>
