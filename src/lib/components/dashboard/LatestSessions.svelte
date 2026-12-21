<script lang="ts">
	// The last sessions of the picked activity, whatever the range is. "Show all" opens up to 100 in place.
	import DashCard from "./DashCard.svelte";
	import { dayLabelKind, type ActivityType, type DashboardSession } from "$lib/services/dashboard-data";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { formatHoursMinutes, formatNumber } from "$lib/utils/format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { m } from "$lib/paraglide/messages";

	interface Props {
		/** Newest first, already of one activity (or all). */
		sessions: DashboardSession[];
		now: Date;
	}
	let { sessions, now }: Props = $props();

	const ROWS_SHOWN = 3;
	let showAll = $state(false);
	const shown = $derived(sessions.slice(0, showAll ? 100 : ROWS_SHOWN));

	const ICONS: Record<ActivityType, string> = {
		grinding: "/icons/grinding.png",
		hunting: "/icons/grinding.png",
		bartering: "/icons/bartering.png",
		crafting: "/icons/crafting.png",
	};

	function nameOf(s: DashboardSession): string {
		return s.name || (s.activity === "bartering" ? m.dashboard_barter_route() : "—");
	}

	function whenOf(s: DashboardSession): string | null {
		const kind = dayLabelKind(s.at, now);
		if (kind === null) return null;
		const locale = getCurrentLocale();
		const date = new Date(s.at);
		const day =
			kind === "today"
				? m.dashboard_range_today()
				: kind === "yesterday"
					? m.dashboard_yesterday()
					: date.toLocaleDateString(locale, {
							month: "short",
							day: "numeric",
							year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
						});
		// h23, not hour12: false, which writes midnight as 24:05 in English.
		return `${day} ${date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
	}

	/** "Today 21:40 · 1h 02m", or the amount for a craft. It only breaks after a dot, never inside "1h 02m". */
	function lineOf(s: DashboardSession): string {
		return [
			whenOf(s),
			s.uses ? m.crafting_match_uses({ name: s.uses }) : null,
			s.activity === "crafting" ? `×${formatNumber(s.amount)}` : s.durationSeconds > 0 ? formatHoursMinutes(s.durationSeconds) : null,
		]
			.filter((part) => part !== null)
			.map((part) => part.replaceAll(" ", "\u00a0"))
			.join("\u00a0· ");
	}
</script>

<DashCard title={m.dashboard_latest_title()}>
	{#snippet aside()}
		{#if sessions.length > ROWS_SHOWN}
			<button type="button" class="dash-link" aria-expanded={showAll} onclick={() => (showAll = !showAll)}>
				{showAll ? m.dashboard_show_fewer() : m.dashboard_show_all()}
			</button>
		{/if}
	{/snippet}
	<ul class:open={showAll}>
		<!-- By position: an id can be in two logs. -->
		{#each shown as session, i (i)}
			<li>
				<span class="activity-icon"><img src={ICONS[session.activity]} alt="" class="w-6 h-6" /></span>
				<span class="text">
					<span class="name" title={nameOf(session)}>{nameOf(session)}</span>
					<span class="line">{lineOf(session)}</span>
				</span>
				{#if session.silver !== 0}
					<span class="silver" class:text-destructive={session.silver < 0}>{session.silver > 0 ? "+" : ""}{formatSilverShort(session.silver)}</span>
				{/if}
			</li>
		{/each}
	</ul>
</DashCard>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	/* 100 rows would push the blocks below it far out of reach, so the open list scrolls in its card. */
	.open {
		max-height: 420px;
		overflow-y: auto;
		padding-right: 6px;
	}
	li {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px 0;
		border-top: 1px solid var(--hairline);
	}
	.text {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}
	.activity-icon {
		flex: none;
		padding: 2px;
		border: 1px solid var(--gold-line);
		background: var(--gold-wash);
		border-radius: 6px;
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: var(--fw-title);
	}
	.line {
		overflow-wrap: anywhere;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		font-weight: var(--fw-meta);
		color: var(--ink-muted);
	}
	.silver {
		flex: none;
		font-family: "IBM Plex Mono", monospace;
		font-weight: var(--fw-strong);
	}
	.silver:not(.text-destructive) { color: var(--live-ink); }
</style>
