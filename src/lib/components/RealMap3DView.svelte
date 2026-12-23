<script lang="ts">
	// The 3D view of the real game map (docs/BARTER_REAL_MAP_DESIGN.md section 5, "3D"): the same
	// MapViewProps as the 2D views. RoutesView mounts it over the 2D map when the switch is on 3D;
	// the 2D map stays mounted underneath while this loads, and comes back if this fails.
	//
	// three.js and the engine load with a dynamic import() in onMount, together with heights.bin,
	// so neither enters the main chunk and nothing runs at import time (adapter-static prerender).
	import { onMount, untrack } from "svelte";
	import { m } from "$lib/paraglide/messages";
	import type { RealMap3DViewProps } from "$lib/models/world-map";
	import { loadPreparedTerrain } from "$lib/services/terrain-worker-client";
	import type { Map3DEngine } from "./real-map-3d-engine.svelte";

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
		fileUrl,
		onReady,
		onCamera,
		onFail,
		home,
		startView,
		onMapClick,
		onMapHover,
	}: RealMap3DViewProps = $props();

	let box: HTMLDivElement | undefined = $state();
	let view = $state.raw<Map3DEngine | null>(null);
	/** True once the markers were fitted for the first time (then only "All" and a resize refit). */
	let fitted = false;
	/** The search command already on screen when 3D was switched on: it belongs to the 2D map. */
	let staleSeq = 0;

	onMount(() => {
		let gone = false;
		let failed = false;
		let engine: Map3DEngine | null = null;
		const terrainLoad = new AbortController();
		staleSeq = onCommandHandled ? 0 : (command?.seq ?? 0);
		const fail = (why: string) => {
			if (gone || failed) return;
			failed = true;
			terrainLoad.abort();
			onFail(why);
		};
		void (async () => {
			let mod: typeof import("./real-map-3d-engine.svelte");
			let prepared: Awaited<ReturnType<typeof loadPreparedTerrain>>;
			try {
				[mod, prepared] = await Promise.all([
					import("./real-map-3d-engine.svelte"),
					loadPreparedTerrain(manifest, fileUrl, terrainLoad.signal),
				]);
			} catch (e) {
				return fail(`3D could not load: ${(e as Error).message}`);
			}
			if (gone || !box) return;
			if (!prepared) return fail("Terrain heights could not be loaded or prepared");
			try {
				engine = mod.createMap3D(box, {
					manifest,
					prepared,
					tileUrl,
					// Closures, so the latest callbacks run, not the ones from mount.
					onSelect: (id) => onSelect(id),
					onPaneClick: () => onPaneClick(),
					onLost: () => fail("WebGL context lost"),
					background: getComputedStyle(box.parentElement ?? document.body).backgroundColor,
					// Only when given (the Fishing tab): Routes gets no picking work.
					onMapClick: onMapClick ? (pt) => onMapClick?.(pt) : undefined,
					onMapHover: onMapHover ? (pt) => onMapHover?.(pt) : undefined,
					onViewSettled: () => { if (!gone && engine) onCamera?.(engine.getView()); },
				});
			} catch (e) {
				const msg = (e as Error).message;
				// three throws "Error creating WebGL context." without WebGL2; anything else is another failure.
				return fail(/webgl/i.test(msg) ? `WebGL2 not available: ${msg}` : `3D failed to start: ${msg}`);
			}
			view = engine;
			// destroy() settles this, so a view closed before its first frame does not hold the engine.
			await engine.firstFrame;
			if (!gone && !failed) onReady?.(engine);
		})();
		return () => {
			gone = true;
			terrainLoad.abort();
			view = null;
			engine?.destroy();
			engine = null;
		};
	});

	// Markers and the route line follow the props.
	$effect(() => {
		const v = view;
		if (!v) return;
		v.setMarkers(markers);
		v.setRoute(route, planned);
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
		// A camera to restore: the first fit is skipped (Routes never gives one).
		const saved = first ? untrack(() => (startView?.kind === "3d" ? startView : null)) : null;
		v.setAllPoints(pts, first && !saved);
		if (saved) v.setView(saved);
	});

	// The island search's moves.
	$effect(() => {
		const v = view;
		const c = command;
		if (!v || !c || c.seq <= staleSeq) return;
		const pos = new Map(markers.map((mk) => [mk.id, { x: mk.x, y: mk.y }]));
		v.run(c, (id) => pos.get(id));
		onCommandHandled?.(c.seq);
	});

	const sources = $derived(manifest.attribution.join(", "));
</script>

<div class="m3d" bind:this={box}></div>
{#if sources}
	<div class="m3d-credit">{m.bartering_map_attribution({ sources })}</div>
{/if}

<style>
	/* Fills the map shell over the 2D map; opaque, so the 2D map underneath never shows through. */
	.m3d {
		position: absolute;
		inset: 0;
		z-index: 1;
		overflow: hidden;
		isolation: isolate;
		background: var(--surface-lowest);
		touch-action: none;
	}
	.m3d :global(.m3d-canvas) {
		position: absolute;
		inset: 0;
		display: block;
	}
	.m3d :global(.m3d-route) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		overflow: visible;
	}
	/* The 2D route line's look (real-map.css): a light casing under a dark dashed line. */
	.m3d :global(.m3d-route-casing) {
		stroke: var(--surface-lowest);
		stroke-width: 4.5;
		stroke-linecap: round;
		stroke-linejoin: round;
		fill: none;
	}
	.m3d :global(.m3d-route-line) {
		stroke: var(--tertiary);
		stroke-width: 2;
		stroke-dasharray: 5 4;
		fill: none;
	}
	/* The Fishing tab's small-zone rings: the 2D ring's look (fishing-zones-2d.ts). */
	.m3d :global(.m3d-ring) {
		fill: none;
		stroke: hsl(var(--primary));
		stroke-width: 2;
	}
	.m3d :global(.m3d-ring-open) {
		stroke: var(--amber);
	}
	.m3d :global(.m3d-markers) {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.m3d :global(.m3d-marker) {
		position: absolute;
		left: 0;
		top: 0;
		pointer-events: auto;
		will-change: transform;
	}
	/* Bottom left, small, never in the way of a click (as on the 2D map). */
	.m3d-credit {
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
