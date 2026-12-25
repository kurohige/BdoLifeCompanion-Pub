<script lang="ts">
	// Page the saved history so even very old entries remain accessible with bounded DOM work.
	// "Compare" turns the rows into picks and shows two sessions side by side (SessionCompare).
	import { tick } from "svelte";
	import { openPicture } from "$lib/stores/picture-request";
	import DashCard from "./DashCard.svelte";
	import SessionCompare from "./SessionCompare.svelte";
	import { canCompare, compareSessions, sessionKeys, togglePick } from "$lib/services/session-compare";
	import { dashboardCompareStore, dashboardComparePicksStore } from "$lib/stores/dashboard";
	import { dayLabelKind, type ActivityType, type DashboardSession } from "$lib/services/dashboard-data";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { formatHoursMinutes, formatNumber } from "$lib/utils/format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { m } from "$lib/paraglide/messages";

	interface Props {
		/** Newest first, already of one activity (or all). */
		sessions: DashboardSession[];
		/** Of every activity: a pick stays when the activity filter hides its row. */
		allSessions: DashboardSession[];
		now: Date;
	}
	let { sessions, allSessions, now }: Props = $props();

	const ROWS_SHOWN = 3;
	/** More rows to pick from at once. */
	const ROWS_COMPARING = 6;
	let showAll = $state(false);
	const PAGE_SIZE = 25;
	let page = $state(0);
	let list: HTMLUListElement;
	const canPick = $derived(allSessions.filter(canCompare).length >= 2);
	const comparing = $derived($dashboardCompareStore && canPick);
	const listed = $derived(comparing ? sessions.filter(canCompare) : sessions);
	const byKey = $derived(comparing ? sessionKeys(allSessions.filter(canCompare)) : new Map<string, DashboardSession>());
	const keyOf = $derived(new Map([...byKey].map(([key, s]) => [s, key])));
	// A deleted session leaves the picks by itself.
	const picks = $derived($dashboardComparePicksStore.filter((key) => byKey.has(key)));
	const comparison = $derived(picks.length === 2 ? compareSessions(byKey.get(picks[0])!, byKey.get(picks[1])!) : null);
	const pages = $derived(Math.ceil(listed.length / PAGE_SIZE));
	const current = $derived(Math.max(0, Math.min(page, pages - 1)));
	const shown = $derived(showAll
		? listed.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
		: listed.slice(0, comparing ? ROWS_COMPARING : ROWS_SHOWN));

	async function move(to: number) {
		page = to;
		await tick();
		if (list) list.scrollTop = 0;
	}

	let result = $state<HTMLElement | null>(null);
	/** The result opens above the rows, where a long list would hide it: bring it into view. */
	async function pick(key: string) {
		dashboardComparePicksStore.set(togglePick(picks, key));
		await tick();
		result?.scrollIntoView({ block: "start" });
	}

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
		<span class="actions">
		{#if canPick}
			<button type="button" class="dash-link" aria-pressed={comparing} onclick={() => { page = 0; dashboardCompareStore.set(!comparing); }}>
				{comparing ? m.dashboard_compare_done() : m.dashboard_compare()}
			</button>
		{/if}
		{#if listed.length > (comparing ? ROWS_COMPARING : ROWS_SHOWN)}
			<button type="button" class="dash-link" aria-expanded={showAll} onclick={() => { page = 0; showAll = !showAll; }}>
				{showAll ? m.dashboard_show_fewer() : m.dashboard_show_all()}
			</button>
		{/if}
		</span>
	{/snippet}
	{#if comparing}
		<p class="hint" role="status">{picks.length === 0 ? m.dashboard_compare_pick_two() : picks.length === 1 ? m.dashboard_compare_pick_one() : ""}</p>
		{#if comparison}
			<div class="result" bind:this={result}>
			<SessionCompare
				{comparison}
				names={{ older: nameOf(comparison.older), newer: nameOf(comparison.newer) }}
				lines={{ older: whenOf(comparison.older) ?? "", newer: whenOf(comparison.newer) ?? "" }}
			/>
			</div>
		{/if}
	{/if}
	{#if showAll && pages > 1}
		<div class="pager">
			<button type="button" class="dash-link" disabled={current === 0} onclick={() => move(current - 1)}>{m.recap_newer()}</button>
			<span aria-live="polite">{m.manual_session_page({ page: current + 1, total: pages })}</span>
			<button type="button" class="dash-link" disabled={current + 1 >= pages} onclick={() => move(current + 1)}>{m.recap_older()}</button>
		</div>
	{/if}
	<ul bind:this={list} class:open={showAll}>
		<!-- Each projection is distinct even when two logs reuse the same ID. -->
		{#each shown as session (session)}
			{@const key = keyOf.get(session)}
			{@const picked = key !== undefined && picks.includes(key)}
			<li class:pickable={comparing} class:picked>
				{#if comparing && key !== undefined}
					<input type="checkbox" checked={picked} aria-label={`${nameOf(session)}, ${lineOf(session)}`}
						onchange={() => pick(key)} />
				{/if}
				<span class="activity-icon"><img src={ICONS[session.activity]} alt="" class="w-6 h-6" /></span>
				<span class="text">
					<span class="name" title={nameOf(session)}>{nameOf(session)}</span>
					<span class="line">{lineOf(session)}</span>
				</span>
				{#if session.silver !== 0}
					<span class="silver" class:text-destructive={session.silver < 0}>{session.silver > 0 ? "+" : ""}{formatSilverShort(session.silver)}</span>
				{/if}
				{#if session.picture && !comparing}
					{@const source = session.picture}
					<button type="button" class="dash-link share" onclick={() => openPicture(source)}
						aria-label={m.recap_share_named({ name: nameOf(session), date: whenOf(session) ?? "" })}>
						{m.recap_share()}
					</button>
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
	.pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding-block: 6px; }
	.pager button:disabled { opacity: 0.5; cursor: default; }
	.share { flex: none; }
	.actions { display: flex; flex-wrap: wrap; gap: 0 14px; }
	.hint { color: var(--ink-muted); font-size: var(--fs-meta); line-height: var(--lh-meta); }
	.hint:not(:empty) { padding-bottom: 4px; }
	/* Clear of the sticky filter bar. */
	.result { scroll-margin-top: 64px; }
	.pickable { position: relative; }
	.pickable:hover, .picked { background: var(--gold-wash); }
	/* The whole row is the checkbox's target. */
	.pickable input { flex: none; width: 16px; height: 16px; accent-color: var(--gold-ink); cursor: pointer; }
	.pickable input::after { content: ""; position: absolute; inset: 0; cursor: pointer; }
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
