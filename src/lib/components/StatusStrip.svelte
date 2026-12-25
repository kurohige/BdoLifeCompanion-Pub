<!--
	Status strip module (spec 5a / 4b) — one white card: the next boss as one
	unit (portrait, countdown and the names it counts down to, side by side),
	the last kill as a labelled, subordinate line, the live session with its
	rate, and the session actions. Reused by any screen that slots it; the
	session side follows whichever session is running.

	Layout is driven by the strip's own width (container queries on
	.strip-host) and, for the one-line compact form, by the viewport height:
	  - tall and wide: the last kill sits on its own line under the boss unit;
	  - short (< 600 px): one line, and the last kill shares it only when
	    there is room, else it drops out;
	  - narrow (< 460 px): the names go under the countdown, the last kill
	    drops, the eyebrow is gone from 640 px down;
	  - with a session and under 640 px: the session and its actions move to
	    a second row, the boss keeps the whole first row;
	  - tight (< 330 px): the start button falls back to "Start session".
-->
<script lang="ts">
	import {
		nextBossSpawn,
		previousBossSpawn,
		previousBossNames,
		getBossNames,
		activeCategoryStore,
		pauseGrindingTimer,
		resumeGrindingTimer,
		settingsStore,
	} from "$lib/stores";
	import { formatCountdownClock } from "$lib/stores/boss-timer";
	import { activeSessionStore } from "$lib/stores/active-session";
	import { catalogsStore } from "$lib/stores/recipes";
	import { navigateToRecipeStore } from "$lib/stores/planner";
	import {
		craftingSessionStore,
		craftingSessionRate,
		discardStoppedRecipeCraftingSession,
		reviewRecipeCraftingSessionStore,
		startCraftingSession,
		pauseCraftingSession,
		resumeCraftingSession,
		stopCraftingSession,
		stoppedRecipeCraftingSessionStore,
	} from "$lib/stores/crafting-session";
	import type { RecipeKey } from "$lib/models/session-sharing";
	import { BOSSES } from "$lib/constants/boss-data";
	import { Button } from "$lib/components/ui";
	import { m } from "$lib/paraglide/messages";
	import { craftedCountText } from "$lib/utils/count-labels";

	// When true (the Crafting screen), an idle strip offers "Start session"
	// and a crafting session gets Stop & log. A recipe's own timer starts on
	// the recipe card; this bar holds its controls once it runs or is stopped.
	let { craftingActions = false }: { craftingActions?: boolean } = $props();

	function recipeFor(key: RecipeKey) {
		return $catalogsStore.get(key.category)?.recipes.find((recipe) => recipe.id === key.recipeId);
	}

	const timedRecipe = $derived($craftingSessionStore?.recipeClock ? recipeFor($craftingSessionStore.recipeClock) : null);
	const stoppedRecipe = $derived($stoppedRecipeCraftingSessionStore
		? recipeFor($stoppedRecipeCraftingSessionStore.clock) : null);

	function reviewStopped() {
		const clock = $stoppedRecipeCraftingSessionStore?.clock;
		if (!clock || !stoppedRecipe) return;
		navigateToRecipeStore.set({ recipe: stoppedRecipe, category: clock.category });
		reviewRecipeCraftingSessionStore.set(clock.timerId);
	}

	const primaryBoss = $derived(
		$nextBossSpawn ? (BOSSES[$nextBossSpawn.spawn.bosses[0]] ?? null) : null,
	);
	const bossNames = $derived($nextBossSpawn ? getBossNames($nextBossSpawn.spawn, " · ") : "");
	const countdown = $derived($nextBossSpawn ? formatCountdownClock($nextBossSpawn.remainingMs) : "--:--");
	const spawnState = $derived.by(() => {
		const ms = $nextBossSpawn?.remainingMs;
		if (ms == null) return "teal";
		if (ms <= 5 * 60_000) return "rust";
		if (ms <= 15 * 60_000) return "amber";
		return "teal";
	});

	// "Last: Golden Pig King & Kutum, 2h 5m ago" — localised here rather than
	// through the store's English-only formatElapsed.
	function agoText(ms: number): string {
		const totalMin = Math.floor(ms / 60_000);
		if (totalMin < 1) return m.boss_just_now();
		const h = Math.floor(totalMin / 60);
		const d = Math.floor(h / 24);
		const elapsed = h < 1 ? `${totalMin}m` : h < 24 ? `${h}h ${totalMin % 60}m` : `${d}d ${h % 24}h`;
		return m.boss_elapsed_ago({ elapsed });
	}
	const lastKill = $derived(
		$previousBossSpawn && $settingsStore.show_last_kill
			? m.strip_last_kill({ names: $previousBossNames, ago: agoText($previousBossSpawn.elapsedMs) })
			: "",
	);

	const sessionLabel = $derived.by(() => {
		const s = $activeSessionStore;
		if (!s) return "";
		if (s.kind === "crafting") {
			if (timedRecipe) return timedRecipe.name;
			const cat = $craftingSessionStore?.category;
			return cat === "alchemy"
				? m.log_filter_alchemy()
				: cat === "draughts"
					? m.log_filter_draughts()
					: cat === "furniture"
						? m.log_filter_furniture()
						: cat === "processing" ? m.log_filter_processing() : m.log_filter_cooking();
		}
		return m.nav_grinding();
	});

	// The idle button names the session it starts (the active crafting category).
	const startLabel = $derived(
		$activeCategoryStore === "alchemy"
			? m.strip_start_alchemy_session()
			: $activeCategoryStore === "draughts"
				? m.strip_start_draughts_session()
				: m.strip_start_cooking_session(),
	);

	function handlePauseResume() {
		const s = $activeSessionStore;
		if (!s) return;
		if (s.kind === "crafting") {
			if (s.paused) resumeCraftingSession();
			else pauseCraftingSession();
		} else if (s.kind === "grinding") {
			if (s.paused) resumeGrindingTimer();
			else pauseGrindingTimer();
		}
	}
</script>

<div class="strip-host">
	<div class="strip {$activeSessionStore ? 'has-session' : ''}">
		<!-- Next boss: portrait + countdown + names read as one unit -->
		<div class="boss">
			<div class="boss-wrap">
				<div class="boss-circle">
					{#if primaryBoss}
						<img src={primaryBoss!.image} alt={primaryBoss!.name}
							class="w-full h-full object-cover" />
					{:else}
						<img src="/logo.png" alt="" class="w-full h-full object-contain p-1" />
					{/if}
				</div>
				{#if primaryBoss?.isRare}<span class="rare-mark">{m.boss_rare_mark()}</span>{/if}
			</div>
			<div class="boss-text">
				<div class="boss-unit" title={bossNames || undefined}>
					<span class="eyebrow boss-eyebrow">{m.medium_card_next_boss()}</span>
					<span class="boss-countdown state-{spawnState}">{countdown}</span>
					<span class="boss-names">{bossNames || m.mini_no_boss()}</span>
				</div>
				{#if lastKill}
					<div class="last-kill" title={lastKill}>{lastKill}</div>
				{/if}
			</div>
		</div>

		{#if $activeSessionStore}
			<!-- Live session; items that do not fit drop out rather than overlap -->
			<div class="session">
				<span class="live-dot {$activeSessionStore.paused ? 'dot-paused' : ''}"></span>
				<span class="eyebrow session-label" title={sessionLabel}>{sessionLabel}</span>
				<span class="session-elapsed">{$activeSessionStore.display}</span>
				{#if $craftingSessionStore && $activeSessionStore.kind === "crafting"}
					<span class="session-meta">{craftedCountText($craftingSessionStore.crafted)}</span>
					{#if $craftingSessionRate != null}
						<span class="session-rate">{m.strip_rate_hr({ rate: $craftingSessionRate })}</span>
					{/if}
				{/if}
			</div>
		{/if}

		<div class="actions">
			{#if $activeSessionStore}
				{#if $activeSessionStore.kind === "crafting" && craftingActions}
					<Button variant="primary" size="sm" onclick={stopCraftingSession}>
						{$craftingSessionStore?.recipeClock ? m.craft_timer_stop() : m.strip_stop_log()}
					</Button>
				{/if}
				<Button variant="secondary" size="sm" onclick={handlePauseResume}>
					{$activeSessionStore.paused ? m.medium_timer_play() : m.medium_timer_pause()}
				</Button>
			{:else if craftingActions && !$stoppedRecipeCraftingSessionStore && $activeCategoryStore !== "furniture" && $activeCategoryStore !== "processing"}
				<!-- No start button on the Furniture tab: a session times the player's own crafting,
				     and workshop crafts run on workers (owner, 2026-12-13). Nor on Processing: no
				     queue and no session there (owner, 2026-12-14). -->
				<Button
					variant="secondary"
					size="sm"
					onclick={() => startCraftingSession($activeCategoryStore)}
					title={startLabel}
					aria-label={startLabel}
				>
					<span class="label-full">{startLabel}</span>
					<span class="label-short">{m.strip_start_session()}</span>
				</Button>
			{/if}
		</div>
		{#if craftingActions && $stoppedRecipeCraftingSessionStore}
			{@const timerId = $stoppedRecipeCraftingSessionStore.clock.timerId}
			<div class="recipe-actions">
				{#if stoppedRecipe}
					<Button variant="primary" size="sm" onclick={reviewStopped}>
						{m.craft_timer_log_now({ name: stoppedRecipe.name })}
					</Button>
				{/if}
				<Button variant="secondary" size="sm" onclick={() => discardStoppedRecipeCraftingSession(timerId)}>
					{m.craft_timer_discard()}
				</Button>
			</div>
		{/if}
	</div>
</div>

<style>
	.strip-host {
		container: strip / inline-size;
	}

	.strip {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		grid-template-areas: "boss actions";
		align-items: center;
		column-gap: 14px;
		row-gap: 8px;
		padding: 11px 14px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 14px;
		box-shadow: var(--card-shadow);
	}
	.strip.has-session {
		grid-template-columns: minmax(0, 1fr) auto auto;
		grid-template-areas: "boss session actions";
	}

	/* ── Boss unit ── */
	.boss {
		grid-area: boss;
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}

	.boss-wrap {
		position: relative;
		flex: none;
		width: 30px;
		height: 30px;
	}
	.boss-circle {
		box-sizing: border-box;
		width: 30px;
		height: 30px;
		flex: none;
		border-radius: 50%;
		overflow: hidden;
		background: var(--chip);
		border: 1px solid var(--card-border);
	}

	/* Wrapping flex: the last kill takes a full line of its own here; in the
	   one-line forms below it shares the line and wraps out of sight when
	   there is no room for it. */
	.boss-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 14px;
		row-gap: 2px;
	}

	.boss-unit {
		display: flex;
		align-items: baseline;
		gap: 8px;
		min-width: 0;
		max-width: 100%;
	}

	.boss-eyebrow {
		flex: none;
		white-space: nowrap;
	}

	.boss-countdown {
		flex: none;
		font: var(--fw-title) var(--fs-figure)/var(--lh-figure) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		line-height: 1.1;
		white-space: nowrap;
		color: var(--teal);
	}
	.boss-countdown.state-amber { color: var(--amber-ink); }
	.boss-countdown.state-rust { color: var(--rust-ink); }

	.boss-names {
		min-width: 0;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-title);
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.last-kill {
		flex: 1 1 100%;
		min-width: 0;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink-faint);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* ── Session ── */
	.session {
		grid-area: session;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		column-gap: 8px;
		min-width: 0;
		/* One line tall: an item that does not fit wraps below and is clipped,
		   so the cluster loses its tail instead of overprinting the actions. */
		height: 22px;
		overflow: hidden;
		padding-left: 14px;
		border-left: 1px solid var(--divider);
	}

	.live-dot {
		width: 7px;
		height: 7px;
		flex: none;
		border-radius: 50%;
		background: var(--live-dot);
	}
	.dot-paused { background: var(--ink-faint); }

	.session-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.session-elapsed {
		font: var(--fw-title) var(--fs-title)/var(--lh-title) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.session-meta {
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-muted);
		white-space: nowrap;
	}
	.session-rate {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		color: var(--teal);
		white-space: nowrap;
	}

	.actions {
		grid-area: actions;
		display: flex;
		gap: 8px;
		justify-content: flex-end;
	}
	.recipe-actions {
		grid-column: 1 / -1;
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		align-items: center;
		gap: 6px 8px;
	}
	.recipe-actions :global(button) { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
	.label-short { display: none; }

	/* ── Short window: one-line strip ── */
	@media (max-height: 600px) {
		.strip { padding: 6px 12px 6px 8px; }
		.boss-text {
			height: 22px;
			overflow: hidden;
		}
		.last-kill {
			flex: 1 1 0;
			min-width: 11em;
		}
	}

	/* ── Strip width ── */
	/* With a session the row is crowded: the eyebrow goes first (visually;
	   a screen reader still hears "Next boss" before the countdown). */
	@container strip (max-width: 820px) {
		.has-session .boss-eyebrow {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}

	/* Session and its actions take a second row; the boss keeps the first. */
	@container strip (max-width: 640px) {
		.boss-eyebrow {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
		.strip.has-session {
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas:
				"boss boss"
				"session actions";
		}
		.session {
			padding-left: 0;
			border-left: none;
		}
	}

	/* Narrow: one compact row. The names go directly under the countdown so
	   they keep their width beside the session button; the last kill drops. */
	@container strip (max-width: 460px) {
		.strip { padding: 6px 10px 6px 8px; }
		.boss-text {
			height: auto;
			overflow: visible;
		}
		.boss-unit {
			flex-direction: column;
			align-items: flex-start;
			gap: 0;
			width: 100%;
		}
		.boss-names { max-width: 100%; }
		.last-kill { display: none; }
	}

	/* Tight: the start button falls back to its short label. */
	@container strip (max-width: 330px) {
		.label-full { display: none; }
		.label-short { display: inline; }
	}
</style>
