<script lang="ts">
	import { tick } from "svelte";
	import {
		grindingDataStore,
		grindingSearchStore,
		selectedSpotStore,
		filteredSpotsStore,
		selectedSpotItems,
		selectSpot,
		clearSpot,
		lootCountsStore,
		lootValuesStore,
		setLootCount,
		setLootValue,
		totalLootCount,
		totalLootValue,
		marketPricesLoadingStore,
		fetchMarketPrices,
		grindingTimerStore,
		grindingTimerDisplay,
		grindingTimerProgress,
		setGrindingTimerMinutes,
		setGrindingTimerSeconds,
		setGrindingTimerPreset,
		startGrindingTimer,
		pauseGrindingTimer,
		resumeGrindingTimer,
		stopGrindingTimer,
		resetGrindingTimer,
		endGrindingSession,
		type GrindingSpot,
	} from "$lib/stores";
	import { m } from "$lib/paraglide/messages";
	import { itemPanelStore, openItemPanel } from "$lib/stores/item-info";
	import { inventoryKey } from "$lib/services/inventory-keys";
	import { formatNumber } from "$lib/utils/format";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { Button } from "$lib/components/ui";
	import TrackerMarketPriceControls from "./TrackerMarketPriceControls.svelte";
	import { grindingMarketFeedbackStore } from "$lib/stores/grinding";

	let showDropdown = $state(false);
	let zoneSearch: HTMLInputElement;
	let zonePicker: HTMLDivElement;
	let ap = $state("");
	let dp = $state("");

	// SVG ring constants
	const RING_RADIUS = 42;
	const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

	function handleSpotSelect(spot: GrindingSpot) {
		selectSpot(spot);
		showDropdown = false;
	}

	function handleSearchFocus() {
		showDropdown = true;
	}

	function handleSearchBlur(event: FocusEvent) {
		if (!zonePicker.contains(event.relatedTarget as Node | null)) showDropdown = false;
	}

	async function handleSearchKey(event: KeyboardEvent) {
		if (event.key === "Escape" && showDropdown) {
			event.stopPropagation();
			zoneSearch.focus();
			showDropdown = false;
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		showDropdown = true;
		await tick();
		if (!zonePicker || !showDropdown) return;
		const items = [...zonePicker.querySelectorAll<HTMLElement>("input, button")];
		const index = items.indexOf(event.target as HTMLElement);
		if (index < 0) return;
		items[Math.max(0, Math.min(items.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
	}

	function handleTimerToggle() {
		if ($grindingTimerStore.isRunning) {
			pauseGrindingTimer();
		} else if ($grindingTimerStore.isPaused) {
			resumeGrindingTimer();
		} else {
			startGrindingTimer();
		}
	}

	function handleEndSession() {
		const apVal = ap.trim() ? parseInt(ap, 10) : undefined;
		const dpVal = dp.trim() ? parseInt(dp, 10) : undefined;
		endGrindingSession(
			!isNaN(apVal as number) ? apVal : undefined,
			!isNaN(dpVal as number) ? dpVal : undefined,
		);
		ap = "";
		dp = "";
	}

	function handleStopTimer() {
		stopGrindingTimer();
	}

	function handleLootChange(itemId: string, value: string) {
		const qty = parseInt(value, 10);
		if (!isNaN(qty)) {
			setLootCount(itemId, qty);
		} else if (value === "") {
			setLootCount(itemId, 0);
		}
	}

	function handleLootValueChange(itemId: string, value: string) {
		const stripped = value.replace(/,/g, "");
		const val = parseInt(stripped, 10);
		if (!isNaN(val)) {
			setLootValue(itemId, val);
		} else if (stripped === "") {
			setLootValue(itemId, 0);
		}
	}

	// Grade colors for loot list left-borders — muted data colors, no bg tint
	// (rarity is data, not decoration: just a thin colored edge).
	function gradeColor(grade: string): string {
		switch (grade) {
			case "legendary": return "border-l-[#d9b24a]";
			case "epic": return "border-l-[#b98cff]";
			case "rare": return "border-l-[#5aa9e6]";
			case "uncommon": return "border-l-[#6fc28a]";
			default: return "border-l-outline-variant";
		}
	}

	// Timer presets (additive — each click adds time)
	const PRESETS = [
		{ label: "+15m", mins: 15 },
		{ label: "+30m", mins: 30 },
		{ label: "+1h", mins: 60 },
	];

	// Ring stroke offset for progress
	const ringOffset = $derived(RING_CIRCUMFERENCE * (1 - $grindingTimerProgress));
	const timerActive = $derived($grindingTimerStore.isRunning || $grindingTimerStore.isPaused);
	const timerDisabled = $derived(!timerActive && !$grindingTimerStore.isFinished && $grindingTimerStore.minutes * 60 + $grindingTimerStore.seconds <= 0);
	const hasElapsed = $derived($grindingTimerStore.totalSeconds - $grindingTimerStore.remainingSeconds > 0 || $grindingTimerStore.isFinished);
	const nothingToLog = $derived(!hasElapsed && $totalLootCount === 0);
	// Responsive font class: smaller for hour-format timers
	const timerFontClass = $derived($grindingTimerDisplay.length > 5 ? "text-fs-title" : "text-fs-figure");

	// Silver/hr projection from loot value + timer elapsed (needs ≥1 min so a few
	// seconds of runtime don't extrapolate into an absurd rate)
	const elapsedSeconds = $derived($grindingTimerStore.totalSeconds - $grindingTimerStore.remainingSeconds);
	const silverPerHour = $derived(
		elapsedSeconds >= 60 ? Math.round(($totalLootValue * 3600) / elapsedSeconds) : 0,
	);

	// Format silver value with locale-aware thousands separator
	function formatSilver(value: number): string {
		return formatNumber(value);
	}
</script>

<div class="tracker-root flex flex-col gap-3 h-full">
	<!-- Top: Title (left) + Zone Search (right) -->
	<div class="tracker-top gold-header flex items-start gap-4">
		<!-- Title -->
		<div class="shrink-0">
			<h2 class="screen-title">{m.grinding_tracker_title()}</h2>
		</div>

		<!-- Zone Search & Selection (right side) -->
		<div class="flex-1 min-w-0 space-y-1">
			<div class="relative" bind:this={zonePicker} onfocusout={handleSearchBlur}>
				<input
					type="text"
					bind:this={zoneSearch}
					onkeydown={handleSearchKey}
					bind:value={$grindingSearchStore}
					data-app-search
					aria-label={m.grinding_zone_search_placeholder()}
					placeholder={m.grinding_zone_search_placeholder()}
					onfocus={handleSearchFocus}
					oninput={handleSearchFocus}
					class="zone-search w-full paper-input text-foreground rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
				/>
				{#if showDropdown && $filteredSpotsStore.length > 0}
					<div class="absolute z-20 top-full left-0 right-0 mt-1 max-h-48 overflow-auto paper-dropdown rounded">
						{#each $filteredSpotsStore as spot (spot.id)}
							<button
								type="button"
								onkeydown={handleSearchKey}
								onclick={() => {
									zoneSearch.focus();
									handleSpotSelect(spot);
								}}
								class="w-full flex items-center gap-2 px-2 py-1.5 hover:bg-secondary/50 transition-colors text-left"
							>
								<img src={"/" + spot.image} alt="" class="w-8 h-8 rounded object-cover icon-frame" />
								<span class="text-fs-body text-foreground">{spot.name}</span>
							</button>
						{/each}
					</div>
				{/if}
			</div>

			{#if $selectedSpotStore}
				<div class="flex items-center gap-2 bg-card border-l-2 border-l-primary border-y border-r border-outline-variant rounded px-2 py-1">
					<img src={"/" + $selectedSpotStore.image} alt="" class="w-8 h-8 rounded object-cover icon-frame" />
					<span class="text-fs-body font-bold text-foreground truncate flex-1">{$selectedSpotStore.name}</span>
					<button
						onclick={clearSpot}
						class="text-fs-meta text-muted-foreground hover:text-destructive transition-colors"
						aria-label={m.grinding_change_spot()}
						title={m.grinding_change_spot()}
					>
						✕
					</button>
				</div>
			{/if}
		</div>
	</div>

	<!-- Main two-column layout -->
	<div class="tracker-cols flex gap-4 flex-1 min-h-0">
		<!-- LEFT: Timer Component -->
		<div class="tracker-left w-[210px] shrink-0 flex flex-col items-center gap-2">
			<!-- Ring Timer -->
			<div class="relative w-[110px] h-[100px]">
				<svg viewBox="0 0 110 100" class="w-full h-full">
					<!-- BG ring -->
					<circle
						cx="55" cy="50" r={RING_RADIUS}
						fill="none"
						stroke="var(--surface-high)"
						stroke-width="8"
					/>
					<!-- Progress ring — green while running, gold otherwise -->
					<circle
						cx="55" cy="50" r={RING_RADIUS}
						fill="none"
						stroke={$grindingTimerStore.isRunning ? "var(--live-ink)" : "var(--gold-ink)"}
						stroke-width="8"
						stroke-linecap="round"
						stroke-dasharray={RING_CIRCUMFERENCE}
						stroke-dashoffset={ringOffset}
						transform="rotate(-90 55 50)"
						class="timer-ring {$grindingTimerStore.isRunning ? 'timer-ring-running' : ''}"
					/>
				</svg>
				<!-- Timer display centered in ring -->
				<div class="absolute inset-0 flex items-center justify-center">
					<button
						onclick={handleTimerToggle}
						class="countdown font-mono {timerFontClass} font-bold {$grindingTimerStore.isRunning ? 'live-teal' : $grindingTimerStore.isPaused ? 'text-primary' : $grindingTimerStore.isFinished ? 'text-accent' : 'text-muted-foreground'} hover:opacity-80 transition-opacity"
						disabled={timerDisabled}
						aria-label={`${$grindingTimerDisplay} · ${$grindingTimerStore.isRunning ? m.grinding_timer_pause() : timerActive ? m.grinding_timer_resume() : m.grinding_timer_start()}`}
						title={$grindingTimerStore.isRunning ? m.grinding_timer_pause() : timerActive ? m.grinding_timer_resume() : m.grinding_timer_start()}
					>
						{$grindingTimerDisplay}
					</button>
				</div>
			</div>

			<!-- Session Timer Label -->
			<p class="session-label text-fs-meta">
				{#if timerActive || $grindingTimerStore.isFinished}
					{m.loot_hero_elapsed()}
					<strong class="font-mono">{Math.floor(elapsedSeconds / 60)}:{String(elapsedSeconds % 60).padStart(2, "0")}</strong>
				{:else}
					{m.grinding_timer_session()}
				{/if}
			</p>

			<!-- Minutes / Seconds Inputs -->
			<div class="flex gap-3">
				<div class="flex flex-col items-center">
					<span class="text-fs-meta text-muted-foreground">{m.grinding_timer_minutes()}</span>
					<input
						type="text"
						inputmode="numeric"
						pattern="[0-9]*"
						aria-label={m.grinding_timer_minutes()}
						value={$grindingTimerStore.minutes}
						oninput={(e) => {
							const val = parseInt(e.currentTarget.value, 10);
							if (!isNaN(val)) setGrindingTimerMinutes(val);
							else if (e.currentTarget.value === '') setGrindingTimerMinutes(0);
						}}
						disabled={$grindingTimerStore.isRunning}
						class="w-[50px] bg-secondary text-foreground border border-border rounded px-1 py-1 text-fs-figure font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
					/>
				</div>
				<div class="flex flex-col items-center">
					<span class="text-fs-meta text-muted-foreground">{m.grinding_timer_seconds()}</span>
					<input
						type="text"
						inputmode="numeric"
						pattern="[0-9]*"
						aria-label={m.grinding_timer_seconds()}
						value={$grindingTimerStore.seconds}
						oninput={(e) => {
							const val = parseInt(e.currentTarget.value, 10);
							if (!isNaN(val)) setGrindingTimerSeconds(val);
							else if (e.currentTarget.value === '') setGrindingTimerSeconds(0);
						}}
						disabled={$grindingTimerStore.isRunning}
						class="w-[50px] bg-secondary text-foreground border border-border rounded px-1 py-1 text-fs-figure font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
					/>
				</div>
			</div>

			<!-- Preset Buttons (additive — each click adds time) -->
			<div class="grid grid-cols-3 gap-1">
				{#each PRESETS as preset}
					<Button variant="secondary" size="sm" class="px-2!" onclick={() => setGrindingTimerPreset(preset.mins)}>
						{preset.label}
					</Button>
				{/each}
			</div>

			<!-- Timer Controls: one labelled Start / Pause / Resume, then Stop and Reset -->
			<div class="timer-actions">
				<Button
					variant="primary"
					onclick={handleTimerToggle}
					disabled={timerDisabled}
					title={!timerActive && $grindingTimerStore.minutes * 60 + $grindingTimerStore.seconds <= 0 ? m.grinding_timer_set_time_hint() : undefined}
				>
					{$grindingTimerStore.isRunning ? m.grinding_timer_pause() : timerActive ? m.grinding_timer_resume() : m.grinding_start_session()}
				</Button>
				<!-- Stop -->
				<Button variant="danger" size="sm" class="timer-stop"
					onclick={handleStopTimer}
					disabled={!timerActive && !$grindingTimerStore.isFinished}
					aria-label={m.grinding_timer_stop()}
					title={m.grinding_timer_stop()}
				>
					<svg viewBox="0 0 24 24" class="w-4 h-4" fill="currentColor"><rect x="5" y="5" width="14" height="14"/></svg>
					<span>{m.grinding_timer_stop()}</span>
				</Button>
				<!-- Reset -->
				<Button variant="secondary" size="sm" class="timer-reset"
					onclick={() => resetGrindingTimer()}
					disabled={$grindingTimerStore.isRunning}
					aria-label={m.grinding_timer_reset()}
					title={m.grinding_timer_reset()}
				>
					<svg viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M1 4v6h6"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
					<span>{m.grinding_timer_reset()}</span>
				</Button>
			</div>
		</div>

		<!-- RIGHT: Loot List -->
		<div class="tracker-items flex-1 min-w-0 flex flex-col">
			{#if $selectedSpotStore}
				<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 mb-1">
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
						<p class="text-fs-eyebrow text-muted-foreground uppercase tracking-eyebrow font-bold">
							{m.grinding_items_header({ count: $selectedSpotStore.loot.length })} <span class="text-foreground font-mono">{$totalLootCount}</span>
						</p>
						<TrackerMarketPriceControls
							loading={$marketPricesLoadingStore}
							feedback={$grindingMarketFeedbackStore}
							hasPrices={$selectedSpotItems.some((item) => ($lootValuesStore.get(item.id) ?? 0) > 0)}
							missingValues={$selectedSpotItems.some((item) => ($lootCountsStore.get(item.id) ?? 0) > 0 && !($lootValuesStore.get(item.id) ?? 0))}
							refresh={fetchMarketPrices}
						/>
					</div>
					<!-- Same widths, gap and right inset as the inputs of a row, so each header sits over its input, wrapped or not. -->
					<div class="flex gap-1.5 ml-auto pr-[7px] text-fs-eyebrow text-muted-foreground uppercase tracking-eyebrow">
						<span class="w-[42px] text-center">{m.grinding_col_qty()}</span>
						<span class="w-[70px] text-center">{m.grinding_col_value()}</span>
					</div>
				</div>
				<div class="flex-1 min-h-0 overflow-auto space-y-0.5">
					{#each $selectedSpotItems as item (item.id)}
						{@const count = $lootCountsStore.get(item.id) ?? 0}
						{@const value = $lootValuesStore.get(item.id) ?? 0}
						<div class="loot-item flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border border-border {gradeColor(item.grade ?? "")} border-l-2 rounded px-1.5 py-0.5">
							<button
								type="button"
								class="item-trigger icon-frame gold-frame w-9 h-9 rounded shrink-0 {$itemPanelStore?.originKey === inventoryKey(item.name) ? 'is-open' : ''}"
								onclick={(e) => openItemPanel(item.name, e.currentTarget)}
								aria-label={m.item_panel_open({ name: item.name })}
								aria-expanded={$itemPanelStore?.originKey === inventoryKey(item.name) ? "true" : undefined}
							><img src={"/" + item.image} alt="" class="w-full h-full rounded object-contain block" /></button>
							<span class="text-fs-body text-foreground truncate flex-1 min-w-[7rem]" title={item.name}>{item.name}</span>
							<span class="flex items-center gap-1.5 ml-auto">
							<input
								type="text"
								inputmode="numeric"
								pattern="[0-9]*"
								aria-label={`${m.grinding_col_qty()} · ${item.name}`}
								value={count || ""}
								placeholder="0"
								oninput={(e) => handleLootChange(item.id, e.currentTarget.value)}
								class="w-[42px] bg-secondary text-foreground border border-border rounded px-1 py-0.5 text-fs-body font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
							/>
							<input
								type="text"
								inputmode="numeric"
								aria-label={`${m.grinding_col_value()} · ${item.name}`}
								value={value ? formatNumber(value) : ""}
								placeholder={m.grinding_silver_placeholder()}
								oninput={(e) => handleLootValueChange(item.id, e.currentTarget.value)}
								class="w-[70px] bg-secondary text-foreground border border-border rounded px-1 py-0.5 text-fs-body font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-accent/50 no-spinner"
							/>
							</span>
						</div>
					{/each}
				</div>
			{:else}
				<div class="flex-1 flex items-center justify-center text-center text-muted-foreground">
					<div>
						<img src="/icons/grinding.png" alt={m.grinding_alt_image()} class="h-11 w-auto mx-auto mb-1 opacity-90" />
						<p class="text-fs-body">{m.grinding_select_zone()}</p>
						<p class="text-fs-body mt-1">{m.grinding_search_zones_above({ count: $grindingDataStore?.total_spots ?? 0 })}</p>
					</div>
				</div>
			{/if}
		</div>
	</div>

	<!-- Bottom Bar: AP/DP + Total Value + Log Session -->
	{#if $selectedSpotStore}
		<div class="earnings flex flex-wrap items-end gap-x-3 gap-y-2 paper-card rounded p-2">
			<div class="flex gap-3">
				<div>
					<label for="ap-input" class="text-fs-meta text-muted-foreground">{m.grinding_ap_label()}</label>
					<input
						id="ap-input"
						type="text"
						inputmode="numeric"
						pattern="[0-9]*"
						bind:value={ap}
						placeholder="0"
						class="w-[60px] bg-secondary text-foreground border border-border rounded px-1 py-1 text-fs-body font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
					/>
				</div>
				<div>
					<label for="dp-input" class="text-fs-meta text-muted-foreground">{m.grinding_dp_label()}</label>
					<input
						id="dp-input"
						type="text"
						inputmode="numeric"
						pattern="[0-9]*"
						bind:value={dp}
						placeholder="0"
						class="w-[60px] bg-secondary text-foreground border border-border rounded px-1 py-1 text-fs-body font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
					/>
				</div>
				{#if $totalLootValue > 0}
					<div>
						<span class="text-fs-meta text-muted-foreground">{m.grinding_total_silver()}</span>
						<p class="earning-value text-fs-title font-bold font-mono">{formatSilver($totalLootValue)}</p>
					</div>
					{#if silverPerHour > 0}
						<div>
							<span class="text-fs-meta text-muted-foreground">{m.grinding_silver_per_hour()}</span>
							<p class="earning-value text-fs-title font-bold font-mono">{formatSilverShort(silverPerHour)}</p>
						</div>
					{/if}
				{/if}
			</div>
			<div class="flex-1"></div>
			<div class="flex flex-col items-end gap-1 max-w-[180px] ml-auto">
				<Button
					variant="primary"
					onclick={handleEndSession}
					disabled={nothingToLog}
					title={nothingToLog ? m.log_session_empty_hint() : undefined}
					aria-describedby={nothingToLog ? "grind-log-hint" : undefined}
				>
					{m.grinding_log_session()}
				</Button>
				{#if nothingToLog}
					<p id="grind-log-hint" class="text-fs-meta text-right leading-tight" style="color: var(--ink-muted)">{m.log_session_empty_hint()}</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	/* Narrow pane (378 CSS px window, Bold): title over search, timer over loot list,
	   so no column drops to one word per line. Shared breakpoint 460. */
	.tracker-root { container-type: inline-size; font-variant-numeric: tabular-nums; }
	.tracker-root .tracker-top {
		padding: 8px 10px;
		align-items: center;
		gap: 8px;
	}
	.tracker-top .screen-title { font-size: var(--fs-title); }
	.tracker-top .icon-frame { border-color: var(--gold-trim); }
	/* In two columns the timer sets the minimum height. The item list scrolls within it. */
	.tracker-cols { min-height: auto; }
	@container (width > 460px) {
		.tracker-items { contain: size; }
	}
	.tracker-left {
		align-self: flex-start;
		background: linear-gradient(155deg, var(--gold-wash), transparent 80%), var(--card-bg);
		border-radius: 10px;
		box-shadow: inset 0 0 0 1px var(--gold-line);
		padding: 8px;
		gap: 6px;
	}
	.tracker-left .countdown, .session-label strong { color: var(--gold-ink); }
	.tracker-left:has(.timer-ring-running) .countdown { color: var(--live-ink); }
	.session-label { color: var(--ink-muted); text-align: center; }
	.timer-actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px;
		width: 100%;
		max-width: 19rem;
	}
	.timer-actions :global(.btn-primary) { grid-column: 1 / -1; }
	.timer-actions :global(.size-sm) {
		padding: 5px 3px;
		gap: 4px;
		white-space: normal;
		line-height: 1.2;
		overflow-wrap: anywhere;
	}
	.timer-actions svg { flex: none; }
	.timer-actions :global(.timer-stop:not(:disabled)) {
		color: var(--rust-ink);
		border-color: var(--rust-ink);
		background: var(--rust-tint);
	}
	.loot-item:is(:focus-within, :hover) { background: var(--gold-wash); }
	.loot-item input:focus { border-color: var(--gold-ink); }
	.earnings {
		background: linear-gradient(115deg, var(--gold-wash), transparent), var(--card-bg);
		border-color: var(--gold-line);
		box-shadow: none;
		overflow-wrap: anywhere;
	}
	.earning-value { color: var(--gold-ink); }
	@container (max-width: 460px) {
		.tracker-root .tracker-top { flex-direction: column; gap: 5px; align-items: stretch; padding: 6px 8px; }
		.tracker-cols { flex-direction: column; flex: 0 0 auto; }
		.tracker-left { width: 100%; }
	}
	.zone-search::placeholder { color: var(--ink-faint); }
	/* Smooth linear transition when timer is running (continuous arc) */
	.timer-ring-running {
		transition: stroke-dashoffset 1s linear;
	}
	/* Instant snap when setting/resetting timer (no animation lag) */
	.timer-ring {
		transition: stroke-dashoffset 0.3s ease-out;
	}
</style>
