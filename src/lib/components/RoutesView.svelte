<script lang="ts">
	import { onMount, onDestroy } from "svelte";
	import { fade } from "svelte/transition";
	import {
		SvelteFlow,
		SvelteFlowProvider,
		Background,
		ViewportPortal,
		type Node,
		type Edge,
		type NodeTypes,
	} from "@xyflow/svelte";
	import "@xyflow/svelte/dist/style.css";

	import {
		islandsDataStore,
		barterMapLayoutStore,
		currentRouteStore,
		routeTickStore,
		startRouteTicker,
		stopRouteTicker,
		pauseRoute,
		resumeRoute,
		elapsedSeconds,
		removeTrade,
		setTradeQty,
		clearRoute,
		refillParley,
		totalParleySpent,
		PARLEY_MAX_DEFAULT,
		finalizeRoute,
		routeOpenNodeStore,
		showToast,
	} from "$lib/stores";
	import IslandNode, { type IslandNodeData } from "./IslandNode.svelte";
	import RouteTradePopover from "./RouteTradePopover.svelte";
	import RouteMapFitter, { type MapCommand } from "./RouteMapFitter.svelte";
	import TierBadge from "./ui/TierBadge.svelte";
	import QuantityInput from "./ui/QuantityInput.svelte";
	import { Button, ConfirmPanel } from "./ui";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { formatNumber } from "$lib/utils/format";
	import { REGION_LABELS, type IslandNode as IslandNodeType, type IslandRegion } from "$lib/models/bartering";
	import { islandListRows, popoverShiftPx, type IslandListRow } from "$lib/services/barter-island-search";
	import { goalListKey, goalListTyped } from "$lib/services/goal-search";
	import { m } from "$lib/paraglide/messages";
	import { islandsText } from "$lib/utils/count-labels";

	// ==================== Map state ====================

	let nodes = $state<Node[]>([]);
	let edges = $state<Edge[]>([]);

	const nodeTypes: NodeTypes = { island: IslandNode as never };

	let effectiveNodes = $derived.by(() => {
		const data = $islandsDataStore;
		const layout = $barterMapLayoutStore;
		if (!data) return [];
		const shipped = data.nodes.map((n) => {
			const o = layout.positionOverrides[n.id];
			return o ? { ...n, x: o.x, y: o.y } : n;
		});
		const custom = layout.customNodes.map((c) => ({ ...c }));
		return [...shipped, ...custom];
	});

	let nodeById = $derived.by(() => {
		const m = new Map<string, IslandNodeType>();
		for (const n of effectiveNodes) m.set(n.id, n);
		return m;
	});

	let counts = $derived.by(() => {
		const c: Record<string, number> = {};
		const session = $currentRouteStore;
		if (!session) return c;
		for (const t of session.trades) c[t.nodeId] = (c[t.nodeId] ?? 0) + t.qty;
		return c;
	});

	let visitOrder = $derived.by(() => {
		const out: string[] = [];
		const session = $currentRouteStore;
		if (!session) return out;
		for (const t of session.trades) {
			if (out.at(-1) !== t.nodeId) out.push(t.nodeId);
		}
		return out;
	});

	let lastNodeId = $derived(visitOrder.at(-1) ?? null);

	// Sync the derived data into the SvelteFlow nodes/edges arrays.
	// zIndex tier — labels live below the dot, so nodes with visible labels need to win
	// the cross-node stacking battle (xyflow renders nodes as DOM siblings; default
	// z-index draws them in DOM order, which is why visited labels were randomly
	// landing under adjacent dots).
	$effect(() => {
		nodes = effectiveNodes.map((n) => {
			const count = counts[n.id] ?? 0;
			const isOpen = $routeOpenNodeStore === n.id;
			const isLast = lastNodeId === n.id;
			const data: IslandNodeData = {
				name: n.name,
				tier: n.tier,
				region: n.region,
				count,
				isLast,
				isOpen,
				isCustom: "custom" in n && (n as { custom?: boolean }).custom === true,
				onSelect: () => routeOpenNodeStore.set(n.id),
			};
			return {
				id: n.id,
				type: "island",
				position: { x: n.x, y: n.y },
				data: data as unknown as Record<string, unknown>,
				draggable: false,
				selectable: false,
				connectable: false,
				zIndex: isOpen ? 200 : isLast ? 150 : count > 0 ? 100 : 1,
			};
		});

		const newEdges: Edge[] = [];
		for (let i = 1; i < visitOrder.length; i++) {
			const a = visitOrder[i - 1];
			const b = visitOrder[i];
			newEdges.push({
				id: `${a}->${b}`,
				source: a,
				target: b,
				animated: false,
				style: "stroke: var(--secondary-container); stroke-width: 1.5; stroke-dasharray: 4 4; opacity: 0.7;",
				type: "straight",
			});
		}
		edges = newEdges;
	});

	// ==================== Timer ====================

	onMount(() => {
		startRouteTicker();
	});
	onDestroy(() => {
		stopRouteTicker();
	});

	let timerSeconds = $derived(
		$currentRouteStore ? elapsedSeconds($currentRouteStore, $routeTickStore) : 0
	);
	let isRunning = $derived(!!$currentRouteStore && $currentRouteStore.pausedAt === null);
	let mapShell: HTMLDivElement | undefined = $state();

	function fmtTime(s: number): string {
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const sec = s % 60;
		return h > 0
			? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
			: `${m}:${String(sec).padStart(2, "0")}`;
	}

	let totalSilver = $derived.by(() => {
		const s = $currentRouteStore;
		if (!s) return 0;
		return s.trades.reduce((a, t) => a + t.silverPerUnit * t.qty, 0);
	});

	let silverPerHr = $derived.by(() => {
		if (timerSeconds <= 0) return 0;
		return Math.round((totalSilver / timerSeconds) * 3600);
	});

	function toggleRunning() {
		if (!$currentRouteStore) return;
		if (isRunning) pauseRoute();
		else resumeRoute();
	}

	function onReset() {
		if (!$currentRouteStore || $currentRouteStore.trades.length === 0) {
			clearRoute();
			return;
		}
		// Whole route = bulk: ask in an in-app panel (shown between the timer strip and the map).
		resetOpen = true;
	}
	let resetOpen = $state(false);
	function confirmReset() {
		resetOpen = false;
		clearRoute();
	}

	async function onLogRoute() {
		const log = await finalizeRoute();
		if (log) routeOpenNodeStore.set(null);
	}

	// ==================== Parley ====================

	let parleyTotalSpent = $derived(
		$currentRouteStore ? totalParleySpent($currentRouteStore) : 0
	);
	let parleyMax = $derived($currentRouteStore?.parleyMax ?? PARLEY_MAX_DEFAULT);
	let parleyRefilled = $derived($currentRouteStore?.parleyRefilled ?? 0);
	let parleyRem = $derived(
		Math.max(0, Math.min(parleyMax, parleyMax + parleyRefilled - parleyTotalSpent))
	);
	let parleyPct = $derived(parleyMax > 0 ? Math.round((parleyRem / parleyMax) * 100) : 0);

	let refillOpen = $state(false);
	let refillText = $state("250000");
	const refillAmount = $derived(Number(refillText || 0));

	function onRefill() {
		const result = refillParley(refillAmount);
		const applied = (result.applied / 1000).toFixed(0);
		const capped = (result.capped / 1000).toFixed(0);
		if (result.applied <= 0 && result.capped > 0) {
			showToast(m.bartering_routes_toast_cap(), "info");
		} else if (result.capped > 0) {
			showToast(m.bartering_routes_toast_capped({ applied, capped }), "info");
		} else {
			showToast(m.bartering_routes_toast_added({ applied }), "success");
		}
		refillOpen = false;
	}

	// ==================== Popover ====================

	let openNode = $derived.by(() => {
		const id = $routeOpenNodeStore;
		if (!id) return null;
		return nodeById.get(id) ?? null;
	});

	function closePopover() {
		routeOpenNodeStore.set(null);
	}

	// Close popover on Esc
	function onWindowKeyDown(e: KeyboardEvent) {
		if (e.key === "Escape" && $routeOpenNodeStore) closePopover();
	}
	onMount(() => {
		window.addEventListener("keydown", onWindowKeyDown);
	});
	onDestroy(() => {
		window.removeEventListener("keydown", onWindowKeyDown);
	});

	// ==================== Island search ====================

	const REGION_ORDER = Object.keys(REGION_LABELS) as IslandRegion[];
	let searchText = $state("");
	let listOpen = $state(false);
	let listIndex = $state(0);
	let searchEl = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLDivElement | null>(null);
	let mapCommand = $state<MapCommand | null>(null);
	let cmdSeq = 0;
	let popoverFocusSeq = $state(0);
	let blurTimer: ReturnType<typeof setTimeout> | undefined;

	let searchRows = $derived(
		islandListRows(effectiveNodes, searchText, REGION_ORDER, (r) => REGION_LABELS[r])
	);
	let activeIdx = $derived(Math.min(listIndex, Math.max(searchRows.length - 1, 0)));

	// Keep the keyboard highlight in view.
	$effect(() => {
		const idx = activeIdx;
		if (!listOpen || !listEl) return;
		requestAnimationFrame(() => {
			(listEl?.querySelector(`[data-idx="${idx}"]`) as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
		});
	});

	function pickRow(row: IslandListRow) {
		if (row.kind === "all") {
			mapCommand = { seq: ++cmdSeq, kind: "all" };
		} else if (row.kind === "region") {
			const ids = effectiveNodes.filter((n) => n.region === row.region).map((n) => n.id);
			mapCommand = { seq: ++cmdSeq, kind: "region", ids };
		} else {
			mapCommand = {
				seq: ++cmdSeq,
				kind: "island",
				id: row.node.id,
				x: row.node.x,
				y: row.node.y,
				shiftPx: popoverShiftPx(mapShell?.clientWidth ?? 0),
			};
			// Same island already open: the keyed popover is not rebuilt, so ask it for focus.
			if ($routeOpenNodeStore === row.node.id) popoverFocusSeq++;
			routeOpenNodeStore.set(row.node.id);
		}
		searchText = "";
		listIndex = 0;
		listOpen = false;
	}

	function onSearchKeyDown(e: KeyboardEvent) {
		// A held Enter picks once, not again on whatever the list shows next.
		if (e.key === "Enter" && e.repeat) {
			e.preventDefault();
			return;
		}
		if (e.key === "Escape" && listOpen) {
			// Closes the list only: the window handler must not also close the popover.
			e.preventDefault();
			e.stopPropagation();
			listOpen = false;
			return;
		}
		const hit = goalListKey({ open: listOpen, index: activeIdx }, e.key, searchRows.length);
		if (!hit) return;
		e.preventDefault();
		listOpen = hit.state.open;
		listIndex = hit.state.index;
		const row = hit.pick === undefined ? undefined : searchRows[hit.pick];
		if (row) pickRow(row);
	}

	/** A trade was added from the popover: back to the search box, empty, ready for the next island. */
	function onTradeAdded() {
		searchText = "";
		listIndex = 0;
		searchEl?.focus();
	}

	// ==================== Ledger ====================

	let trades = $derived($currentRouteStore?.trades ?? []);
	let reversedTrades = $derived([...trades].reverse());

	// Svelte transitions do not follow the system's animation setting by themselves.
	const rowFadeMs =
		typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200;
</script>

<div class="routes-view">
	<!-- Timer strip -->
	<div class="timer-strip paper-card">
		<button
			type="button"
			class="play-btn"
			class:running={isRunning}
			onclick={toggleRunning}
			disabled={!$currentRouteStore}
			aria-label={isRunning ? m.bartering_routes_timer_pause() : m.bartering_routes_timer_resume()}
		>
			<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
				{#if isRunning}
					<rect x="2" y="1.5" width="3" height="9" rx="0.5" />
					<rect x="7" y="1.5" width="3" height="9" rx="0.5" />
				{:else}
					<path d="M3 1.5v9l7.5-4.5z" />
				{/if}
			</svg>
		</button>
		<div class="timer-info">
			<span class="timer-label">{m.bartering_routes_timer_label()}</span>
			<span class="timer-clock font-mono">{fmtTime(timerSeconds)}</span>
			<span class="timer-rate font-mono">{formatSilverShort(silverPerHr)}/h</span>
		</div>
		<Button variant="ghost" size="sm" onclick={onReset} disabled={!$currentRouteStore}>
			{m.bartering_routes_btn_reset()}
		</Button>
		<Button
			variant="primary"
			size="sm"
			onclick={onLogRoute}
			disabled={!$currentRouteStore || trades.length === 0}
		>
			{m.bartering_routes_btn_log()}
		</Button>
	</div>

	{#if resetOpen}
		<div class="reset-confirm">
			<ConfirmPanel
				message={m.bartering_routes_clear_confirm()}
				confirmLabel={m.bartering_routes_btn_reset()}
				cancelLabel={m.bartering_routes_clear_cancel()}
				onConfirm={confirmReset}
				onCancel={() => (resetOpen = false)}
			/>
		</div>
	{/if}

	<!-- Island search -->
	<div class="search-row">
		<input
			bind:this={searchEl}
			type="text"
			class="search-input"
			bind:value={searchText}
			onfocus={() => {
				clearTimeout(blurTimer);
				listOpen = true;
			}}
			onclick={() => (listOpen = true)}
			oninput={() => {
				const s = goalListTyped();
				listOpen = s.open;
				listIndex = s.index;
			}}
			onblur={() => (blurTimer = setTimeout(() => (listOpen = false), 200))}
			onkeydown={onSearchKeyDown}
			data-app-search
			autocomplete="off"
			placeholder={m.bartering_search_placeholder()}
			aria-label={m.bartering_search_label()}
			role="combobox"
			aria-expanded={listOpen && searchRows.length > 0}
			aria-autocomplete="list"
			aria-controls="island-search-listbox"
			aria-activedescendant={listOpen && searchRows.length > 0 ? `island-row-${activeIdx}` : undefined}
		/>
		{#if listOpen}
			<div bind:this={listEl} id="island-search-listbox" role="listbox" class="search-list paper-dropdown">
				{#each searchRows as row, i (row.kind === "island" ? `i:${row.node.id}` : row.kind === "region" ? `r:${row.region}` : "all")}
					<!-- mousedown + preventDefault: the search box keeps focus until the popover takes it. -->
					<button
						id="island-row-{i}"
						type="button"
						role="option"
						tabindex="-1"
						aria-selected={i === activeIdx}
						data-idx={i}
						class="search-opt"
						class:active={i === activeIdx}
						onmousedown={(e) => {
							e.preventDefault();
							pickRow(row);
						}}
						onmousemove={() => (listIndex = i)}
					>
						{#if row.kind === "island"}
							<TierBadge tier={row.node.tier} size={16} />
							<span class="opt-name">{row.node.name}</span>
							<span class="opt-meta">{REGION_LABELS[row.node.region]}</span>
						{:else if row.kind === "region"}
							<span class="opt-name">{REGION_LABELS[row.region]}</span>
							<span class="opt-meta">{islandsText(row.count)}</span>
						{:else}
							<span class="opt-name">{m.bartering_search_all()}</span>
						{/if}
					</button>
				{/each}
				{#if searchRows.length === 0}
					<div class="search-none">{m.bartering_search_none()}</div>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Map -->
	<div class="map-shell" bind:this={mapShell}>
		<!-- Islands and lines are no Tab stops (there are 90): the search box above is the keyboard way in. -->
		<SvelteFlowProvider>
			<SvelteFlow
				bind:nodes
				bind:edges
				{nodeTypes}
				fitView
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
				onpaneclick={closePopover}
			>
				<Background gap={40} />
				<RouteMapFitter target={mapShell} command={mapCommand} />
				<!-- Source map underlay: 2560×2134 source image scaled by 0.52 to canvas units,
				     translated so Iliya's source pixel (1486.63, 1283.40) lands at canvas (700, 525).
				     Positioned via a wrapping div with transform: translate (xyflow-recommended pattern,
				     since putting position:absolute directly on the img doesn't anchor reliably to the
				     portal target). -->
				<ViewportPortal target="back">
					<div class="map-underlay-wrap" style:transform="translate(-73px, -142px)">
						<img
							src="/bartering/sailing-map.png"
							alt=""
							class="map-underlay"
							draggable="false"
						/>
					</div>
				</ViewportPortal>
			</SvelteFlow>
		</SvelteFlowProvider>

		{#if openNode}
			<div class="popover-anchor">
				<!-- Keyed: jumping from the search to another island starts a fresh popover. -->
				{#key openNode.id}
					<RouteTradePopover node={openNode} onClose={closePopover} onAdded={onTradeAdded} focusSeq={popoverFocusSeq} />
				{/key}
			</div>
		{/if}
	</div>

	<!-- Parley bar -->
	<div class="parley-strip paper-card">
		<div class="parley-row">
			<span class="parley-label">{m.bartering_routes_parley_label()}</span>
			<span class="parley-amount font-mono" class:low={parleyPct < 25}>
				{formatNumber(parleyRem)} <span class="parley-max">/ {formatNumber(parleyMax)}</span>
			</span>
			{#if parleyRefilled > 0}
				<span class="parley-refilled font-mono">{m.bartering_routes_refilled_suffix({ amount: Math.round(parleyRefilled / 1000) })}</span>
			{/if}
			<button type="button" class="refill-btn" onclick={() => (refillOpen = !refillOpen)}>
				{m.bartering_routes_btn_refill()}
			</button>
		</div>
		<div class="parley-bar">
			<div
				class="parley-fill"
				class:low={parleyPct < 25}
				style:width="{parleyPct}%"
			></div>
		</div>
		{#if refillOpen}
			<div class="refill-pop paper-card">
				<label class="refill-label">
					{m.bartering_routes_refill_amount()}
					<QuantityInput
						class="refill-input font-mono"
						value={refillText}
						oninput={(digits) => (refillText = digits)}
					/>
				</label>
				<div class="refill-presets">
					{#each [100000, 250000, 500000, 1000000] as amt (amt)}
						<button type="button" class="refill-preset" onclick={() => (refillText = String(amt))}>
							{Math.round(amt / 1000)}K
						</button>
					{/each}
				</div>
				<button type="button" class="refill-confirm" onclick={onRefill}>{m.bartering_routes_refill_apply()}</button>
			</div>
		{/if}
	</div>

	<!-- Ledger -->
	<div class="ledger paper-card">
		<div class="ledger-head">
			<span class="ledger-title">{m.bartering_routes_ledger_title({ count: trades.length })}</span>
			{#if trades.length > 0}
				<span class="ledger-total font-mono">{formatSilverShort(totalSilver)}</span>
			{/if}
		</div>
		<div class="ledger-rows">
			{#if trades.length === 0}
				<div class="ledger-empty">{m.bartering_routes_ledger_empty()}</div>
			{/if}
			<!-- Outside the {#if}: only then does the first trade fade in like the others. -->
			{#each reversedTrades as trade (trade.id)}
				{@const node = nodeById.get(trade.nodeId)}
				<div
					class="ledger-row"
					in:fade={{ duration: rowFadeMs }}
					style:--row-color={node ? `var(--t${node.tier})` : "var(--outline-hud)"}
				>
					<span class="row-dot"></span>
					<span class="row-node">{node ? node.name : trade.nodeId}</span>
					<TierBadge tier={trade.receiveTier} sp={trade.receiveSp} size={16} />
					<span class="row-name">{trade.receiveName}</span>
					<span class="row-foot">
						<span class="row-qty-ctl">
							<button
								type="button"
								class="row-step"
								onclick={() => setTradeQty(trade.id, trade.qty - 1)}
								disabled={trade.qty <= 1}
								aria-label={m.bartering_routes_qty_less()}
							>−</button>
							<span class="row-qty font-mono">×{formatNumber(trade.qty)}</span>
							<button
								type="button"
								class="row-step"
								onclick={() => setTradeQty(trade.id, trade.qty + 1)}
								aria-label={m.bartering_routes_qty_more()}
							>+</button>
						</span>
						<span class="row-silver font-mono">
							{trade.silverPerUnit > 0 ? formatSilverShort(trade.silverPerUnit * trade.qty) : "—"}
						</span>
					</span>
					<button
						type="button"
						class="row-remove"
						onclick={() => removeTrade(trade.id)}
						aria-label={m.bartering_routes_remove_trade()}
					>×</button>
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	.reset-confirm {
		flex: none;
	}
	.routes-view {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		gap: 8px;
		height: 100%;
		min-height: 0;
	}

	/* Timer strip */
	.timer-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		padding: 6px 10px;
	}
	.timer-info {
		flex: 1 1 auto;
		min-width: 0;
		flex-wrap: wrap;
	}
	.play-btn {
		width: 28px;
		height: 28px;
		border: 0;
		border-radius: 50% !important;
		background: var(--surface-high);
		color: var(--teal);
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-strong);
		cursor: pointer;
	}
	.play-btn.running {
		background: var(--secondary-container);
		/* Teal on tint. Was `var(--bg, #0a0a0a)` — `--bg` is defined nowhere, a
		   leftover from the dark theme where the page ground was near-black and
		   made sense as the foreground on an accent fill. */
		color: var(--teal);
	}
	.play-btn:disabled {
		background: transparent;
		border: 1px dashed var(--input-border);
		color: var(--ink-faint);
		opacity: 1;
		cursor: not-allowed;
	}
	.timer-info {
		display: flex;
		align-items: baseline;
		gap: 8px;
	}
	.timer-label {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.timer-clock {
		font-size: var(--fs-title); line-height: var(--lh-title);
		color: var(--on-surface);
	}
	.timer-rate {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
	}
	/* Island search */
	.search-row {
		position: relative;
		flex: none;
		z-index: 30;
	}
	.search-input {
		width: 100%;
		padding: 4px 8px;
		background: hsl(var(--input));
		color: hsl(var(--foreground));
		border: 1px solid var(--input-border);
		border-radius: 4px;
		font-size: var(--fs-body); line-height: var(--lh-body);
	}
	.search-input:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.search-list {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		margin-top: 2px;
		max-height: 240px;
		overflow-y: auto;
	}
	.search-opt {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-width: 0;
		padding: 4px 8px;
		background: none;
		border: 0;
		text-align: left;
		color: var(--on-surface);
		cursor: pointer;
		font-size: var(--fs-body); line-height: var(--lh-body);
	}
	.search-opt.active {
		background: var(--surface-container);
	}
	.opt-name {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.opt-meta {
		flex: 0 1 40%;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: right;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.search-none {
		padding: 6px 8px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}

	/* Map */
	.map-shell {
		position: relative;
		flex: 1;
		min-height: 200px;
		background: var(--surface-lowest);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 25%, transparent);
		overflow: hidden;
	}
	.map-shell :global(.svelte-flow) {
		background: transparent;
	}
	.map-shell :global(.svelte-flow__edge-path) {
		stroke: var(--secondary);
		stroke-width: 1.5;
	}
	/* Elevate hovered node above its neighbors so the hover label is never clipped
	   by an adjacent dot. Per-node zIndex (set in the $effect above) handles the
	   visited / open / last cases; this catches hover on unvisited nodes. */
	.map-shell :global(.svelte-flow__node:hover) {
		z-index: 300 !important;
	}
	.map-underlay-wrap {
		position: absolute;
		top: 0;
		left: 0;
		width: 1331px;
		height: 1110px;
		pointer-events: none;
		user-select: none;
	}
	.map-underlay {
		display: block;
		width: 100%;
		height: 100%;
		opacity: 0.85;
		-webkit-user-drag: none;
	}
	/* Light theme: source map is dark-themed, dim it more so dots stay readable */
	:global(.theme-light) .map-underlay {
		opacity: 0.55;
	}
	.popover-anchor {
		position: absolute;
		top: 8px;
		right: 8px;
		z-index: 10;
		max-height: calc(100% - 16px);
		overflow-y: auto;
	}

	/* Parley */
	.parley-strip {
		padding: 6px 10px;
		position: relative;
	}
	.parley-row {
		display: flex;
		align-items: baseline;
		gap: 8px;
		margin-bottom: 4px;
	}
	.parley-label {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
		font-weight: var(--fw-title);
	}
	.parley-amount {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
	}
	.parley-amount.low {
		color: var(--destructive);
	}
	.parley-refilled {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--t2);
	}
	.refill-btn {
		margin-left: auto;
		padding: 3px 8px;
		background: var(--surface-lowest);
		color: var(--outline-hud);
		border: 0;
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		font-weight: var(--fw-strong);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 35%, transparent);
		cursor: pointer;
	}
	.parley-bar {
		height: 4px;
		background: var(--surface-lowest);
	}
	.parley-fill {
		height: 100%;
		background: var(--primary-container);
		transition: width 0.25s ease-out;
	}
	.parley-fill.low {
		background: var(--destructive);
	}
	.refill-pop {
		position: absolute;
		top: 100%;
		right: 10px;
		margin-top: 4px;
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		width: 200px;
		z-index: 5;
	}
	.refill-label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
	}
	.refill-label :global(.refill-input) {
		padding: 5px 8px;
		background: var(--surface-lowest);
		color: var(--on-surface);
		border: 0;
		font-size: var(--fs-body); line-height: var(--lh-body);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 35%, transparent);
	}
	.refill-presets {
		display: flex;
		gap: 3px;
	}
	.refill-preset {
		flex: 1;
		padding: 4px 0;
		background: var(--surface-lowest);
		color: var(--outline-hud);
		border: 0;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		font-family: 'IBM Plex Mono', ui-monospace, monospace;
		cursor: pointer;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 30%, transparent);
	}
	.refill-confirm {
		padding: 6px 0;
		background: var(--primary-container);
		/* White on solid teal — near-black measured ~1.5:1 here. */
		color: #ffffff;
		border: 0;
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-strong);
		cursor: pointer;
	}

	/* Ledger */
	.ledger {
		flex: 0 1 180px;
		display: flex;
		flex-direction: column;
		min-height: 80px;
		max-height: 240px;
		padding: 6px 10px;
	}
	.ledger-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin-bottom: 4px;
	}
	.ledger-title {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
		font-weight: var(--fw-title);
	}
	.ledger-total {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
	}
	.ledger-rows {
		flex: 1;
		min-width: 0;
		overflow-x: hidden;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.ledger-empty {
		text-align: center;
		padding: 12px 0;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.ledger-row {
		display: grid;
		grid-template-columns: auto 70px auto 1fr auto auto auto;
		align-items: center;
		gap: 8px;
		padding: 4px 8px;
		background: var(--surface-lowest);
		box-shadow: inset 2px 0 0 var(--row-color);
	}
	.row-dot {
		width: 6px;
		height: 6px;
		border-radius: 50% !important;
		background: var(--row-color);
	}
	.row-node {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--row-color);
		letter-spacing: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-name {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-qty {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--row-color);
		min-width: 24px;
		text-align: center;
	}
	.row-silver {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
		min-width: 56px;
		text-align: right;
	}
	/* Wide: transparent, so the amount controls and the silver are grid cells of the row. */
	.row-foot {
		display: contents;
	}
	.row-qty-ctl {
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}
	.row-step {
		width: 20px;
		height: 20px;
		padding: 0;
		background: var(--surface-container);
		border: 0;
		color: var(--row-color);
		font-size: var(--fs-body); line-height: 1;
		cursor: pointer;
	}
	.row-step:disabled {
		color: var(--ink-faint);
		cursor: not-allowed;
	}
	.row-step:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.row-remove {
		background: none;
		border: 0;
		color: var(--ink-faint);
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		cursor: pointer;
	}
	.row-remove:hover {
		color: hsl(var(--destructive));
	}
	.row-remove:focus-visible,
	.play-btn:focus-visible,
	.refill-btn:focus-visible,
	.refill-preset:focus-visible,
	.refill-confirm:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.parley-max {
		color: var(--ink-faint);
	}
	.parley-row {
		flex-wrap: wrap;
	}
	.play-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 0;
	}
	@container (max-width: 460px) {
		.timer-label {
			display: none;
		}
		/* Two lines so the amount, its - and +, the silver and the remove button
		   always fit: dot, place, badge, item name and remove; then the amount
		   controls on the left and the silver on the right. */
		.ledger-row {
			grid-template-columns: auto minmax(48px, 0.4fr) auto minmax(48px, 1fr) auto;
			grid-template-areas:
				"dot node badge name rm"
				"foot foot foot foot foot";
			gap: 2px 6px;
			padding: 4px 6px;
		}
		.ledger-row .row-dot {
			grid-area: dot;
		}
		.ledger-row .row-node {
			grid-area: node;
			min-width: 0;
		}
		.ledger-row :global(.tier-badge) {
			grid-area: badge;
		}
		.ledger-row .row-name {
			grid-area: name;
			min-width: 0;
		}
		/* Amount controls left, silver right; the silver wraps below the controls
		   only when both do not fit on one line. */
		.ledger-row .row-foot {
			grid-area: foot;
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			justify-content: space-between;
			gap: 2px 6px;
		}
		.ledger-row .row-silver {
			min-width: 0;
			margin-left: auto;
		}
		.ledger-row .row-remove {
			grid-area: rm;
			padding: 0 2px;
		}
	}
	@container (max-width: 330px) {
		.ledger-row {
			grid-template-columns: minmax(40px, 0.4fr) minmax(40px, 1fr) auto;
			grid-template-areas:
				"node name rm"
				"foot foot foot";
		}
		.ledger-row .row-dot,
		.ledger-row :global(.tier-badge) {
			display: none;
		}
		.refill-pop {
			right: 4px;
			width: min(200px, calc(100% - 8px));
		}
	}
</style>
