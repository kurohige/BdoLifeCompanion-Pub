<script lang="ts">
	// "What earns the most": the activities, or the spots, recipes or barter tiers of one activity.
	// Narrow: name and main figure, one line under it, a bar. From 720 px: columns.
	// The bars and the two layouts are for the eye; a screen reader gets one sentence per row.
	import DashCard from "./DashCard.svelte";
	import { earningsMetric, type ActivityType, type DashboardTab, type EarningRow } from "$lib/services/dashboard-data";
	import { type ChartPalette, ACTIVITY_LABELS, formatSilverShort } from "$lib/constants/chart-theme";
	import { formatHoursMinutes, formatNumber } from "$lib/utils/format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { sessionsText, craftsWithoutSilverText } from "./labels";
	import { m } from "$lib/paraglide/messages";

	interface Props {
		palette: ChartPalette;
		rows: EarningRow[];
		tab: DashboardTab;
		/** Some routes of the range have silver but no trades, so no tier. */
		hasUntiered: boolean;
		onPick: (activity: ActivityType) => void;
	}
	let { palette, rows, tab, hasUntiered, onPick }: Props = $props();

	const ROWS_SHOWN = 6;
	let showAll = $state(false);
	const shown = $derived(showAll ? rows : rows.slice(0, ROWS_SHOWN));
	const byRate = $derived(earningsMetric(tab) === "rate");

	interface Cell {
		text: string;
		loss?: boolean;
		/** A remark in place of a figure ("no time logged"). */
		remark?: boolean;
	}

	const heads = $derived(
		byRate
			? [m.dashboard_stat_time(), m.dashboard_stat_sessions(), m.dashboard_stat_silver(), m.dashboard_col_share(), m.dashboard_col_rate()]
			: tab === "crafting"
				? [m.dashboard_col_amount(), m.dashboard_stat_sessions(), m.dashboard_col_share(), m.dashboard_stat_silver()]
				: [m.dashboard_col_amount(), m.dashboard_col_share(), m.dashboard_stat_silver()],
	);
	const nameHead = $derived(
		tab === "all" ? m.dashboard_col_activity() : tab === "crafting" ? m.dashboard_col_recipe() : tab === "bartering" ? m.dashboard_col_tier() : m.dashboard_col_spot(),
	);

	function nameOf(row: EarningRow): string {
		if (tab === "all") return ACTIVITY_LABELS[row.activity];
		if (row.tier === "SP") return "SP"; // the mark the Bartering screens use
		if (row.tier !== undefined) return m.dashboard_tier_row({ tier: row.tier });
		return row.name;
	}

	/** A craft saved without silver. A tier with 0 is a real 0: the first tiers sell for nothing. */
	const noSilver = (row: EarningRow) => tab === "crafting" && row.silver === 0;
	const silverCell = (value: number): Cell => ({ text: formatSilverShort(value), loss: value < 0 });
	/** Some crafts of the row have no silver: its sum is a floor, not the whole. */
	const partial = (row: EarningRow) => row.withoutSilver > 0 && row.silver !== 0;
	const rowSilverCell = (row: EarningRow): Cell => {
		const cell = silverCell(row.silver);
		return partial(row) ? { ...cell, text: m.dashboard_silver_partial({ amount: cell.text }) } : cell;
	};

	/** Why a row has no silver per hour. */
	const noRateText = (row: EarningRow) => (row.durationSeconds > 0 ? m.dashboard_too_short() : m.dashboard_no_time());

	/** The figures after the name, in the order of `heads`; the last one is what the table is sorted by. */
	function cellsOf(row: EarningRow): Cell[] {
		const share: Cell = {
			text: row.share === null ? "—" : row.share.toLocaleString(getCurrentLocale(), { style: "percent", maximumFractionDigits: 0 }),
		};
		const sessions: Cell = { text: formatNumber(row.sessions) };
		if (byRate) {
			return [
				{ text: row.durationSeconds > 0 ? formatHoursMinutes(row.durationSeconds) : "—" },
				sessions,
				rowSilverCell(row),
				share,
				row.silverPerHour === null ? { text: noRateText(row), remark: true } : silverCell(row.silverPerHour),
			];
		}
		const amount: Cell = { text: formatNumber(row.amount) };
		const silver = noSilver(row) ? { text: m.dashboard_no_silver(), remark: true } : rowSilverCell(row);
		return tab === "crafting" ? [amount, sessions, share, silver] : [amount, share, silver];
	}

	/** The line under the name at a narrow width. */
	function lineOf(row: EarningRow): Cell[] {
		const sessions: Cell = { text: sessionsText(row.sessions) };
		if (byRate) {
			const time: Cell = { text: formatHoursMinutes(row.durationSeconds) };
			if (row.silverPerHour !== null) return [time, rowSilverCell(row)];
			if (row.durationSeconds > 0) return [time, rowSilverCell(row), { text: noRateText(row) }];
			// Crafts are often saved without silver: "0" would read as nothing earned.
			return [row.silver === 0 ? sessions : rowSilverCell(row), { text: noRateText(row) }];
		}
		const amount: Cell = { text: `×${formatNumber(row.amount)}` };
		if (noSilver(row)) return [amount, { text: m.dashboard_no_silver() }];
		if (partial(row)) return [amount, sessions, { text: craftsWithoutSilverText(row.withoutSilver), remark: true }];
		return tab === "crafting" ? [amount, sessions] : [amount];
	}

	function usesOf(row: EarningRow): string | null {
		return row.uses ? m.crafting_match_uses({ name: row.uses }) : null;
	}

	function summaryOf(row: EarningRow): string {
		const uses = usesOf(row);
		return [nameOf(row) + (uses ? ` (${uses})` : ""), ...cellsOf(row).map((c, i) => `${heads[i]}: ${c.text}`)].join(", ");
	}
</script>

{#snippet figures(row: EarningRow)}
	{@const cells = cellsOf(row)}
	{@const main = cells[cells.length - 1]}
	{@const uses = usesOf(row)}
	<span class="name">
		{#if tab === "all"}<i style:background={palette.activities[row.activity]}></i>{/if}
		<span class="label" title={nameOf(row)}>{nameOf(row)}</span>
		{#if uses}<span class="meta only-wide">{uses}</span>{/if}
	</span>
	<span class="main mono only-narrow" class:text-destructive={main.loss}>{main.remark ? "—" : main.text}</span>
	{#each cells as cell, i (i)}
		<span class="cell only-wide {cell.remark ? 'meta' : 'mono'}" class:text-destructive={cell.loss}>{cell.text}</span>
	{/each}
	<span class="line meta only-narrow">
		{#if uses}{uses}{" · "}{/if}{#each lineOf(row) as part, i (i)}{#if i > 0}{" · "}{/if}<span class:text-destructive={part.loss}>{part.text}</span>{/each}
	</span>
	{#if row.bar !== null}
		<span class="bar"><b style:width="{row.bar * 100}%" style:background={palette.activities[row.activity]}></b></span>
	{/if}
{/snippet}

<DashCard title={m.dashboard_earns_title()} id="dash-earns">
	{#snippet aside()}
		<span class="meta only-narrow" aria-hidden="true">{byRate ? m.dashboard_unit_rate() : m.dashboard_unit_silver()}</span>
	{/snippet}

	<div class:marked={tab === "all"} style:--cols={byRate ? "90px 80px 90px 70px 150px" : tab === "crafting" ? "90px 80px 70px 150px" : "90px 70px 150px"}>
		<div class="row heads meta only-wide" aria-hidden="true">
			<span>{nameHead}</span>
			{#each heads as head, i (i)}<span class="cell">{head}</span>{/each}
		</div>
		<ul>
			{#each shown as row (row.key)}
				<li>
					{#if tab === "all"}
						<button type="button" class="row" aria-label={summaryOf(row)} onclick={() => onPick(row.activity)}>
							{@render figures(row)}
						</button>
					{:else}
						<span class="sr-only">{summaryOf(row)}</span>
						<div class="row" aria-hidden="true">{@render figures(row)}</div>
					{/if}
				</li>
			{/each}
		</ul>
	</div>

	{#if tab === "bartering" && hasUntiered}
		<p class="meta note">{m.dashboard_tiers_note()}</p>
	{/if}
	{#if rows.length > ROWS_SHOWN}
		<button type="button" class="dash-link" aria-expanded={showAll} onclick={() => (showAll = !showAll)}>
			{showAll ? m.dashboard_show_fewer() : m.dashboard_show_all()}
		</button>
	{/if}
</DashCard>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.meta {
		font-family: "IBM Plex Sans", sans-serif;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-meta);
		color: var(--ink-muted);
	}
	.mono {
		font-family: "IBM Plex Mono", monospace;
		font-weight: var(--fw-strong);
	}
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: 10px;
		width: 100%;
		padding: 6px 0 7px;
		text-align: left;
		border-top: 1px solid var(--hairline);
		font-weight: var(--fw-title);
		color: var(--ink);
	}
	button.row {
		cursor: pointer;
	}
	button.row:is(:hover, :focus-visible) {
		background: var(--gold-wash);
	}
	button.row:focus-visible {
		border-radius: 6px;
	}
	.name {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}
	.name i {
		flex: none;
		width: 9px;
		height: 9px;
		border-radius: 3px;
	}
	.label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.line {
		grid-column: 1 / -1;
	}
	.bar {
		grid-column: 1 / -1;
		height: 4px;
		margin-top: 4px;
		overflow: hidden;
		background: var(--hairline);
		border-radius: 2px;
	}
	.bar b {
		display: block;
		height: 100%;
		border-radius: inherit;
	}
	.marked .line,
	.marked .bar {
		margin-left: 16px;
	}
	/* Beats the muted and ink colours above: a loss is rust wherever it is written. */
	.row .text-destructive {
		color: hsl(var(--destructive));
	}
	.only-wide {
		display: none;
	}
	.note {
		padding-top: 6px;
		border-top: 1px solid var(--hairline);
	}

	@container dash (min-width: 720px) {
		.only-narrow {
			display: none;
		}
		.only-wide {
			display: block;
		}
		.row {
			grid-template-columns: minmax(0, 1fr) var(--cols);
			column-gap: 0;
		}
		.heads {
			display: grid;
			padding: 0 0 4px;
			border-top: none;
			font-weight: var(--fw-meta);
			color: var(--ink-muted);
			font-variant-numeric: tabular-nums;
		}
		.cell {
			text-align: right;
		}
	}
</style>
