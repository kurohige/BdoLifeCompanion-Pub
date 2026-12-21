<script lang="ts" module>
	/** The type lives in the models (the map seam); re-exported so existing imports keep working. */
	export type { MapCommand } from "$lib/models/world-map";
</script>

<script lang="ts">
	// Lives inside <SvelteFlow>: refits the map when its container changes size
	// (window resize, zoom change, a sidebar toggling), debounced, and runs the moves the
	// island search asks for.
	//
	// After the user jumped to a region or an island, a resize no longer refits (it would throw
	// the place away); picking "All" in the search, or a fresh page, brings the refit back.
	import { untrack } from "svelte";
	import { useSvelteFlow } from "@xyflow/svelte";
	import type { MapCommand } from "$lib/models/world-map";

	let { target, command = null, onCommandHandled, keepView = false }: { target: HTMLElement | undefined; command?: MapCommand | null; onCommandHandled?: (sequence: number) => void; keepView?: boolean } = $props();

	const { fitView, setCenter, getZoom, getInternalNode } = useSvelteFlow();

	/** True from a jump to a region or an island until the next "All". Plain, not reactive. */
	let jumped = untrack(() => keepView);
	let lastSeq = 0;

	$effect(() => {
		const c = command;
		if (!c || c.seq === lastSeq) return;
		lastSeq = c.seq;
		if (c.kind === "all") {
			jumped = false;
			fitView({ duration: 300 });
		} else if (c.kind === "region") {
			jumped = true;
			fitView({ nodes: c.ids.map((id) => ({ id })), padding: 0.25, maxZoom: 1.2, duration: 300 });
		} else {
			jumped = true;
			// Readable: at least 1:1, and keep a closer zoom the user already chose.
			const zoom = Math.max(getZoom(), 1);
			// The popover covers the top right: put the island that many screen pixels left of
			// the centre, so the flow point shown at the centre is that far to its right.
			// A node's position is its top-left corner; the dot sits at the top middle.
			const w = getInternalNode(c.id)?.measured.width ?? 0;
			setCenter(c.x + w / 2 + c.shiftPx / zoom, c.y + 6, { zoom, duration: 300 });
		}
		onCommandHandled?.(c.seq);
	});

	// An effect, not onMount: the parent's bind:this lands after this child mounts,
	// so `target` is still undefined on the first run.
	$effect(() => {
		if (!target) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let first = true;
		const ro = new ResizeObserver(() => {
			// The first callback fires on observe(); the flow's own initial fitView covers it.
			if (first) {
				first = false;
				return;
			}
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (!jumped) fitView({ duration: 0 });
			}, 150);
		});
		ro.observe(target);
		return () => {
			clearTimeout(timer);
			ro.disconnect();
		};
	});
</script>
