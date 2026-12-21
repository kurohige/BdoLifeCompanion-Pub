<script lang="ts">
	// The sketch map: the SvelteFlow block that used to live in RoutesView, moved as is behind the
	// MapViewProps contract (docs/BARTER_REAL_MAP_DESIGN.md, "The seam"). RoutesView builds the
	// markers; this component only draws them. The real-map view takes the same props.
	import {
		SvelteFlow,
		SvelteFlowProvider,
		Background,
		type Node,
		type Edge,
		type NodeTypes,
	} from "@xyflow/svelte";
	import "@xyflow/svelte/dist/style.css";

	import type { IslandNodeData } from "./IslandNode.svelte";
	import SketchIslandNode from "./SketchIslandNode.svelte";
	import RouteMapFitter from "./RouteMapFitter.svelte";
	import { routeLegs } from "$lib/utils/route-draft";
	import type { Camera } from "$lib/models/detached-map";
	import { untrack } from "svelte";
	import type { MapViewProps } from "$lib/models/world-map";

	let { markers, route, planned = [], command, onCommandHandled, onSelect, onPaneClick, startView, onCamera }: MapViewProps & {
		startView?: Extract<Camera, { kind: "sketch" }> | null;
		onCamera?: (camera: Extract<Camera, { kind: "sketch" }>) => void;
	} = $props();
	const initial = untrack(() => startView);
	let ready = $state(!initial);
	let width = $state(0);
	let height = $state(0);
	let viewport = $state({ x: 0, y: 0, zoom: 1 });
	$effect(() => {
		if (!ready && width && height && initial) {
			viewport = { x: width / 2 - initial.x * initial.zoom, y: height / 2 - initial.y * initial.zoom, zoom: initial.zoom };
			ready = true;
		}
	});

	export function getCamera(): Extract<Camera, { kind: "sketch" }> | null {
		if (!ready || !width || !height) return null;
		const { x, y, zoom } = viewport;
		return { kind: "sketch", x: (width / 2 - x) / zoom, y: (height / 2 - y) / zoom, zoom };
	}

	let nodes = $state<Node[]>([]);
	let edges = $state<Edge[]>([]);
	/** The fitter watches this box for size changes (it fills the map shell, like the flow did). */
	let shell: HTMLDivElement | undefined = $state();

	const nodeTypes: NodeTypes = { island: SketchIslandNode as never };

	// Sync the markers into the SvelteFlow nodes/edges arrays.
	// zIndex tier — labels live below the dot, so nodes with visible labels need to win
	// the cross-node stacking battle (xyflow renders nodes as DOM siblings; default
	// z-index draws them in DOM order, which is why visited labels were randomly
	// landing under adjacent dots).
	$effect(() => {
		nodes = markers.map((n) => {
			const data: IslandNodeData = {
				name: n.name,
				tier: n.tier,
				region: n.region,
				count: n.count,
				isLast: n.isLast,
				isOpen: n.isOpen,
				isCustom: n.isCustom,
				planVisits: n.planVisits,
				onSelect: () => onSelect(n.id),
			};
			return {
				id: n.id,
				type: "island",
				position: { x: n.x, y: n.y },
				data: data as unknown as Record<string, unknown>,
				draggable: false,
				selectable: false,
				connectable: false,
				zIndex: n.isOpen ? 200 : n.isLast ? 150 : n.count > 0 ? 100 : 1,
			};
		});

		edges = [
			...routeLegs(route, "recorded").map((leg): Edge => ({
				...leg, type: "straight",
				style: "stroke: var(--sketch-route, #654839); stroke-width: 2; stroke-dasharray: 4 4;",
			})),
			...routeLegs(planned, "planned").map((leg): Edge => ({
				...leg, type: "straight",
				style: "stroke: var(--sketch-plan, #006775); stroke-width: 2.5; stroke-dasharray: 9 4 2 4;",
			})),
		];
	});
</script>

<div class="sketch-map" bind:this={shell} bind:clientWidth={width} bind:clientHeight={height}>
	{#if ready}
		<!-- Islands and lines are no Tab stops (there are 90): the search box above is the keyboard way in. -->
		<SvelteFlowProvider>
			<SvelteFlow
				bind:nodes
				bind:edges
				{nodeTypes}
				fitView={!initial}
				bind:viewport
				onmoveend={() => { const camera = getCamera(); if (camera) onCamera?.(camera); }}
				minZoom={0.12}
				maxZoom={4}
				panOnDrag
				zoomOnScroll
				nodesDraggable={false}
				nodesConnectable={false}
				nodesFocusable={false}
				edgesFocusable={false}
				selectionOnDrag={false}
				proOptions={{ hideAttribution: true }}
				onpaneclick={onPaneClick}
			>
				<Background gap={40} />
				<RouteMapFitter target={shell} {command} {onCommandHandled} keepView={!!initial} />
			</SvelteFlow>
		</SvelteFlowProvider>
	{/if}
</div>

<style>
	/* Fills the map shell exactly as the flow's own 100% box did. */
	.sketch-map {
		position: absolute;
		inset: 0;
	}
	.sketch-map :global(.svelte-flow) {
		background: transparent;
	}
	/* Elevate hovered node above its neighbors so the hover label is never clipped
	   by an adjacent dot. Per-node zIndex (set in the $effect above) handles the
	   visited / open / last cases; this catches hover on unvisited nodes. */
	.sketch-map :global(.svelte-flow__node:hover) {
		z-index: 300 !important;
	}
</style>
