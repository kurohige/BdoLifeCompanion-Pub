<script lang="ts">
	import { Handle, Position } from "@xyflow/svelte";
	import IslandNode, { type IslandNodeData } from "./IslandNode.svelte";

	let { data }: { data: IslandNodeData } = $props();
</script>

<div class="sketch-island">
	<IslandNode {data} />
	<!-- XYFlow measures these endpoints to draw edges through the center of the island dot. -->
	<Handle type="source" position={Position.Right} isConnectable={false} aria-hidden="true" />
	<Handle type="target" position={Position.Left} isConnectable={false} aria-hidden="true" />
</div>

<style>
	.sketch-island {
		position: relative;
		width: max-content;
	}
	.sketch-island :global(.svelte-flow__handle) {
		top: 50%;
		right: auto;
		bottom: auto;
		left: 50%;
		width: 1px;
		height: 1px;
		min-width: 0;
		min-height: 0;
		border: 0;
		transform: translate(-50%, -50%);
		visibility: hidden;
		pointer-events: none;
	}
</style>
