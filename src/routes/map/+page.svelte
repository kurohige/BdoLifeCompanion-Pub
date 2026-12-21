<script lang="ts">
	import { onMount } from "svelte";
	import ErrorGuard from "$lib/components/ErrorGuard.svelte";
	import RoutesMapCanvas from "$lib/components/RoutesMapCanvas.svelte";
	import RoutePlanControls from "$lib/components/RoutePlanControls.svelte";
	import FishingView from "$lib/components/FishingView.svelte";
	import { Button, ChipGroup } from "$lib/components/ui";
	import { connectDetachedMap } from "$lib/services/detached-map-child";
	import { mountWindowTheme } from "$lib/services/theme";
	import { loadMapData, mapDataStore } from "$lib/stores/barter-map";
	import { setCurrentLocale } from "$lib/i18n/locale.svelte";
	import { plannedMapMarkers } from "$lib/utils/route-draft";
	import type { Snapshot } from "$lib/models/detached-map";
	import { m } from "$lib/paraglide/messages";

	let child = $state.raw<ReturnType<typeof connectDetachedMap>>();
	let snapshot = $state.raw<Snapshot | null>(null);
	let routeCanvas = $state<RoutesMapCanvas>();
	let fishingCanvas = $state<FishingView>();
	let mapsChecked = $state(false);
	let terrainFailed = $state(false);
	const can3d = $derived(!!$mapDataStore?.manifest.terrain && !terrainFailed);

	onMount(() => {
		const theme = mountWindowTheme();
		const connection = connectDetachedMap(new URLSearchParams(location.search).get("boot") ?? "", setCurrentLocale, theme.setPreference);
		child = connection;
		const unsubscribe = connection.scene.subscribe((value) => (snapshot = value));
		connection.setCameraReader(getCamera);
		void connection.start().catch((error: unknown) => {
			connection.dispose();
			console.error("Detached map setup failed:", error);
		});
		void loadMapData().then(() => (mapsChecked = true));
		return () => {
			unsubscribe();
			connection.dispose();
			theme.dispose();
		};
	});

	function getCamera() {
		return snapshot?.scene.kind === "routes" ? routeCanvas?.getCamera() ?? null : fishingCanvas?.getCamera() ?? null;
	}

	function modeFailed() {
		if (terrainFailed) return;
		terrainFailed = true;
		void child?.terrainFailed();
	}

	$effect(() => {
		if (mapsChecked && snapshot?.mode === "3d" && !can3d) modeFailed();
	});

	function changeMode(mode: string) {
		const next = mode === "3d" ? "3d" : "2d";
		if (!snapshot || snapshot.mode === next) return;
		const camera = getCamera();
		if (camera) void child?.reportCamera(camera);
		void child?.mode(next);
	}
</script>

<ErrorGuard>
	<main class="map-window">
		<div class="map-window-toolbar">
			<Button size="sm" onclick={() => child?.requestDock()}>{m.map_dock()}</Button>
			{#if snapshot && can3d}
				<ChipGroup label={m.bartering_map_view_label()} look="track" value={snapshot.mode}
					items={[{ id: "2d", label: m.bartering_map_view_2d() }, { id: "3d", label: m.bartering_map_view_3d() }]}
					onSelect={changeMode} />
			{/if}
		</div>
		{#if snapshot && mapsChecked && child}
			{@const client = child}
			{@const { scene, camera, mode } = snapshot}
			{#key snapshot.session}
				{#if scene.kind === "routes"}
					<div class="map-window-plan">
						<RoutePlanControls mode={scene.routeMode} draft={scene.draft} markers={scene.markers}
							setMode={(mode) => void client.ordered({ type: "route-mode", mode })}
							undo={() => void client.ordered({ type: "route-undo" })}
							clear={() => void client.ordered({ type: "route-clear", confirmed: true })} />
					</div>
					<div class="map-window-canvas">
						<RoutesMapCanvas bind:this={routeCanvas}
							mode={can3d ? mode : "2d"}
							cameras={camera ? { [camera.kind]: camera } : {}}
							markers={plannedMapMarkers(scene.markers, scene.draft)} route={scene.route} planned={scene.draft}
							command={scene.command} onCommandHandled={client.commandHandled}
							onSelect={(id) => void client.ordered({ type: "island", id, intent: client.routeIntent() })}
							onPaneClick={() => { if (client.routeIntent() === "trade") void client.ordered({ type: "island", id: null, intent: "trade" }); }}
							onFail={modeFailed} onLoadFailure={client.fail}
							onCamera={(view) => { if (view.kind === mode || (view.kind === "sketch" && mode === "2d")) void client.reportCamera(view); }} />
					</div>
				{:else}
					<div class="map-window-canvas">
						<FishingView bind:this={fishingCanvas} remote={{ scene, mode, camera }}
							onRemoteZone={(key) => void client.ordered({ type: "zone", key })}
							onRemoteCamera={client.reportCamera} onRemoteModeFailure={modeFailed}
							onRemoteLoadFailure={client.fail} onRemoteMoveHandled={client.fishingMoveHandled} />
					</div>
				{/if}
			{/key}
		{/if}
	</main>
</ErrorGuard>

<style>
	.map-window { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; background: var(--surface-lowest); }
	.map-window-toolbar, .map-window-plan { padding: 6px 8px; }
	.map-window-toolbar { display: flex; align-items: center; gap: 8px; }
	.map-window-canvas { position: relative; flex: 1; min-height: 0; overflow: hidden; }
</style>
