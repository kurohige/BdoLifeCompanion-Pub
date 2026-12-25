<script lang="ts">
	// The Dashboard under its filters (docs/DASHBOARD_LAYOUT_DESIGN.md, "Answers first"): totals, what
	// earns the most, the latest sessions, the silver chart and the top items. The numbers come from
	// services/dashboard-data.ts; nothing is stored here.
	import { tick } from "svelte";
	import AnimatedCounter from "./charts/AnimatedCounter.svelte";
	import SilverChart from "./charts/SilverChart.svelte";
	import DashCard from "./dashboard/DashCard.svelte";
	import EarningsTable from "./dashboard/EarningsTable.svelte";
	import LatestSessions from "./dashboard/LatestSessions.svelte";
	import TopItems from "./dashboard/TopItems.svelte";
	import { sessionsText, craftsWithoutSilverText } from "./dashboard/labels";
	import { Button, ChipGroup } from "./ui";
	import { grindingLogStore, huntingLogStore, craftingLogStore, routeLogsStore, catalogsStore } from "$lib/stores";
	import { dashboardChartModeStore, dashboardTabStore, dashboardTimeRangeStore, type DashboardChartMode } from "$lib/stores/dashboard";
	import {
		collectSessions,
		createRecipeLookup,
		dailySilver,
		earningsTable,
		sessionsInRange,
		silverChange,
		topItems,
		totalsOf,
		craftsWithoutSilver,
		type ActivityType,
		type DashboardTab,
		type TimeRange,
	} from "$lib/services/dashboard-data";
	import { type ChartPalette, ACTIVITY_LABELS_INLINE, formatSilverShort } from "$lib/constants/chart-theme";
	import { formatHoursMinutes } from "$lib/utils/format";
	import { m } from "$lib/paraglide/messages";

	interface Props {
		palette: ChartPalette;
		tab: DashboardTab;
		timeRange: TimeRange;
	}
	let { palette, tab, timeRange }: Props = $props();

	const allSessions = $derived(
		collectSessions(
			{ grinding: $grindingLogStore, hunting: $huntingLogStore, crafting: $craftingLogStore, bartering: $routeLogsStore },
			createRecipeLookup($catalogsStore, $craftingLogStore),
		),
	);
	/** Of the picked activity, newest first, whatever the range is. */
	const sessions = $derived(tab === "all" ? allSessions : allSessions.filter((s) => s.activity === tab));
	// One "now" for every block, read again when the logs or a filter change.
	const now = $derived.by(() => {
		void sessions;
		void timeRange;
		return new Date();
	});
	const inRange = $derived(sessionsInRange(sessions, timeRange, now));

	const totals = $derived(totalsOf(inRange));
	const change = $derived(silverChange(sessions, timeRange, now));
	const rows = $derived(earningsTable(inRange, tab));
	const items = $derived(topItems(inRange));
	// The chart lists the activities in the order of the table.
	const daily = $derived(dailySilver(inRange, timeRange, now, tab === "all" ? rows.map((r) => r.activity) : [tab]));

	function changeText(value: number): string {
		const amount = (value > 0 ? "+" : value === 0 ? "±" : "") + formatSilverShort(value);
		if (timeRange === "today") return m.dashboard_change_today({ amount });
		return timeRange === "7d" ? m.dashboard_change_7d({ amount }) : m.dashboard_change_30d({ amount });
	}

	const unpriced = $derived(craftsWithoutSilver(inRange));
	const details = $derived(
		[
			totals.durationSeconds > 0 ? formatHoursMinutes(totals.durationSeconds) : null,
			sessionsText(totals.sessions),
			tab !== "all" && totals.silverPerHour !== null ? m.dashboard_rate({ amount: formatSilverShort(totals.silverPerHour) }) : null,
			// The silver above leaves these crafts out: say so instead of passing it off as the whole.
			unpriced > 0 ? craftsWithoutSilverText(unpriced) : null,
		]
			.filter((part) => part !== null)
			.join(" · "),
	);

	async function pick(activity: ActivityType) {
		dashboardTabStore.set(activity);
		// The clicked row is gone: the keyboard stays at the table, which now shows that activity.
		await tick();
		document.getElementById("dash-earns")?.focus();
	}
</script>

{#if sessions.length === 0}
	<div class="empty-state text-center py-10 text-muted-foreground">
		<p class="text-fs-body font-medium">{m.dashboard_empty_title()}</p>
		<p class="text-fs-body mt-1">{tab === "all" ? m.dashboard_empty_hint_all() : m.dashboard_empty_hint({ activity: ACTIVITY_LABELS_INLINE[tab] })}</p>
	</div>
{:else}
	<div class="blocks" class:no-items={items.length === 0}>
		{#if inRange.length === 0}
			<div class="empty-state wide-row text-center py-6 text-muted-foreground">
				<p class="text-fs-body font-medium mb-2">{m.dashboard_empty_range()}</p>
				<Button size="sm" onclick={() => dashboardTimeRangeStore.set("all")}>{m.dashboard_empty_range_all()}</Button>
			</div>
		{:else}
			<div class="totals wide-row">
				<p>
					<span class="figure" class:text-destructive={totals.silver < 0}><AnimatedCounter value={totals.silver} format={formatSilverShort} /></span>
					<span class="meta">{m.dashboard_unit_silver()}</span>
				</p>
				{#if change !== null && (change !== 0 || totals.silver !== 0)}
					<p class="change" class:text-destructive={change < 0} class:same={change === 0}>{changeText(change)}</p>
				{/if}
				<p class="meta">{details}</p>
			</div>

			<div class="wide-row">
				{#key tab}
					<EarningsTable {palette} {rows} {tab} hasUntiered={inRange.some((s) => s.tiers.length === 0)} onPick={pick} />
				{/key}
			</div>
		{/if}

		<div class="latest">{#key tab}<LatestSessions {sessions} {allSessions} {now} />{/key}</div>

		<!-- Today is one day: a dot per activity, which only repeats the table (owner, 2026-12-16). -->
		{#if daily.series.length > 0 && timeRange !== "today"}
			<div class="silver wide-row">
				<DashCard title={m.dashboard_stat_silver()}>
					{#snippet aside()}
						<ChipGroup
							look="track"
							label={m.dashboard_chart_mode_aria()}
							items={[
								{ id: "day", label: m.dashboard_chart_per_day() },
								{ id: "total", label: m.dashboard_chart_total() },
							]}
							value={$dashboardChartModeStore}
							onSelect={(id) => dashboardChartModeStore.set(id as DashboardChartMode)}
						/>
					{/snippet}
					<SilverChart
						{palette}
						data={daily}
						mode={$dashboardChartModeStore}
						weekdays={timeRange === "7d"}
						legend={tab === "all"}
						label="{m.dashboard_stat_silver()}: {$dashboardChartModeStore === 'day' ? m.dashboard_chart_per_day() : m.dashboard_chart_total()}"
					/>
				</DashCard>
			</div>
		{/if}

		{#if items.length > 0}
			<div class="items"><TopItems {palette} {items} /></div>
		{/if}
	</div>
{/if}

<style>
	.blocks {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
	}
	.totals, .empty-state {
		background: linear-gradient(110deg, var(--gold-wash), transparent 85%);
		border: 1px solid var(--gold-line);
		border-radius: 10px;
		overflow-wrap: anywhere;
	}
	.totals {
		padding: 8px 11px;
		font-variant-numeric: tabular-nums;
		box-shadow: inset 3px 0 var(--gold-ink);
	}
	.figure {
		font-family: "IBM Plex Mono", monospace;
		font-size: var(--fs-figure);
		line-height: var(--lh-figure);
		font-weight: var(--fw-strong);
		color: var(--gold-ink);
	}
	.change {
		font-weight: var(--fw-title);
		color: var(--live-ink);
	}
	.same {
		color: var(--ink-muted);
	}
	/* A loss is never teal. */
	.totals .text-destructive {
		color: hsl(var(--destructive));
	}
	.meta {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-meta);
		color: var(--ink-muted);
	}

	/* Latest sessions and Top items side by side, the chart last. */
	@container dash (min-width: 720px) {
		.blocks {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.wide-row,
		.no-items .latest {
			grid-column: 1 / -1;
		}
		.silver {
			order: 1;
		}
		.latest,
		.items {
			display: grid;
		}
		.totals {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 0 22px;
		}
	}
</style>
