<script lang="ts">
	// Silver per day, or its running total, one line per activity. The legend is HTML, so it wraps
	// and follows the app's font settings.
	import { Chart, LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip } from "chart.js";
	import {
		type ChartPalette,
		ACTIVITY_DASH,
		ACTIVITY_LABELS,
		CHART_FONT,
		createGradient,
		dateTicks,
		formatChartDate,
		formatChartWeekday,
		formatSilverShort,
	} from "$lib/constants/chart-theme";
	import { chartShowsYear, type DailySilver } from "$lib/services/dashboard-data";
	import type { DashboardChartMode } from "$lib/stores/dashboard";

	Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip);

	interface Props {
		palette: ChartPalette;
		data: DailySilver;
		mode: DashboardChartMode;
		/** 7 days: the axis names weekdays. */
		weekdays: boolean;
		/** All activities: one line each, with a legend. Else one filled line. */
		legend: boolean;
		label: string;
	}
	let { palette, data, mode, weekdays, legend, label }: Props = $props();

	let canvas: HTMLCanvasElement | undefined = $state();

	$effect(() => {
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		const { days } = data;
		const withYear = chartShowsYear(days, new Date());
		const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const height = canvas.clientHeight || 190;

		const chart = new Chart(ctx, {
			type: "line",
			data: {
				labels: days,
				datasets: data.series.map(({ activity, perDay, total }) => ({
					label: ACTIVITY_LABELS[activity],
					data: mode === "day" ? perDay : total,
					borderColor: palette.activities[activity],
					backgroundColor: legend ? "transparent" : createGradient(ctx, palette.activities[activity], height),
					borderWidth: 2,
					borderDash: ACTIVITY_DASH[activity],
					// A long All time has a dot on every pixel otherwise.
					pointRadius: days.length > 60 ? 0 : 2.5,
					pointHoverRadius: 4,
					pointHoverBackgroundColor: palette.activities[activity],
					pointHoverBorderColor: palette.tooltipText,
					pointBackgroundColor: palette.activities[activity],
					pointBorderColor: palette.activities[activity],
					fill: !legend,
				})),
			},
			options: {
				responsive: true,
				maintainAspectRatio: false,
				animation: reducedMotion ? false : { duration: 600, easing: "easeOutCubic" },
				interaction: { mode: "index", intersect: false },
				plugins: {
					tooltip: {
						backgroundColor: palette.tooltipBg,
						borderColor: palette.tooltipBorder,
						borderWidth: 1,
						titleColor: palette.tooltipText,
						bodyColor: palette.tooltipText,
						titleFont: { size: 12.5 },
						bodyFont: { size: 12.5 },
						callbacks: {
							title: (items) => formatChartDate(days[items[0]?.dataIndex] ?? "", withYear),
							label: (item) => `${item.dataset.label}: ${formatSilverShort(item.parsed.y ?? 0)}`,
						},
					},
				},
				scales: {
					x: {
						// One day (Today) sits in the middle instead of on the axis.
						offset: days.length === 1,
						grid: { display: false },
						ticks: weekdays
							? {
									...dateTicks(palette),
									autoSkipPadding: 4,
									// Eight days start and end on the same weekday: the first one gets its date, without
									// a year: one long label makes the chart skip most of the weekdays.
									callback: (_value, i) => (i === 0 && days.length > 7 ? formatChartDate(days[i]) : formatChartWeekday(days[i])),
								}
							: dateTicks(palette, withYear),
					},
					y: {
						beginAtZero: true,
						border: { display: false },
						grid: { color: palette.gridLines },
						ticks: {
							color: palette.tickLabels,
							font: CHART_FONT,
							maxTicksLimit: 5,
							callback: (value) => formatSilverShort(Number(value)),
						},
					},
				},
			},
		});
		return () => chart.destroy();
	});
</script>

{#if legend}
	<ul class="legend">
		{#each data.series as { activity } (activity)}
			<li><i style:background={palette.activities[activity]}></i>{ACTIVITY_LABELS[activity]}</li>
		{/each}
	</ul>
{/if}
<div class="chart" role="img" aria-label={label}>
	<canvas bind:this={canvas}></canvas>
</div>

<style>
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin: 0 0 8px;
		padding: 6px 0 0;
		border-top: 1px solid var(--hairline);
		color: var(--ink-muted);
		list-style: none;
		font-size: var(--fs-meta);
		line-height: 1.5;
		font-weight: var(--fw-body);
	}
	.legend li {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	.legend i {
		flex: none;
		width: 9px;
		height: 9px;
		border-radius: 3px;
	}
	.chart {
		position: relative;
		width: 100%;
		height: 150px;
	}
	@container dash (min-width: 720px) {
		.chart {
			height: 190px;
		}
	}
</style>
