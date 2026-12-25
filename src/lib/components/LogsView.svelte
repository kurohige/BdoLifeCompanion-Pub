<script lang="ts">
	import {
		routeLogsStore,
		tickStore,
		deleteRouteLog,
		islandsDataStore,
		barterMapLayoutStore,
		barterLogsRangeStore,
		type BarterLogsRange,
	} from "$lib/stores";
	import { openPicture } from "$lib/stores/picture-request";
	import { silverPerHour } from "$lib/services/dashboard-data";
	import { routeLogSummary } from "$lib/services/log-filters";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { formatDuration, formatListDate, formatNumber } from "$lib/utils/format";
	import RouteMapPreview from "./RouteMapPreview.svelte";
	import TierBadge from "./ui/TierBadge.svelte";
	import { Button } from "./ui";
	import { onDestroy, onMount } from "svelte";
	import { createArmConfirm } from "$lib/utils/arm-confirm";
	import StatTile from "./ui/StatTile.svelte";
	import ChipGroup from "./ui/ChipGroup.svelte";
	import type { RouteLog, IslandNode } from "$lib/models/bartering";
	import { mapDataStore, loadMapData } from "$lib/stores/barter-map";
	import { resolveIslandPositions } from "$lib/services/world-map";
	import { m } from "$lib/paraglide/messages";
	import { itemsText, stopsText } from "$lib/utils/count-labels";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";

	// Kept in a store so the range survives leaving Bartering → Logs and coming back.
	const filter = $derived($barterLogsRangeStore);
	onMount(() => void loadMapData());
	let openId = $state<string | null>(null);

	/** The route map of an open log: 520 px wide, less in a narrow window, so no stop is cut off. */
	const DETAIL_MAP_PX = 520;
	let detailWidth = $state(0);
	const detailMapWidth = $derived(detailWidth > 0 ? Math.min(DETAIL_MAP_PX, detailWidth) : DETAIL_MAP_PX);

	let nodeById = $derived.by(() => {
		const m = new Map<string, IslandNode>();
		const r = resolveIslandPositions($islandsDataStore, $barterMapLayoutStore, $mapDataStore);
		for (const n of [...r.nodes, ...r.unplaced]) m.set(n.id, n);
		return m;
	});

	// Refresh open ranges at minute boundaries without rescanning on every second.
	const minute = $derived(Math.floor($tickStore / 60_000));
	const stats = $derived.by(() => {
		if (filter !== "all") void minute;
		return routeLogSummary($routeLogsStore, filter, new Date());
	});
	const filteredLogs = $derived(stats.logs);

	let openLog = $derived(openId ? $routeLogsStore.find((l) => l.id === openId) ?? null : null);

	function logTime(log: RouteLog): string {
		const d = new Date(log.startedAt);
		return d.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });
	}
	function logDateLabel(log: RouteLog): string {
		return formatListDate(log.startedAt, getCurrentLocale(), new Date());
	}
	/** null for a route under five minutes, as on the Dashboard. */
	const rateOf = (log: RouteLog) => silverPerHour(log.totalSilver, log.durationSeconds);

	// Delete: first press arms the button ("Delete?"), a second press within 3 s deletes.
	let armedId = $state<string | null>(null);
	const arm = createArmConfirm((id) => (armedId = id));
	onDestroy(() => arm.disarm());

	function onDelete(log: RouteLog) {
		if (arm.press(log.id)) {
			deleteRouteLog(log.id);
			if (openId === log.id) openId = null;
		}
	}

	function autoTitle(log: RouteLog): string {
		return log.label || m.bartering_logs_run_suffix({ date: logDateLabel(log) });
	}
</script>

{#if openLog}
	<!-- Detail view -->
	{@const rate = rateOf(openLog)}
	<div class="detail-view">
		<div class="detail-head">
			<Button variant="ghost" size="sm" onclick={() => (openId = null)}>{m.bartering_logs_back()}</Button>
			<span class="detail-title">{autoTitle(openLog)}</span>
			<span class="detail-when font-mono">{logDateLabel(openLog)} · {logTime(openLog)}</span>
			{#if openLog.id?.trim() && (!openLog.legacy || openLog.totalQty > 0 || openLog.totalSilver > 0)}
				{@const entryId = openLog.id}
				<Button size="sm" onclick={() => openPicture({ kind: "barter", entryId })}>{m.recap_share()}</Button>
			{/if}
			<button
				type="button"
				class="delete-btn"
				class:armed={armedId === openLog.id}
				onclick={() => onDelete(openLog!)}
				onblur={() => arm.disarm()}
				aria-label={armedId === openLog.id ? m.confirm_row_delete_armed() : m.bartering_logs_delete_aria()}
			>{armedId === openLog.id ? m.confirm_row_delete_armed() : "×"}</button>
		</div>

		{#if openLog.legacy}
			<div class="legacy-banner">
				<span class="legacy-label">{m.bartering_logs_legacy_label()}</span>
				<span class="legacy-note">{m.bartering_logs_legacy_note()}</span>
			</div>
		{:else}
			<div class="detail-map" bind:clientWidth={detailWidth}>
				<RouteMapPreview
					visitedNodeIds={openLog.visitedNodeIds}
					width={detailMapWidth}
					height={220}
					showLabels={true}
				/>
			</div>
		{/if}

		<div class="stat-ribbon">
			<StatTile tone="primary" label={m.bartering_logs_stat_earned()} value={formatSilverShort(openLog.totalSilver)} />
			<StatTile label={m.bartering_logs_stat_duration()} value={openLog.legacy ? "—" : formatDuration(openLog.durationSeconds)} />
			<StatTile label={m.bartering_logs_stat_silver_hr()} value={rate === null ? "—" : formatSilverShort(rate)} />
			<StatTile label={m.bartering_logs_stat_parley()} value={`${Math.round(openLog.parleySpent / 1000)}K`} />
		</div>

		{#if openLog.trades.length > 0}
			<div class="ledger paper-card">
				<div class="ledger-head">
					<span class="ledger-title">{m.bartering_routes_ledger_title({ count: openLog.trades.length })}</span>
					<span class="ledger-meta font-mono">{stopsText(openLog.visitedNodeIds.length)} · {itemsText(openLog.totalQty)}</span>
				</div>
				<div class="ledger-rows">
					{#each openLog.trades as trade, i (trade.id || `t-${i}`)}
						{@const node = nodeById.get(trade.nodeId)}
						<div
							class="ledger-row"
							style:--row-color={node ? `var(--t${node.tier}-ink)` : "var(--outline-hud)"}
						>
							<span class="row-dot"></span>
							<span class="row-node">{node ? node.name : trade.nodeId}</span>
							<TierBadge tier={trade.receiveTier} sp={trade.receiveSp} size={16} />
							<span class="row-name">{trade.receiveName}</span>
							<span class="row-qty font-mono">×{formatNumber(trade.qty)}</span>
							<span class="row-silver font-mono">
								{trade.silverPerUnit > 0 ? formatSilverShort(trade.silverPerUnit * trade.qty) : "—"}
							</span>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	</div>
{:else}
	<!-- List view -->
	<div class="logs-view">
		<div class="stat-ribbon">
			<StatTile label={m.bartering_logs_stat_logs()} value={String(filteredLogs.length)} />
			<StatTile tone="primary" label={m.bartering_logs_stat_total()} value={formatSilverShort(stats.totalSilver)} />
			<StatTile label={m.bartering_logs_stat_on_water()} value={formatDuration(stats.totalDuration)} />
		</div>

		<ChipGroup
			label={m.dashboard_range_aria()}
			items={[
				{ id: "all", label: m.bartering_logs_filter_all() },
				{ id: "today", label: m.bartering_logs_filter_today() },
				{ id: "week", label: m.bartering_logs_filter_week() },
				{ id: "month", label: m.bartering_logs_filter_month() },
			]}
			value={filter}
			onSelect={(id) => barterLogsRangeStore.set(id as BarterLogsRange)}
		/>

		<div class="log-list">
			{#if filteredLogs.length === 0}
				<div class="empty">{m.bartering_logs_empty()}</div>
			{:else}
				{#each filteredLogs as log (log.id)}
					{@const rate = rateOf(log)}
					<button type="button" class="log-row" onclick={() => (openId = log.id)}>
						<div class="log-map">
							{#if log.legacy}
								<div class="legacy-mini">{m.bartering_logs_legacy_mini()}</div>
							{:else}
								<RouteMapPreview
									visitedNodeIds={log.visitedNodeIds}
									width={88}
									height={52}
								/>
							{/if}
						</div>
						<div class="log-meta">
							<div class="log-row1">
								<span class="log-label">{autoTitle(log)}</span>
								<span class="log-when font-mono">{logDateLabel(log)} · {logTime(log)}</span>
							</div>
							<div class="log-row2">
								<span class="log-silver font-mono">{formatSilverShort(log.totalSilver)}</span>
								{#if !log.legacy}
									{#if rate !== null}
										<span class="log-rate font-mono">{formatSilverShort(rate)}/h</span>
									{/if}
									<span class="log-dur font-mono">· {formatDuration(log.durationSeconds)}</span>
								{/if}
							</div>
							{#if !log.legacy}
								<div class="log-dots">
									{#each log.visitedNodeIds.slice(0, 8) as nid, i (nid + "-" + i)}
										{@const n = nodeById.get(nid)}
										{#if n}
											<span class="dot" style:background="var(--t{n.tier})"></span>
										{/if}
									{/each}
									<span class="dots-meta">
										{stopsText(log.visitedNodeIds.length)} · {itemsText(log.totalQty)}
									</span>
								</div>
							{/if}
						</div>
						<span class="log-arrow">›</span>
					</button>
				{/each}
			{/if}
		</div>
	</div>
{/if}

<style>
	.logs-view, .detail-view {
		display: flex;
		flex-direction: column;
		gap: 8px;
		height: 100%;
		min-height: 0;
	}
	/* Tiles wrap to a second row rather than squeezing a figure like "2h 0m 0s" onto two lines. */
	.stat-ribbon {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
		gap: 8px;
	}
	.log-list {
		flex: 1;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 4px;
		container-type: inline-size;
	}
	.empty {
		text-align: center;
		padding: 24px 0;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.log-row {
		display: grid;
		grid-template-columns: 96px 1fr auto;
		gap: 10px;
		align-items: center;
		padding: 6px 8px;
		background: var(--surface-lowest);
		border: 0;
		text-align: left;
		border-radius: 8px;
		box-shadow: inset 0 0 0 1px var(--gold-line);
		cursor: pointer;
	}
	.log-row:is(:hover, :focus-visible) {
		background: var(--gold-selected);
		outline-offset: -2px;
	}
	.log-map {
		width: 88px;
		height: 52px;
	}
	.legacy-mini {
		width: 88px;
		height: 52px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-low);
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		letter-spacing: var(--ls-eyebrow);
		color: var(--outline-hud);
		font-weight: var(--fw-strong);
	}
	.log-meta {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.log-row1 {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 6px;
	}
	.log-label {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.log-when {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.log-row2 {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 8px;
	}
	.log-silver {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
	}
	.log-rate, .log-dur {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
	}
	.log-dots {
		display: flex;
		flex-wrap: wrap;
		gap: 3px;
		align-items: center;
		margin-top: 2px;
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50% !important;
	}
	.dots-meta {
		font-family: 'IBM Plex Mono', ui-monospace, monospace;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
		margin-left: 4px;
	}
	.log-arrow {
		color: var(--ink-faint);
		font-size: var(--fs-body); line-height: var(--lh-body);
	}

	/* Detail view */
	.detail-head {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.detail-title {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
		font-weight: var(--fw-title);
	}
	.detail-when {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.delete-btn {
		margin-left: auto;
		background: none;
		border: 0;
		color: var(--outline-hud);
		font-size: var(--fs-body); line-height: var(--lh-body);
		cursor: pointer;
	}
	.delete-btn:hover,
	.delete-btn.armed {
		color: hsl(var(--destructive));
	}
	.delete-btn.armed {
		font-weight: var(--fw-title);
	}
	.detail-map {
		height: 220px;
	}
	.legacy-banner {
		padding: 12px;
		background: var(--surface-low);
		display: flex;
		flex-direction: column;
		gap: 4px;
		text-align: center;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--outline-variant) 25%, transparent);
	}
	.legacy-label {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		letter-spacing: var(--ls-eyebrow);
		color: var(--on-surface);
		font-weight: var(--fw-strong);
	}
	.legacy-note {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
	}

	/* Detail ledger (shared style with RoutesView ledger but read-only) */
	.ledger {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding: 6px 10px;
	}
	.ledger-head {
		display: flex;
		justify-content: space-between;
		margin-bottom: 4px;
	}
	.ledger-title {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		letter-spacing: var(--ls-eyebrow);
		color: var(--outline-hud);
		font-weight: var(--fw-title);
	}
	.ledger-meta {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--outline-hud);
	}
	.ledger-rows {
		container-type: inline-size;
		flex: 1;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.ledger-row {
		display: grid;
		grid-template-columns: auto 70px auto 1fr auto auto;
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
		min-width: 28px;
		text-align: right;
	}
	.row-silver {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--on-surface);
		min-width: 56px;
		text-align: right;
	}

	/* Last in the block so it wins. A narrow list (the 378 px window with Bold on)
	   puts the route map above the text instead of squeezing both side by side. */
	@container (max-width: 340px) {
		.log-row {
			grid-template-columns: 1fr auto;
		}
		.log-map {
			grid-column: 1 / -1;
		}
		.log-label {
			white-space: normal;
			overflow-wrap: anywhere;
		}
	}

	.detail-head { flex-wrap: wrap; row-gap: 4px; }
	.detail-title { overflow-wrap: anywhere; }
	.log-silver, .log-arrow, .detail-title, .stat-ribbon :global(.tone-primary .stat-value) { color: var(--gold-ink); }
	.log-silver { font-weight: var(--fw-strong); }
	.stat-ribbon :global(.stat) { min-width: 0; overflow-wrap: anywhere; box-shadow: inset 0 0 0 1px var(--gold-line); }
	@container (max-width: 460px) {
		.ledger-row {
			grid-template-columns: auto minmax(0, 1fr) auto;
			gap: 2px 6px;
		}
		.row-name { grid-column: 1 / -1; }
		.row-qty { grid-column: 1 / 3; text-align: left; }
		.row-silver { min-width: max-content; }
	}
</style>
