<!--
	The Fishing tab (docs/FISHING_ZONES_DESIGN.md section 4): a fish search, the picked fish's card,
	and the real game map with the fish's zones lit. A click on a water zone opens the zone panel
	over the map's right edge (the whole width when narrow). The 2D | 3D switch (Routes' control) shows
	when the map folder has heights and 3D has not failed this session; the 3D view draws the same
	highlight from the zone index, loaded the first time 3D starts.

	Everything the user sets (the text, the fish, the open zone, the list, the fold, the camera) lives
	in session stores (`ui-state.ts`), so it is still there when the user comes back to the tab.
-->
<script lang="ts">
	import { onDestroy, onMount, tick } from "svelte";
	import { placeHoverLabel, type HoverLabelPos } from "./fishing/hover-label";
	import { convertFileSrc } from "@tauri-apps/api/core";
	import { m } from "$lib/paraglide/messages";
	import ExpandableMap from "./ExpandableMap.svelte";
	import RealMapView from "./RealMapView.svelte";
	import RealMap3DView from "./RealMap3DView.svelte";
	import { ChipGroup } from "./ui";
	import ManualSessions from "./sessions/ManualSessions.svelte";
	import FishSearch from "./fishing/FishSearch.svelte";
	import FishCard from "./fishing/FishCard.svelte";
	import ZonePanel from "./fishing/ZonePanel.svelte";
	import { createFishingLayer, type FishingLayer } from "./fishing/fishing-zones-2d";
	import type { RealMapEngine } from "./real-map-engine.svelte";
	import type { Map3DEngine, MapRing } from "./real-map-3d-engine.svelte";
	import type { FishingFish, ZoneBox } from "$lib/models/fishing";
	import type { Camera, MapMode, Scene } from "$lib/models/detached-map";
	import type { MapManifest, SavedView } from "$lib/models/world-map";
	import { highlightLut, isHighlightable, unionBox, zoneAt, zoneCoverage } from "$lib/services/fishing-zones";
	import { failTerrain3d, mapDataStore, terrain3dFailedStore, url as mapFileUrl } from "$lib/stores/barter-map";
	import { failZoneIndex, fishingDataStore, fishingStatusStore, loadFishingData, loadZoneIndex } from "$lib/stores/fishing";
	import {
		fishingFishStore,
		fishingListExpandedStore,
		fishingMapViewStore,
		fishingOpenZoneStore,
		fishingSearchStore,
		fishingViewStore,
		type BarterMapView,
	} from "$lib/stores/ui-state";
	import { detachedMap, moveDetachedFishing, pendingFishingMapMove, finishFishingMapMove } from "$lib/services/detached-map-main";
	import { get } from "svelte/store";

	let { remote, onRemoteZone, onRemoteCamera, onRemoteModeFailure, onRemoteLoadFailure, onRemoteMoveHandled }: {
		remote?: { scene: Extract<Scene, { kind: "fishing" }>; mode: MapMode; camera: Camera | null };
		onRemoteZone?: (key: string | null) => void;
		onRemoteCamera?: (view: SavedView) => void;
		onRemoteModeFailure?: () => void;
		onRemoteLoadFailure?: () => void;
		onRemoteMoveHandled?: (sequence: number) => void;
	} = $props();

	/** Below this width (CSS px) the fish card folds to one line. */
	const NARROW_PX = 480;
	/** A fit never closes in past this many CSS px per map px (the Routes region cap): one pond must not fill the box. */
	const MAX_PX_PER_MAP_PX = 0.5;

	const inlineReleased = detachedMap.released;
	const isDetached = $derived(!remote && $inlineReleased === "fishing");
	let pane = $state<"map" | "session" | "history">("map");
	const showingMap = $derived(!!remote || pane === "map");
	let width = $state(0);
	const narrow = $derived(width > 0 && width < NARROW_PX);

	onMount(() => {
		void loadFishingData();
	});

	const data = $derived($fishingDataStore);
	const status = $derived($fishingStatusStore);
	const fishId = $derived(remote ? remote.scene.fishId : $fishingFishStore);
	const fish = $derived(data && fishId !== null ? (data.fishById.get(fishId) ?? null) : null);
	$effect(() => {
		if (remote && status !== "loading" && status !== "ready") onRemoteLoadFailure?.();
	});
	const hits = $derived(fish && data ? (data.byFish.get(fish.id)?.hits ?? []) : []);
	const openIndex = $derived.by(() => {
		const key = remote ? remote.scene.zoneKey : $fishingOpenZoneStore;
		return data && key !== null ? (data.zones.zones.find((z) => z.key === key)?.i ?? null) : null;
	});

	/** The manifest the map view reads, with the fishing block's credits merged into its own. */
	const manifest = $derived.by<MapManifest | null>(() => {
		const base = $mapDataStore?.manifest;
		if (!base) return null;
		const extra = data?.block.attribution ?? [];
		return { ...base, attribution: [...new Set([...base.attribution, ...extra])] };
	});
	const tileUrl = $derived.by(() => {
		const rev = encodeURIComponent($mapDataStore?.manifest.revision ?? "");
		return (l: string, x: number, y: number) => convertFileSrc(`tiles/${l}/${x}_${y}.webp`, "bdomap") + "?r=" + rev;
	});

	// ---- the map and its highlight
	let engine = $state.raw<RealMapEngine | null>(null);
	let layer = $state.raw<FishingLayer | null>(null);
	/** The zone under a hovered row of the fish card. */
	let hoverZone = $state<number | null>(null);
	let gone = false;

	async function onMapReady(e: RealMapEngine) {
		engine = e;
		// A fit asked for before the map was ready (a cold start) is applied now; applied2d guards a double move.
		catchUp2d();
		const L = (await import("leaflet")).default;
		if (gone || engine !== e || !data) return;
		layer = createFishingLayer(L, e.map, data.zones.zones, data.shapes);
		if (import.meta.env.DEV) {
			// For screenshots and checks in the dev preview only: not part of a production build.
			(window as unknown as { __fishing?: unknown }).__fishing = { engine: e, layer };
		}
	}

	$effect(() => {
		const l = layer;
		if (!l) return;
		l.set({ hits, open: openIndex, hover: hoverZone });
	});

	// ---- 3D: the switch, the engine, the index
	/** The switch shows when the map folder has heights and 3D has not failed this session (shared with Routes). */
	const can3d = $derived(!!$mapDataStore?.manifest.terrain && !$terrain3dFailedStore);
	const show3d = $derived(can3d && (remote ? remote.mode : $fishingMapViewStore) === "3d");
	$effect(() => {
		if (remote?.mode === "3d" && status === "ready" && !can3d) onRemoteModeFailure?.();
	});
	/** The 3D view drew its first frame: the 2D map underneath is hidden (it stays mounted). */
	let engine3d = $state.raw<Map3DEngine | null>(null);
	/** The zone index is on the 3D engine: the highlight can be drawn. */
	let index3dOn = $state(false);

	$effect(() => {
		if (!isDetached) return;
		engine = null;
		layer?.destroy();
		layer = null;
		engine3d = null;
		index3dOn = false;
		hoverLabel = null;
	});

	// The index is fetched as soon as 3D is switched on (not on its first frame); 2D never asks.
	$effect(() => {
		if (show3d && data) void loadZoneIndex();
	});

	/** Small highlighted zones get a ring while they are under a few px on screen (the 2D rule). */
	const rings = $derived.by<MapRing[]>(() => {
		if (!data) return [];
		const zs = data.zones.zones;
		const ring = (i: number, open: boolean): MapRing => {
			const z = zs[i];
			return { x: z.label[0], y: z.label[1], extent: Math.max(z.bbox[2] - z.bbox[0], z.bbox[3] - z.bbox[1]), open };
		};
		const out = hits.filter((h) => h.zone !== openIndex && isHighlightable(zs[h.zone])).map((h) => ring(h.zone, false));
		if (openIndex !== null && isHighlightable(zs[openIndex])) out.push(ring(openIndex, true));
		return out;
	});

	$effect(() => {
		const e = engine3d;
		if (!e || !index3dOn || !data) return;
		// The open zone's amber outline wins on both sides of its border, as in 2D.
		e.setIndexColors(highlightLut(data.zones.zones, { hits, open: openIndex, hover: hoverZone }), openIndex);
		e.setRings(rings);
	});

	async function attachIndex(e: Map3DEngine) {
		const ix = await loadZoneIndex();
		if (gone || engine3d !== e || !ix) return;
		if (!e.setIndexOverlay(ix)) {
			failZoneIndex("the GPU could not take the zone index");
			return;
		}
		index3dOn = true;
	}

	// ---- camera moves: fit a fish, fly to a zone. They go to the map on screen; the other map
	// takes the latest one when it comes back (as Routes replays its latest search move).
	type Move = { rect: ZoneBox; padPx: number };
	let lastMove: Move | null = null;
	let moveSeq = 0;
	let applied2d = 0;
	let applied3d = 0;

	function applyMove(e: { fitRect: RealMapEngine["fitRect"] }, mv: Move) {
		e.fitRect(mv.rect, { padPx: mv.padPx, maxPxPerMapPx: MAX_PX_PER_MAP_PX });
	}

	let lastRemoteMove = 0;
	$effect(() => {
		const move = remote?.scene.move;
		const active = show3d ? engine3d : engine;
		if (!move || !active || move.sequence <= lastRemoteMove) return;
		lastRemoteMove = move.sequence;
		applyMove(active, move);
		onRemoteMoveHandled?.(move.sequence);
	});

	export function getCamera(): SavedView | null {
		return (show3d ? engine3d?.getView() : null) ?? engine?.getView() ?? null;
	}

	function onCamera(view: SavedView) {
		if (remote) {
			if (view.kind === (show3d ? "3d" : "2d")) onRemoteCamera?.(view);
		} else {
			fishingViewStore.update((v) => ({ ...v, [view.kind]: view }));
			detachedMap.rememberInlineCamera("fishing", view);
		}
	}

	function openMapWindow() {
		void detachedMap.open("fishing", show3d ? "3d" : "2d", getCamera());
	}

	function moveTo(rect: ZoneBox, padPx: number) {
		if (isDetached) {
			moveDetachedFishing(rect, padPx);
			return;
		}
		lastMove = { rect, padPx };
		moveSeq++;
		if (show3d) {
			if (engine3d) {
				applyMove(engine3d, lastMove);
				applied3d = moveSeq;
			}
		} else if (engine) {
			applyMove(engine, lastMove);
			applied2d = moveSeq;
		}
	}

	$effect(() => {
		const pending = $pendingFishingMapMove;
		if (remote || isDetached || !pending) return;
		pane = "map";
		moveTo(pending.rect, pending.padPx);
		finishFishingMapMove(pending.sequence);
	});

	function on3dReady(e: Map3DEngine) {
		if (gone) return;
		engine3d = e;
		hoverLabel = null;
		if (import.meta.env.DEV) (window as unknown as { __fishing3d?: unknown }).__fishing3d = e;
		// A move made while 3D was off wins; with no saved 3D camera, the current fish is fitted.
		if (!remote && lastMove && moveSeq > applied3d) {
			applyMove(e, lastMove);
			applied3d = moveSeq;
		} else if (!remote && !get(fishingViewStore)["3d"] && fish && data) {
			const box = unionBox(data.zones.zones, hits.map((h) => h.zone));
			if (box) applyMove(e, { rect: box, padPx: 40 });
		}
		void attachIndex(e);
	}

	/** 3D goes away: its camera is kept for next time. */
	function leave3d() {
		const e = engine3d;
		if (e && !remote) fishingViewStore.update((v) => ({ ...v, "3d": e.getView() }));
		engine3d = null;
		index3dOn = false;
		hoverLabel = null;
	}

	/** Back on 2D: the latest move made in 3D, if the 2D map has not had it. */
	function catchUp2d() {
		if (lastMove && moveSeq > applied2d && engine) {
			applyMove(engine, lastMove);
			applied2d = moveSeq;
		}
	}

	function setMapView(v: BarterMapView) {
		if (v === $fishingMapViewStore) return;
		if (v === "2d") leave3d();
		fishingMapViewStore.set(v);
		if (v === "2d") catchUp2d();
	}

	function on3dFail(reason: string) {
		engine3d = null;
		index3dOn = false;
		hoverLabel = null;
		if (remote) {
			onRemoteModeFailure?.();
			return;
		}
		fishingMapViewStore.set("2d");
		failTerrain3d(reason);
		catchUp2d();
	}

	onDestroy(() => {
		gone = true;
		leave3d();
		layer?.destroy();
		layer = null;
		engine = null;
	});

	/** Fit the map to a fish's zones. */
	function fitFish(id: number) {
		if (!data) return;
		const idx = (data.byFish.get(id)?.hits ?? []).map((h) => h.zone);
		const box = unionBox(data.zones.zones, idx);
		if (box) moveTo(box, 40);
	}

	function onPick(f: FishingFish) {
		fishingFishStore.set(f.id);
		fishingListExpandedStore.set(false);
		hoverZone = null;
		fitFish(f.id);
	}

	/** Clearing removes the highlight and leaves the camera where it is. */
	function onClear() {
		fishingFishStore.set(null);
		fishingListExpandedStore.set(false);
		hoverZone = null;
	}

	function flyTo(zone: number) {
		const z = data?.zones.zones[zone];
		if (z) moveTo(z.bbox, 60);
	}

	// ---- zone click, hover and the zone panel
	/** The open zone, or null when none is open. */
	const openZone = $derived(data && openIndex !== null ? (data.zones.zones[openIndex] ?? null) : null);
	let hoverLabel = $state<{ name: string; coverage: ReturnType<typeof zoneCoverage>; x: number; y: number; w: number; h: number } | null>(null);
	let labelW = $state(0);
	let labelH = $state(0);
	/** Placed with the label's measured size, so a wrapped label flips and clamps for real. */
	const hoverPos = $derived(
		hoverLabel ? placeHoverLabel(hoverLabel.x, hoverLabel.y, hoverLabel.w, hoverLabel.h, labelW, labelH) : null,
	);
	let shellEl: HTMLDialogElement | undefined = $state();

	/** The exact zone at a map point (the spans, never the simplified polygons); water only. */
	function waterAt(pt: { x: number; y: number }) {
		if (!data) return null;
		const i = zoneAt(data.spans, pt.x, pt.y);
		const z = i === null ? undefined : data.zones.zones[i];
		return isHighlightable(z) ? z! : null;
	}

	/** Water opens the zone; land, void and empty map close it. */
	function onMapClick(pt: { x: number; y: number }) {
		const z = waterAt(pt);
		if (remote) {
			onRemoteZone?.(z?.key ?? null);
			return;
		}
		if (z) opener = null;
		fishingOpenZoneStore.set(z ? z.key : null);
	}

	function hoverStyle(p: HoverLabelPos): string {
		return (["top", "bottom", "left", "right"] as const)
			.filter((k) => p[k] !== null)
			.map((k) => `${k}:${p[k]}px`)
			.join(";");
	}

	function onMapHover(pt: { x: number; y: number } | null) {
		const z = pt ? waterAt(pt) : null;
		const e = show3d ? engine3d : engine;
		const c = z && pt && e ? e.containerPoint(pt) : null;
		if (!z || !c) {
			hoverLabel = null;
			return;
		}
		hoverLabel = { name: z.name, coverage: zoneCoverage(z), x: c.x, y: c.y, w: (shellEl ?? viewEl)?.clientWidth ?? 0, h: (shellEl ?? viewEl)?.clientHeight ?? 0 };
	}

	/** The card row that opened the panel; null when the map did. Focus goes back there on close. */
	let opener: HTMLElement | null = null;
	let viewEl: HTMLDivElement | undefined = $state();

	function closeZone() {
		const wasOpen = $fishingOpenZoneStore !== null;
		fishingOpenZoneStore.set(null);
		if (!wasOpen) return;
		const target = opener?.isConnected ? opener : (viewEl?.querySelector("input[data-app-search]") as HTMLElement | null);
		opener = null;
		// After the panel is gone, so focus is not on a removed button when it moves.
		void tick().then(() => target?.focus());
	}

	/** A card row opens its zone and goes there. */
	function openFromCard(zone: number) {
		const a = document.activeElement;
		opener = a instanceof HTMLElement && viewEl?.contains(a) ? a : null;
		const z = data?.zones.zones[zone];
		if (z) fishingOpenZoneStore.set(z.key);
		flyTo(zone);
	}

	/** A fish link in the panel picks that fish, and the open zone stays where the user is looking. */
	function pickFromPanel(id: number) {
		const f = data?.fishById.get(id);
		if (!f) return;
		fishingSearchStore.set(f.en);
		fishingFishStore.set(id);
		fishingListExpandedStore.set(false);
		hoverZone = null;
	}

	function onKeyDown(e: KeyboardEvent) {
		if (remote || !showingMap || e.key !== "Escape" || e.defaultPrevented || openIndex === null) return;
		e.preventDefault();
		closeZone();
	}
</script>

{#snippet mapCanvas()}
	{#if data && manifest && !isDetached}
		<!-- The 2D map stays mounted under 3D: shown while 3D loads, back at once if 3D fails. -->
		<div class="map-layer" class:covered={show3d && engine3d !== null}>
			<RealMapView
				{onMapClick}
				{onMapHover}
				markers={[]}
				route={[]}
				command={null}
				onSelect={() => {}}
				onPaneClick={() => {}}
				{manifest}
				{tileUrl}
				home={data.zones.extent}
				startView={remote ? (remote.camera?.kind === "2d" ? remote.camera : null) : $fishingViewStore["2d"]}
				{onCamera}
				onReady={onMapReady}
				onFail={onRemoteLoadFailure}
			/>
		</div>
		{#if show3d}
			<RealMap3DView
				{onMapClick}
				{onMapHover}
				markers={[]}
				route={[]}
				command={null}
				onSelect={() => {}}
				onPaneClick={() => {}}
				{manifest}
				{tileUrl}
				fileUrl={mapFileUrl}
				home={data.zones.extent}
				startView={remote ? (remote.camera?.kind === "3d" ? remote.camera : null) : $fishingViewStore["3d"]}
				{onCamera}
				onReady={on3dReady}
				onFail={on3dFail}
			/>
		{/if}
		{#if !fish && !openZone}
			<p class="map-hint">{m.fishing_pick_hint()}</p>
		{/if}
		{#if hoverLabel && hoverPos}
			<span
				class="hover-label"
				bind:clientWidth={labelW}
				bind:clientHeight={labelH}
				style={hoverStyle(hoverPos)}
			>
				{hoverLabel.name}
				{#if hoverLabel.coverage === "seen"}
					<br />{m.fishing_panel_seen_hint()}
				{:else if hoverLabel.coverage === "none"}
					<br />{m.fishing_hover_no_data()}
				{/if}
			</span>
		{/if}
	{/if}
{/snippet}

<svelte:window onkeydown={onKeyDown} />

<div class="fishing-view" class:remote={!!remote} bind:clientWidth={width} bind:this={viewEl}>
	{#if !remote}
		<ChipGroup look="track" label={m.nav_fishing()} value={pane}
			items={[
				{ id: "map", label: m.manual_session_map() },
				{ id: "session", label: m.manual_session_session() },
				{ id: "history", label: m.manual_session_history() },
			]}
			onSelect={(id) => { if (id === "map" || id === "session" || id === "history") pane = id; }} />
	{/if}
	<div class="fishing-content">
		<div class="map-pane" class:covered={!showingMap} inert={!showingMap}>
			{#if status === "loading"}
				<p class="state-msg">{m.fishing_loading()}</p>
			{:else if status === "no-map"}
				<div class="empty paper-card" role="status">
					<p class="empty-title">{m.fishing_empty_no_map()}</p>
				</div>
			{:else if status === "no-fishing"}
				<div class="empty paper-card" role="status">
					<p class="empty-title">{m.fishing_empty_no_fishing()}</p>
					<code class="empty-cmd">node scripts/build_barter_map.mjs --fishing-only</code>
				</div>
			{:else if status === "broken" || !data || !manifest}
				<div class="empty paper-card" role="status">
					<p class="empty-title">{m.fishing_empty_broken()}</p>
				</div>
			{:else if remote}
				{@render mapCanvas()}
			{:else}
				<FishSearch {data} {onPick} {onClear} />
				{#if fish}
					<FishCard {fish} {data} {narrow} onHover={(z) => (hoverZone = z)} onZoneClick={openFromCard} />
				{/if}
				<div class="map-shell" class:detached={isDetached}>
					<ExpandableMap bind:element={shellEl} detached={isDetached}
						popOut={openMapWindow} showMap={detachedMap.focus} dockMap={detachedMap.dock}>
						{#snippet controls()}
							{#if can3d}
								<div class="view-switch">
									<ChipGroup
										look="track"
										label={m.bartering_map_view_label()}
										items={[
											{ id: "2d", label: m.bartering_map_view_2d() },
											{ id: "3d", label: m.bartering_map_view_3d() },
										]}
										value={show3d ? "3d" : "2d"}
										onSelect={(id) => setMapView(id as BarterMapView)}
									/>
								</div>
							{/if}
						{/snippet}
						{@render mapCanvas()}
						{#if openZone}
							<div class="panel-slot">
								<ZonePanel zone={openZone} {data} selectedFish={$fishingFishStore} onClose={closeZone} onPickFish={pickFromPanel} />
							</div>
						{/if}
					</ExpandableMap>
				</div>
			{/if}
		</div>
		{#if !remote && pane !== "map"}
			<section class="manual-pane paper-card" aria-label={m.nav_fishing()}>
				<ManualSessions activity="fishing" mode={pane} onSelect={(mode) => { pane = mode; }} />
			</section>
		{/if}
	</div>
</div>

<style>
	.fishing-view {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		gap: 8px;
		height: 100%;
		min-height: 0;
	}
	.fishing-view.remote { position: relative; }
	.fishing-content { position: relative; min-height: 0; flex: 1; }
	.map-pane { display: flex; flex-direction: column; gap: 8px; height: 100%; }
	/* Preserve the map box size and camera while recording or viewing history. */
	.map-pane.covered { visibility: hidden; }
	.manual-pane { position: absolute; inset: 0; overflow: auto; padding: 12px; }
	.map-shell.detached { min-height: 0; }
	.detached .panel-slot {
		position: static;
		width: auto;
		padding: 0 8px 8px;
		overflow: auto;
	}
	.state-msg {
		margin: 0;
		padding: 16px;
		text-align: center;
		color: var(--ink-muted);
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.empty {
		margin: auto;
		max-width: 460px;
		padding: 16px 20px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		text-align: center;
	}
	.empty-title {
		margin: 0;
		color: var(--on-surface);
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.empty-cmd {
		align-self: center;
		padding: 2px 8px;
		border-radius: 4px;
		background: var(--surface-container);
		color: var(--on-surface);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		word-break: break-all;
	}
	.map-shell {
		position: relative;
		flex: 1;
		min-height: 200px;
		background: var(--surface-lowest);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 25%, transparent);
		overflow: hidden;
	}
	/* The 2D map's box, so the 3D view can cover it; hidden (not unmounted) once 3D has drawn. */
	.map-layer {
		position: absolute;
		inset: 0;
	}
	.map-layer.covered {
		visibility: hidden;
	}
	/* Top left, as on Routes: the zone panel opens on the right, the credit sits bottom left. */
	.view-switch {
		border-radius: 10px;
		box-shadow: 0 1px 3px color-mix(in oklab, var(--outline-variant) 60%, transparent);
	}
	/* The zone's name by the cursor; never in the way of a click. */
	.hover-label {
		position: absolute;
		z-index: 8;
		max-width: 60%;
		overflow-wrap: anywhere;
		padding: 2px 8px;
		border-radius: 4px;
		background: var(--surface-lowest);
		color: var(--on-surface);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		pointer-events: none;
		box-shadow: 0 1px 3px color-mix(in oklab, var(--outline-variant) 60%, transparent);
	}
	/* Over the map's right edge, so the map keeps the whole shell; the whole width on a narrow window. */
	.panel-slot {
		position: absolute;
		z-index: 9;
		top: 48px;
		right: 8px;
		bottom: 24px;
		width: min(320px, calc(100% - 16px));
		display: flex;
		flex-direction: column;
		justify-content: flex-start;
		pointer-events: none;
	}
	.panel-slot > :global(*) {
		pointer-events: auto;
	}

	/* Top left, small, never in the way of a click. */
	.map-hint {
		position: absolute;
		top: 48px;
		left: 8px;
		z-index: 6;
		margin: 0;
		padding: 3px 8px;
		border-radius: 4px;
		background: var(--surface-lowest);
		color: var(--ink-muted);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		pointer-events: none;
		box-shadow: 0 1px 3px color-mix(in oklab, var(--outline-variant) 60%, transparent);
	}
	@container map (width < 480px) {
		.panel-slot {
			left: 8px;
			width: auto;
		}
	}
</style>
