<!--
	Medium widget — 460×150 (spec 8c). Three overlay cards (SESSION ring ·
	NEXT BOSS with the last kill pinned · single soonest NEXT RESET) plus the
	20px control column. Medium never grows: at five minutes the boss card
	recolours in place. "Spawn after next" is deliberately gone.
-->
<script lang="ts">
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import {
		settingsStore,
		selectedSpotStore,
		grindingTimerStore,
		grindingTimerDisplay,
		grindingTimerProgress,
		startGrindingTimer,
		pauseGrindingTimer,
		resumeGrindingTimer,
		nextBossSpawn,
		previousBossSpawn,
		previousBossNames,
		getBossNames,
	} from "$lib/stores";
	import { tickStore, formatCountdownClock } from "$lib/stores/boss-timer";
	import WindowControls from "./ui/WindowControls.svelte";
	import { idleFade } from "$lib/utils/idle-fade";
	import { BOSSES } from "$lib/constants/boss-data";
	import { getRegionUtcOffset } from "$lib/utils/dst";
	import { m } from "$lib/paraglide/messages";
	import { formatResetCountdown } from "$lib/utils/reset";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";

	const appWindow = getCurrentWindow();

	async function startDrag(e: MouseEvent) {
		if (e.button === 0 && !(e.target as HTMLElement).closest("button")) {
			await appWindow.startDragging();
		}
	}

	// ── Boss ──
	const primaryBoss = $derived(
		$nextBossSpawn ? (BOSSES[$nextBossSpawn.spawn.bosses[0]] ?? null) : null
	);
	const bossNames = $derived($nextBossSpawn ? getBossNames($nextBossSpawn.spawn, " · ") : "");
	const bossCountdown = $derived($nextBossSpawn ? formatCountdownClock($nextBossSpawn.remainingMs) : "—");
	const spawnState = $derived.by(() => {
		const ms = $nextBossSpawn?.remainingMs;
		if (ms == null) return "teal";
		if (ms <= 5 * 60_000) return "rust";
		if (ms <= 15 * 60_000) return "amber";
		return "teal";
	});
	const spawningSoon = $derived(spawnState === "rust" && $nextBossSpawn != null);

	// Last kill: honours show_last_kill; localised "2h 5m ago". It is the first
	// line to go when the card is short (container query below) — the next
	// boss's name is the line that survives.
	function agoText(ms: number): string {
		const totalMin = Math.floor(ms / 60_000);
		if (totalMin < 1) return m.boss_just_now();
		const h = Math.floor(totalMin / 60);
		const d = Math.floor(h / 24);
		const elapsed = h < 1 ? `${totalMin}m` : h < 24 ? `${h}h ${totalMin % 60}m` : `${d}d ${h % 24}h`;
		return m.boss_elapsed_ago({ elapsed });
	}
	const lastKillAgo = $derived($previousBossSpawn ? agoText($previousBossSpawn.elapsedMs) : "");
	const showLastKill = $derived(!!$previousBossSpawn && $settingsStore.show_last_kill);

	// ── Session ring ──
	const hasTimer = $derived(
		$grindingTimerStore.isRunning || $grindingTimerStore.isPaused ||
		$grindingTimerStore.minutes > 0 || $grindingTimerStore.seconds > 0
	);
	const ringPct = $derived.by(() => {
		if (!$grindingTimerStore.isRunning && !$grindingTimerStore.isPaused) return 0;
		return Math.round((1 - $grindingTimerProgress) * 100);
	});
	function handleTimerToggle() {
		if ($grindingTimerStore.isRunning) pauseGrindingTimer();
		else if ($grindingTimerStore.isPaused) resumeGrindingTimer();
		else if (hasTimer) startGrindingTimer();
	}

	// ── Single soonest reset ──
	type Region = "EU" | "NA" | "SEA" | "SA" | "MENA";
	// MENA's node war hour is not known: no node war candidate there rather than a guessed hour.
	const NODE_WAR_HOUR: Record<Region, number | null> = { NA: 18, EU: 20, SEA: 21, SA: 21, MENA: null };
	function getNextDaily(now: Date): Date { const t = new Date(now); t.setUTCHours(0,0,0,0); t.setUTCDate(t.getUTCDate()+1); return t; }
	function getNextWeekly(now: Date): Date { const t = new Date(now); t.setUTCHours(0,0,0,0); const d=(7-t.getUTCDay())%7||7; t.setUTCDate(t.getUTCDate()+d); return t; }
	function getNextWar(region: Region, now: Date, lh: number, satOnly: boolean): Date {
		for(let i=0;i<8;i++){const c=new Date(now);c.setUTCDate(c.getUTCDate()+i);const off=getRegionUtcOffset(region,c);const utcH=((lh-off)+24)%24;const t=new Date(c);t.setUTCHours(utcH,0,0,0);if(utcH<lh&&region==="NA")t.setUTCDate(t.getUTCDate()+1);if(t.getTime()<=now.getTime())continue;const ld=new Date(t.getTime()+off*3600000).getUTCDay();if(satOnly?ld===6:ld!==6)return t;}
		return new Date(now.getTime()+604800000);
	}
	const nextReset = $derived.by(() => {
		const now = new Date($tickStore);
		const r = ($settingsStore.server_region ?? "NA") as Region;
		const warHour = NODE_WAR_HOUR[r] ?? null;
		const candidates = [
			{ label: m.medium_reset_daily(), at: getNextDaily(now) },
			{ label: m.medium_reset_weekly(), at: getNextWeekly(now) },
			...(warHour === null ? [] : [{ label: m.medium_reset_node_war(), at: getNextWar(r, now, warHour, false) }]),
		];
		candidates.sort((a, b) => a.at.getTime() - b.at.getTime());
		const soonest = candidates[0];
		const ms = soonest.at.getTime() - now.getTime();
		const countdown = formatResetCountdown(ms);
		const localTime = soonest.at.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });
		return { label: soonest.label, countdown, subline: m.medium_reset_local({ time: localTime }) };
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div role="banner" onmousedown={startDrag} use:idleFade class="med-shell modern-gold state-{spawnState}">

	<!-- SESSION -->
	<div class="med-card items-center">
		<span class="med-eyebrow">{m.medium_card_session()}</span>
		<!-- "session-ring", not "ring": that name is a Tailwind utility (a blue 3px box-shadow) -->
		<div class="session-ring" style="background: conic-gradient(var(--gold-ink) 0 {ringPct}%, var(--overlay-chip) {ringPct}% 100%)">
			<div class="ring-hole">
				{$grindingTimerStore.isFinished ? m.medium_timer_done() : $grindingTimerDisplay}
			</div>
		</div>
		{#if $selectedSpotStore}
			<div class="place-row">
				<img src="/icons/grinding.png" alt="" class="h-[17px] w-auto flex-none object-contain" />
				<span class="place-name">{$selectedSpotStore.name}</span>
			</div>
		{/if}
		{#if hasTimer}
			<button onclick={handleTimerToggle} class="pause-chip">
				{#if $grindingTimerStore.isRunning}
					<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><rect x="1.2" y="1" width="1.9" height="6" rx="0.5" fill="currentColor" /><rect x="4.9" y="1" width="1.9" height="6" rx="0.5" fill="currentColor" /></svg>
				{:else}
					<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M2.2 1.3v5.4L6.6 4z" fill="currentColor" stroke="currentColor" stroke-width="0.6" stroke-linejoin="round" /></svg>
				{/if}
				<span>{$grindingTimerStore.isRunning ? m.medium_timer_pause() : m.medium_timer_play()}</span>
			</button>
		{/if}
	</div>

	<!-- NEXT BOSS -->
	<div class="med-card med-card-boss items-center {spawningSoon ? 'boss-soon' : ''}">
		<span class="med-eyebrow {spawningSoon ? 'eyebrow-rust' : ''}">
			{spawningSoon ? m.medium_spawning_soon() : m.medium_card_next_boss()}
		</span>
		<div class="portrait-wrap">
			<div class="boss-portrait">
				{#if primaryBoss}
					<img src={primaryBoss!.image} alt={primaryBoss!.name}
						class="w-full h-full object-cover" />
				{:else}
					<img src="/logo.png" alt="" class="w-full h-full object-contain p-1" />
				{/if}
			</div>
			{#if primaryBoss?.isRare}<span class="rare-mark">{m.boss_rare_mark()}</span>{/if}
		</div>
		<!-- Countdown and the names it counts down to read as one unit -->
		<div class="boss-countdown">{bossCountdown}</div>
		<span class="boss-names" title={bossNames || undefined}>{bossNames || m.mini_no_boss()}</span>
		{#if showLastKill}
			<div class="last-kill" title={m.strip_last_kill({ names: $previousBossNames, ago: lastKillAgo })}>
				<span class="last-kill-name">{$previousBossNames}</span>
				<span class="last-kill-ago">{lastKillAgo}</span>
			</div>
		{/if}
	</div>

	<!-- NEXT RESET -->
	<div class="med-card">
		<span class="med-eyebrow text-center">{m.medium_card_next_reset()}</span>
		<div class="flex-1 flex flex-col items-center justify-center gap-1">
			<div class="reset-label">{nextReset.label}</div>
			<div class="reset-countdown">{nextReset.countdown}</div>
			<div class="reset-subline">{nextReset.subline}</div>
		</div>
	</div>

	<!-- Controls column -->
	<div class="wc-col">
		<WindowControls variant="medium" />
	</div>
</div>

<style>
	.med-shell {
		box-sizing: border-box;
		width: 100%;
		height: 100%;
		display: flex;
		gap: 6px;
		padding: 6px;
		background: var(--overlay-paper);
		border-radius: 10px;
		box-shadow: var(--shadow-overlay);
		color: var(--ink);
		overflow: hidden;
		cursor: move;
		user-select: none;
		transition: background-color 0.4s;
	}
	/* Fade the frame instead of compositing text directly over the desktop. */
	.med-shell:global(.widget-idle) {
		background-color: color-mix(in srgb, var(--overlay-paper) 55%, transparent);
	}
	.med-shell:global(.widget-idle) .med-card { opacity: 0.95; }
	.med-shell:global(.widget-idle) .wc-col:not(:focus-within) { opacity: 0; pointer-events: none; }

	.med-card {
		transition: opacity 0.4s;
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 8px 6px;
		background: var(--overlay-row);
		border-left: 2px solid var(--gold-ink);
		box-shadow: inset 0 0 0 1px var(--gold-line);
		border-radius: 4px 10px 10px 4px;
	}
	/* Size container: when the card is too short for every line, the last kill
	   goes first (query at the end of this block); nothing spills or clips. */
	.med-card-boss {
		flex: 1.3;
		gap: 3px;
		padding: 8px 7px;
		overflow: hidden;
		container: boss-card / size;
	}
	.med-card-boss.boss-soon {
		background: var(--widget-alert-bg, #fbf1ec);
		border-left-color: var(--rust);
	}

	.med-eyebrow {
		font: var(--fw-title) 11px/1.2 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-transform: uppercase;
		color: var(--eyebrow-ink);
		text-align: center;
		width: 100%;
	}
	.eyebrow-rust { color: var(--rust-ink); }

	/* ── Session ring ── */
	.session-ring {
		width: 48px;
		height: 48px;
		flex: none;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.ring-hole {
		width: 40px;
		height: 40px;
		border-radius: 50%;
		background: var(--overlay-row);
		display: flex;
		align-items: center;
		justify-content: center;
		font: var(--fw-title) 11.5px 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--gold-ink);
	}
	.place-row {
		display: flex;
		align-items: center;
		gap: 5px;
		max-width: 100%;
	}
	.place-name {
		font-size: 11px;
		color: var(--ink-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pause-chip {
		margin-top: auto;
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		background: var(--gold-action);
		border: none;
		border-radius: 6px;
		color: var(--gold-action-ink);
		font: var(--fw-strong) 11px 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		text-transform: uppercase;
		cursor: pointer;
	}
	.pause-chip:hover { filter: brightness(1.09); }

	/* ── Boss card ── */
	.portrait-wrap {
		position: relative;
		flex: none;
		width: 40px;
		height: 40px;
	}
	.boss-portrait {
		box-sizing: border-box;
		width: 40px;
		height: 40px;
		flex: none;
		border-radius: 50%;
		overflow: hidden;
		background: var(--overlay-chip);
		border: 2px solid var(--gold-ink);
	}
	.state-amber .boss-portrait { border-color: var(--amber); }
	.state-rust .boss-portrait { border-color: var(--rust); }
	.boss-names {
		font: var(--fw-title) 11px 'IBM Plex Sans', sans-serif;
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.boss-countdown {
		font: var(--fw-title) 21px 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		white-space: nowrap;
		color: var(--gold-ink);
	}
	.state-amber .boss-countdown { color: var(--amber-ink); }
	.state-rust .boss-countdown { color: var(--rust-ink); }
	.last-kill {
		margin-top: auto;
		width: 100%;
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 6px;
		padding-top: 5px;
		border-top: 1px solid var(--card-border);
	}
	.last-kill-name {
		font: var(--fw-body) 11px 'IBM Plex Sans', sans-serif;
		color: var(--ink-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.last-kill-ago {
		font: var(--fw-body) 11px 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-faint);
		flex: none;
	}
	/* Content box: eyebrow 11 + portrait 40 + countdown 21 + names 13 +
	   last kill 18 + four 3 px gaps ≈ 116 px (the 460x150 widget gives 122):
	   below that the last kill yields and the names stay. */
	@container boss-card (max-height: 115px) {
		.last-kill { display: none; }
	}

	/* ── Reset card ── */
	.reset-label {
		font: var(--fw-title) 11px 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		text-transform: uppercase;
		color: var(--ink-mid);
	}
	.reset-countdown {
		font: var(--fw-title) 22px 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		color: var(--gold-ink);
	}
	.reset-subline {
		font: var(--fw-meta) 11px 'IBM Plex Sans', sans-serif;
		color: var(--ink-muted);
		text-align: center;
	}

	/* ── Controls ── */
	.wc-col {
		width: 28px;
		flex: none;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		transition: opacity 0.25s;
	}

	.med-shell { --focus-ring: var(--gold-ink); }
	.wc-col { --teal: var(--gold-ink); }
	.state-amber .med-card-boss { border-left-color: var(--amber-ink); }
	.state-amber .boss-portrait { box-shadow: 0 0 0 1px var(--overlay-row), 0 0 0 3px var(--amber-ink); }
	.med-card-boss.boss-soon { box-shadow: inset 0 0 0 1px var(--rust-tint-border); }
	.med-shell:global(.widget-idle) .wc-col:focus-within { background: var(--overlay-paper); }
</style>
