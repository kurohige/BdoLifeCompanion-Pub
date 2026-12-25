<script lang="ts">
	import type { ResolvedTheme } from "$lib/services/theme";
	import { chartPalette } from "$lib/constants/chart-theme";
	import DashboardPanel from "./DashboardPanel.svelte";
	import ManualSessions from "./sessions/ManualSessions.svelte";
	import {
		dashboardTabStore,
		dashboardTimeRangeStore,
		type DashboardTab,
		type TimeRange,
	} from "$lib/stores";
	import { showToast } from "$lib/stores/toast";
	import { exportLog, type LogType, type ExportFormat } from "$lib/utils/export-logs";
	import { Button } from "$lib/components/ui";
	import ChipGroup from "$lib/components/ui/ChipGroup.svelte";
	import { m } from "$lib/paraglide/messages";
	import { exportedSessionsText } from "$lib/utils/count-labels";

	let { resolvedTheme }: { resolvedTheme: ResolvedTheme } = $props();
	const palette = $derived(chartPalette(resolvedTheme));

	// Kept in stores so the tab and range survive leaving the Dashboard and coming back.
	const activeTab = $derived($dashboardTabStore);
	const timeRange = $derived($dashboardTimeRangeStore);
	let showExportMenu = $state(false);
	let showGathering = $state(false);
	let gatheringPane = $state<"session" | "history">("session");
	let exportRoot: HTMLDivElement;

	function closeExport() {
		showExportMenu = false;
		exportRoot.querySelector("button")?.focus();
	}

	function dismissExport(event: KeyboardEvent) {
		if (!showExportMenu || event.key !== "Escape") return;
		event.preventDefault();
		closeExport();
	}

	// Labels are thunks so they re-translate on locale change
	// `long` is the dropdown's text, where the short one would not say what it is.
	const TIME_RANGES: { value: TimeRange; label: () => string; long?: () => string }[] = [
		{ value: "today", label: () => m.dashboard_range_today() },
		{ value: "7d", label: () => m.dashboard_range_7d(), long: () => m.dashboard_range_7d_long() },
		{ value: "30d", label: () => m.dashboard_range_30d(), long: () => m.dashboard_range_30d_long() },
		{ value: "all", label: () => m.dashboard_range_all() },
	];

	const TABS: { value: DashboardTab; label: () => string; long?: () => string }[] = [
		{ value: "all", label: () => m.dashboard_tab_all(), long: () => m.dashboard_tab_all_long() },
		{ value: "grinding", label: () => m.dashboard_tab_grinding() },
		{ value: "hunting", label: () => m.dashboard_tab_hunting() },
		{ value: "bartering", label: () => m.dashboard_tab_bartering() },
		{ value: "crafting", label: () => m.dashboard_tab_crafting() },
	];
	const FILTERS = $derived([
		{ label: m.dashboard_col_activity(), options: TABS, value: activeTab as string, set: (id: string) => dashboardTabStore.set(id as DashboardTab) },
		{ label: m.dashboard_range_aria(), options: TIME_RANGES, value: timeRange as string, set: (id: string) => dashboardTimeRangeStore.set(id as TimeRange) },
	]);

	async function handleExport(logType: LogType, format: ExportFormat) {
		closeExport();
		try {
			const result = await exportLog(logType, format);
			if (result.success) {
				showToast(exportedSessionsText(result.count, logType, format.toUpperCase()), "success");
			} else if (result.count === 0) {
				showToast(m.dashboard_toast_no_sessions({ type: logType }), "info");
			}
		} catch (e) {
			showToast(m.dashboard_toast_failed({ error: String(e) }), "error");
		}
	}
</script>

<svelte:window onkeydown={dismissExport} />

<div class="dash space-y-2">
	<header class="gold-header flex flex-wrap items-center gap-2">
		<img class="dash-icon w-9 h-9" src="/icons/dashboard.png" alt="" />
		<h2 class="screen-title">{m.nav_dashboard()}</h2>
		<Button variant="secondary" size="sm" aria-expanded={showGathering}
			onclick={() => { showGathering = !showGathering; }}>{m.recovered_label_gathering_sessions()}</Button>
		<!-- Export sits beside the title, not in the filter bar: at a narrow window the
		     tab row wraps and left the button alone on its own line. -->
		<div
			class="ml-auto relative"
			bind:this={exportRoot}
			onfocusout={(event) => {
				if (!exportRoot.contains(event.relatedTarget as Node | null)) showExportMenu = false;
			}}
		>
			<Button
				variant="primary"
				size="sm"
				aria-expanded={showExportMenu}
				onclick={() => showExportMenu = !showExportMenu}
				title={m.dashboard_export_btn_title()}
			>
				{m.dashboard_export_btn()}
			</Button>

			{#if showExportMenu}
				<div
					class="export-menu absolute right-0 top-full mt-1 paper-dropdown p-2 z-20"
					role="group"
					aria-label={m.dashboard_export_logs_header()}
					onpointerleave={(event) => {
						if (event.pointerType === "mouse" && !exportRoot.querySelector(":focus-visible")) showExportMenu = false;
					}}
				>
					<p class="eyebrow mb-1">{m.dashboard_export_logs_header()}</p>
					{#each [
						{ type: "grinding" as LogType, label: () => m.dashboard_export_grinding() },
						{ type: "crafting" as LogType, label: () => m.dashboard_export_crafting() },
						{ type: "hunting" as LogType, label: () => m.dashboard_export_hunting() },
					] as item}
						<div class="flex items-center justify-between gap-2 py-1">
							<span class="text-fs-body text-on-surface">{item.label()}</span>
							<div class="flex gap-1">
								<button
									aria-label={`${item.label()} CSV`}
									onclick={() => handleExport(item.type, "csv")}
									class="px-1.5 py-0.5 text-fs-body font-bold text-primary hover:bg-surface-high rounded-sm transition-colors"
								>CSV</button>
								<button
									aria-label={`${item.label()} JSON`}
									onclick={() => handleExport(item.type, "json")}
									class="px-1.5 py-0.5 text-fs-body font-bold text-primary hover:bg-surface-high rounded-sm transition-colors"
								>JSON</button>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</header>
	{#if showGathering}
		<section class="paper-card gathering-panel" aria-label={m.recovered_label_gathering_sessions()}>
			<ChipGroup look="track" label={m.recovered_label_gathering_sessions()} value={gatheringPane}
				items={[
					{ id: "session", label: m.manual_session_session() },
					{ id: "history", label: m.manual_session_history() },
				]}
				onSelect={(id) => { if (id === "session" || id === "history") gatheringPane = id; }} />
			<ManualSessions activity="gathering" mode={gatheringPane}
				onSelect={(mode) => { gatheringPane = mode; }} />
		</section>
	{/if}
	<!-- Sticky filter bar: activity and range. Both versions drive the same stores; the panel's width picks one. -->
	<div class="dash-filter -mx-2 px-2 py-1" style="background: var(--card-bg)">
		<div class="selects">
			{#each FILTERS as filter (filter.label)}
				<span class="select">
					<select aria-label={filter.label} value={filter.value} onchange={(e) => filter.set(e.currentTarget.value)}>
						{#each filter.options as option (option.value)}
							<option value={option.value}>{(option.long ?? option.label)()}</option>
						{/each}
					</select>
					<svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
				</span>
			{/each}
		</div>
		<div class="segments">
			{#each FILTERS as filter (filter.label)}
				<ChipGroup
					look="track"
					label={filter.label}
					items={filter.options.map((o) => ({ id: o.value, label: o.label(), title: (o.long ?? o.label)() }))}
					value={filter.value}
					onSelect={filter.set}
				/>
			{/each}
		</div>
	</div>

	<DashboardPanel {palette} tab={activeTab} {timeRange} />
</div>

<style>
	/* Every width rule of the screen (460 and 720 px) asks this container, not the window. */
	.dash { container: dash / inline-size; }
	.gathering-panel { display: grid; gap: 8px; padding: 12px; }
	.dash .gold-header { padding: 9px 12px; }
	.export-menu {
		width: min(230px, calc(100cqw - 16px));
		border: 1px solid var(--gold-line);
		border-radius: 8px;
		overflow-wrap: anywhere;
	}
	.export-menu button { color: var(--gold-ink); }
	@container dash (max-width: 459px) {
		.dash .gold-header { padding: 6px 8px; }
		.dash-icon { display: none; }
	}
	/* The filter bar only stays pinned when the window is tall enough for that not to eat the page. */
	.dash-filter { position: relative; z-index: 10; }
	@media (min-height: 720px) {
		.dash-filter { position: sticky; top: 12px; }
	}
	.selects {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 8px;
	}
	.segments { display: none; }
	@container dash (min-width: 460px) {
		.selects { display: none; }
		.segments {
			display: flex;
			flex-wrap: wrap;
			justify-content: space-between;
			gap: 6px 8px;
		}
	}
	.select { position: relative; min-width: 0; }
	.select select {
		width: 100%;
		padding: 5px 22px 5px 8px;
		appearance: none;
		background: var(--card-bg);
		border: 1px solid var(--input-border);
		border-radius: 8px;
		color: var(--ink);
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		font-weight: var(--fw-title);
		text-overflow: ellipsis;
		cursor: pointer;
	}
	.select svg {
		position: absolute;
		top: 50%;
		right: 8px;
		margin-top: -3px;
		color: var(--gold-ink);
		pointer-events: none;
	}
	/* "Show all" in the cards below. */
	.dash :global(.dash-link) {
		min-height: 24px;
		color: var(--gold-ink);
		font-weight: var(--fw-title);
		white-space: nowrap;
		cursor: pointer;
	}
	.dash :global(.dash-link:hover) { text-decoration: underline; }
</style>
