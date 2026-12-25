<script lang="ts">
	// Two sessions side by side (docs/COMPARE_AND_SEARCH_DESIGN.md): the older one left, the change is
	// newer minus older. The numbers come from services/session-compare.ts.
	import ChipGroup from "$lib/components/ui/ChipGroup.svelte";
	import type { CompareItem, CompareValue, SessionComparison } from "$lib/services/session-compare";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { dashboardComparePerHourStore } from "$lib/stores/dashboard";
	import { formatHoursMinutes, formatNumber } from "$lib/utils/format";
	import { m } from "$lib/paraglide/messages";

	interface Props {
		comparison: SessionComparison;
		names: { older: string; newer: string };
		lines: { older: string; newer: string };
	}
	let { comparison: c, names, lines }: Props = $props();

	const ROWS_SHOWN = 8;
	let showAll = $state(false);
	const perHour = $derived($dashboardComparePerHourStore && c.itemsPerHour !== null);
	const items = $derived(perHour ? c.itemsPerHour! : c.items);
	const shown = $derived(showAll ? items : items.slice(0, ROWS_SHOWN));

	/**
	 * One rounding per item, so the change fits the two amounts beside it: whole numbers, or one
	 * decimal when both amounts are under ten, where rounding would hide the difference.
	 */
	function rounded(item: CompareItem): CompareValue {
		const factor = Math.max(item.older ?? 0, item.newer ?? 0) < 10 ? 10 : 1;
		const older = Math.round((item.older ?? 0) * factor);
		const newer = Math.round((item.newer ?? 0) * factor);
		return { older: older / factor, newer: newer / factor, change: (newer - older) / factor };
	}

	const FIGURES = $derived<{ label: string; value: CompareValue; format: (n: number) => string; neutral?: boolean }[]>([
		{ label: m.dashboard_stat_time(), value: c.seconds, format: formatHoursMinutes, neutral: true },
		{ label: m.dashboard_stat_silver(), value: c.silver, format: formatSilverShort },
		{ label: m.dashboard_col_rate(), value: c.rate, format: formatSilverShort },
	]);

	function changeText(change: number | null, format: (n: number) => string): string {
		if (change === null) return "—";
		const size = format(Math.abs(change));
		// A change too small to show is no change.
		if (size === format(0)) return "=";
		return (change > 0 ? "+" : "−") + size;
	}
</script>

{#snippet row(label: string, value: CompareValue, format: (n: number) => string, neutral = false)}
	{@const change = changeText(value.change, format)}
	<tr>
		<th scope="row">{label}</th>
		<td>{value.older === null ? "—" : format(value.older)}</td>
		<td>{value.newer === null ? "—" : format(value.newer)}</td>
		<td class="change" class:up={!neutral && change.startsWith("+")} class:down={!neutral && change.startsWith("−")}>{change}</td>
	</tr>
{/snippet}

<div class="compare">
	<dl class="who">
		<div><dt>{m.dashboard_compare_older()}</dt><dd>{names.older}<span>{lines.older}</span></dd></div>
		<div><dt>{m.dashboard_compare_newer()}</dt><dd>{names.newer}<span>{lines.newer}</span></dd></div>
	</dl>
	<table aria-label={m.dashboard_compare_title(names)}>
		<thead>
			<tr>
				<td></td>
				<th scope="col"><span class="age">{m.dashboard_compare_older()}</span></th>
				<th scope="col"><span class="age">{m.dashboard_compare_newer()}</span></th>
				<th scope="col"><span class="age">{m.dashboard_compare_change()}</span></th>
			</tr>
		</thead>
		<tbody>
			{#each FIGURES as f (f.label)}{@render row(f.label, f.value, f.format, f.neutral)}{/each}
		</tbody>
	</table>
	<div class="items-head">
		<h4>{m.dashboard_compare_items()}</h4>
		{#if c.itemsPerHour && items.length > 0}
			<ChipGroup
				look="track"
				label={m.dashboard_compare_items_aria()}
				items={[
					{ id: "total", label: m.dashboard_chart_total() },
					{ id: "hour", label: m.dashboard_compare_per_hour() },
				]}
				value={perHour ? "hour" : "total"}
				onSelect={(id) => dashboardComparePerHourStore.set(id === "hour")}
			/>
		{/if}
	</div>
	{#if items.length === 0}
		<p class="note">{m.dashboard_compare_no_items()}</p>
	{:else}
		{#if !c.itemsPerHour}<p class="note">{m.dashboard_compare_too_short()}</p>{/if}
		<table aria-label={m.dashboard_compare_items()}>
			<tbody>
				{#each shown as item (item.name)}{@render row(item.name, rounded(item), formatNumber)}{/each}
			</tbody>
		</table>
		{#if items.length > ROWS_SHOWN}
			<button type="button" class="dash-link" aria-expanded={showAll} onclick={() => (showAll = !showAll)}>
				{showAll ? m.dashboard_show_fewer() : m.item_panel_show_all({ count: items.length })}
			</button>
		{/if}
	{/if}
</div>

<style>
	.compare {
		margin-bottom: 8px;
		padding: 8px 10px;
		border: 1px solid var(--gold-line);
		border-radius: 8px;
		background: var(--gold-wash);
	}
	.who { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 6px; }
	.who div { min-width: 0; }
	dt, .age {
		color: var(--ink-muted);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-meta);
	}
	dd { font-weight: var(--fw-title); overflow-wrap: anywhere; }
	dd span {
		display: block;
		color: var(--ink-muted);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-meta);
	}
	/* Equal figure columns in both tables, so they line up. */
	table { width: 100%; table-layout: fixed; border-collapse: collapse; }
	tr { border-top: 1px solid var(--hairline); }
	thead tr { border-top: 0; }
	:is(td, th) { padding: 4px 0 4px 6px; text-align: right; vertical-align: baseline; }
	:is(td, th):first-child { width: 34%; padding-left: 0; }
	th[scope="row"] { text-align: left; font-weight: var(--fw-title); overflow-wrap: anywhere; }
	tbody td {
		font-family: "IBM Plex Mono", monospace;
		font-size: var(--fs-meta);
		font-weight: var(--fw-strong);
		overflow-wrap: anywhere;
	}
	.change { color: var(--ink-muted); }
	.change.up { color: var(--live-ink); }
	.change.down { color: hsl(var(--destructive)); }
	.items-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; margin: 8px 0 4px; }
	h4 { color: var(--gold-ink); font-weight: var(--fw-title); }
	.note { color: var(--ink-muted); font-size: var(--fs-meta); line-height: var(--lh-meta); padding-bottom: 4px; }
	/* A narrow card: the name gets its own line above its figures. */
	@container dash (max-width: 459px) {
		tbody tr { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 3px 0; }
		tbody th[scope="row"] { grid-column: 1 / -1; width: auto; padding: 0; }
		tbody td { padding: 0; }
		thead tr { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
		thead td { display: none; }
		thead th { padding: 0; }
	}
</style>
