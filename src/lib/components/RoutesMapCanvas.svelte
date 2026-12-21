<script lang="ts">
	import { mapDataStore, url as mapFileUrl } from "$lib/stores/barter-map";
	import type { MapViewProps } from "$lib/models/world-map";
	import type { Camera, MapMode } from "$lib/models/detached-map";
	import RealMapView from "./RealMapView.svelte";
	import RealMap3DView from "./RealMap3DView.svelte";
	import SketchMapView from "./SketchMapView.svelte";
	import type { RealMapEngine } from "./real-map-engine.svelte";
	import type { Map3DEngine } from "./real-map-3d-engine.svelte";

	let { mode, cameras, onCamera, onFail, onLoadFailure, ...props }: MapViewProps & {
		mode: MapMode;
		cameras?: Partial<Record<Camera["kind"], Camera>>;
		onCamera?: (view: Camera) => void;
		onFail: (reason: string) => void;
		onLoadFailure?: () => void;
	} = $props();

	let map2d: RealMapEngine | null = null;
	let map3d = $state.raw<Map3DEngine | null>(null);
	let sketch = $state<SketchMapView>();
	const tileUrl = (level: string, x: number, y: number) => mapFileUrl(`tiles/${level}/${x}_${y}.webp`, $mapDataStore?.manifest.revision);
	$effect(() => { if (mode === "2d") map3d = null; });

	export function getCamera(): Camera | null {
		return (mode === "3d" ? map3d?.getView() : null) ?? map2d?.getView() ?? sketch?.getCamera() ?? null;
	}
</script>

{#if $mapDataStore}
	<div class="map-layer" class:covered={mode === "3d" && map3d !== null}>
		<RealMapView
			{...props}
			command={mode === "3d" ? null : props.command}
			manifest={$mapDataStore.manifest}
			{tileUrl}
			startView={cameras?.["2d"]?.kind === "2d" ? cameras["2d"] : null}
			onReady={(engine) => (map2d = engine)}
			onFail={onLoadFailure}
			{onCamera}
		/>
	</div>
	{#if mode === "3d"}
		<RealMap3DView
			{...props}
			manifest={$mapDataStore.manifest}
			{tileUrl}
			fileUrl={mapFileUrl}
			startView={cameras?.["3d"]?.kind === "3d" ? cameras["3d"] : null}
			onReady={(engine) => (map3d = engine)}
			{onCamera}
			{onFail}
		/>
	{/if}
{:else}
	<SketchMapView
		{...props}
		bind:this={sketch}
		startView={cameras?.sketch?.kind === "sketch" ? cameras.sketch : null}
		{onCamera}
	/>
{/if}

<style>
	.map-layer { position: absolute; inset: 0; }
	.covered { visibility: hidden; }
</style>
