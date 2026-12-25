<script lang="ts">
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import {
		settingsStore,
		setTransparency,
		setCookingTotalMastery,
		setAlchemyTotalMastery,
		setServerRegion,
		setMarketRegion,
		setBossSoundEnabled,
		setTimerSoundEnabled,
		setUpdateCheck,
		setBossAlertMinutes,
		setFontBold,
		setThemePreference,
		setFontSize,
		setBarterLevel,
		setValuePack,
		setAlwaysOnTop,
		setMiniShowClocks,
		setClockFormat24h,
		setLocale,
		setStripSlot,
		setCraftingLead,
		setCraftingDensity,
		setShowLastKill,
		setShowUsedIn,
		setUiScale,
	} from "$lib/stores/settings";
	import { m } from "$lib/paraglide/messages";
	import { UI_SCALE_STEPS, MARKET_REGIONS, isMarketRegion } from "$lib/services/persistence";
	import type { Locale, StripSlot, CraftingLead, CraftingDensity } from "$lib/services/persistence";
	import { BARTER_LEVELS } from "$lib/models/bartering";
	import { SAVE_WAIT_MS, flushPendingSaves } from "$lib/services/pending-saves";
	import { pendingSaveLabel } from "$lib/services/save-failure";
	import { flushChildWindowsForBackup } from "$lib/services/app-exit";
	import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
	import { clearAllData, dismissClearFailure } from "$lib/services/clear-data";
	import { invoke } from "@tauri-apps/api/core";
	import { appVersionStore, discordNotifications, settingsTabStore } from "$lib/stores";
	import { catalogsStore } from "$lib/stores/recipes";
	import { countAvailableFavorites } from "$lib/services/available-favorites";
	import { settingsFocusFieldStore } from "$lib/stores/ui-state";
	import { toastStackHeightStore } from "$lib/stores/toast";
	import { tick } from "svelte";
	import {
		notesStore,
		noteCategoriesStore,
		addCategory,
		renameCategory,
		recolorCategory,
		deleteCategory,
	} from "$lib/stores/notes";
	import { STICKY_COLORS, STICKY_COLOR_KEYS } from "$lib/utils/sticky-colors";
	import { MAX_CATEGORIES, MAX_CATEGORY_NAME_LEN } from "$lib/models/notes";
	import type { StickyColor } from "$lib/models/notes";
	import ErrorGuard from "./ErrorGuard.svelte";
	import BossSettingsPanel from "./BossSettingsPanel.svelte";
	import DiscordNotifications from "./DiscordNotifications.svelte";
	import PictureChannels from "./PictureChannels.svelte";
	import { categoryDeleteText, categoryDeleteWarning } from "./note-labels";
	import ToggleSwitch from "./ui/ToggleSwitch.svelte";
	import SubTabs from "./ui/SubTabs.svelte";
	import { Button } from "$lib/components/ui";
	import type { FontSize } from "$lib/services/persistence";
	import type { ResolvedTheme } from "$lib/services/theme";

	let { resolvedTheme }: { resolvedTheme: ResolvedTheme } = $props();
	const discordStatus = discordNotifications.status;
	const validMarket = $derived(isMarketRegion($settingsStore.market_region));
	const availableRecipeIds = $derived.by(() => {
		const ids = new Set<string>();
		for (const catalog of $catalogsStore.values()) {
			for (const recipe of catalog.recipes) ids.add(recipe.id);
		}
		return ids;
	});
	const availableFavoritesCount = $derived(countAvailableFavorites($settingsStore.favorites, availableRecipeIds));
	const marketLabels = {
		NA: m.settings_game_region_na,
		EU: m.settings_game_region_eu,
		SEA: m.settings_game_region_sea,
		SA: m.settings_game_region_sa,
		MENA: m.settings_game_region_mena,
	};
	const themes = ["parchment", "dark", "system"] as const;
	const themeLabels = $derived({
		parchment: m.settings_theme_parchment(),
		dark: m.settings_theme_dark(),
		system: m.settings_theme_system(),
	});

	const appWindow = getCurrentWindow();

	// Collapsible section state
	let openSections = $state<Record<string, boolean>>({
		display: true,
		layout: true,
		notifications: true,
		game: true,
		notes: false,
		data: false,
	});

	// ── Note categories ──
	// Rename, recolour and delete live here; the note editor only picks and
	// creates. Deleting a category takes every note in it, so it confirms.
	let confirmingCategory = $state<string | null>(null);

	function noteCountFor(key: string): number {
		return $notesStore.filter((n) => n.category_key === key).length;
	}
	function commitRename(key: string, current: string, el: HTMLInputElement) {
		const next = el.value.trim();
		// renameCategory ignores an empty name, so put the old one back rather
		// than leaving the field showing a value that was never stored.
		if (!next) {
			el.value = current;
			return;
		}
		if (next !== current) renameCategory(key, next);
	}
	function cycleColor(key: string, current: StickyColor) {
		const i = STICKY_COLOR_KEYS.indexOf(current);
		recolorCategory(key, STICKY_COLOR_KEYS[(i + 1) % STICKY_COLOR_KEYS.length]);
	}
	function doDeleteCategory(key: string) {
		deleteCategory(key);
		confirmingCategory = null;
	}
	function handleAddCategory() {
		addCategory("");
	}

	// A request from another screen (Crafting "Set mastery"): open the Game
	// section, scroll to the field and focus it, then clear the request.
	$effect(() => {
		const id = $settingsFocusFieldStore;
		if (!id || $settingsTabStore !== "general") return;
		openSections.game = true;
		tick().then(() => {
			const el = document.getElementById(id);
			el?.scrollIntoView({ block: "center" });
			el?.focus();
			settingsFocusFieldStore.set(null);
		});
	});

	function toggleSection(key: string) {
		openSections[key] = !openSections[key];
	}

	// Local state for transparency slider
	let transparencyPercent = $state(Math.round($settingsStore.transparency * 100));

	// Apply transparency via CSS variable on document
	function applyTransparency(opacity: number) {
		document.documentElement.style.setProperty("--app-opacity", String(opacity));
	}

	$effect(() => {
		applyTransparency($settingsStore.transparency);
	});

	function handleTransparencyChange(e: Event) {
		const target = e.target as HTMLInputElement;
		const percent = parseInt(target.value, 10);
		transparencyPercent = percent;
		const opacity = percent / 100;
		setTransparency(opacity);
		applyTransparency(opacity);
	}

	const FONT_SIZES: { id: FontSize; name: string }[] = [
		{ id: "xs", name: "XS" },
		{ id: "small", name: "S" },
		{ id: "default", name: "M" },
		{ id: "large", name: "L" },
		{ id: "xl", name: "XL" },
		{ id: "xxl", name: "XXL" },
	];

	// Clear all data.
	//
	// The work is in services/clear-data.ts. Its list of parts, the file list in
	// lib.rs (CLEAR_ALL_DATA_FILES + the notes) and the confirm text
	// (`settings_data_clear_confirm`) must name the same set.
	//
	// Notes (and the scratchpad) survive unless the user ticks "Also delete my
	// notes" in the confirmation (owner, 2026-12-13): off by default, so clearing
	// tracking data never wipes notes by surprise.
	let clearConfirmOpen = $state(false);
	let clearIncludeNotes = $state(false);
	/** A clear is running: it may wait a few seconds for another window. */
	let clearing = $state(false);
	const clearNotesLine = $derived(
		clearIncludeNotes ? m.settings_data_clear_notes_deleted() : m.settings_data_clear_notes_kept(),
	);

	// Backup gate (owner, 2026-12-15): Clear stays disabled until a backup of the
	// data folder succeeded in THIS opening of the panel, or the user ticks
	// "I do not need a backup". Closing the panel resets all of it.
	let backupPath = $state<string | null>(null);
	let backupError = $state<string | null>(null);
	/** Ready-made message when a waiting save failed just before the copy. */
	let backupUnsaved = $state<string | null>(null);
	let backupRunning = $state(false);
	let skipBackup = $state(false);
	// Bumped when the panel resets: a copy that finishes after that is ignored.
	let backupRun = 0;
	const canClear = $derived((backupPath !== null || skipBackup) && !backupRunning && !clearing);

	function resetClearPanel() {
		backupRun++;
		clearIncludeNotes = false;
		backupPath = null;
		backupError = null;
		backupUnsaved = null;
		backupRunning = false;
		skipBackup = false;
	}

	function openClearConfirm() {
		dismissClearFailure();
		resetClearPanel();
		clearConfirmOpen = true;
	}

	function closeClearConfirm() {
		clearConfirmOpen = false;
		resetClearPanel();
	}

	function backupStamp(): string {
		const d = new Date();
		const p = (n: number) => String(n).padStart(2, "0");
		return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
	}

	async function handleBackup() {
		if (backupRunning) return;
		let folder: string | string[] | null;
		try {
			folder = await openFolderDialog({ directory: true, multiple: false });
		} catch (error) {
			backupError = String(error);
			return;
		}
		// Cancelling the folder dialog changes nothing and is not an error.
		if (!folder || Array.isArray(folder)) return;
		const run = ++backupRun;
		backupRunning = true;
		backupError = null;
		backupUnsaved = null;
		backupPath = null;
		try {
			// A save debounced in the last 500 ms must be on disk before the copy.
			// The other windows first: a child's save can make this window adopt changes.
			// A save that does not end in time counts as not saved.
			const children = await flushChildWindowsForBackup();
			const unsaved = [...children.failed, ...(await flushPendingSaves({ limitMs: SAVE_WAIT_MS }))];
			if (unsaved.length > 0 || children.silent.length > 0) {
				// The copy would miss the last change: make no backup, keep Clear off.
				if (run === backupRun) {
					backupUnsaved =
						unsaved.length > 0
							? m.settings_data_backup_unsaved({ labels: [...new Set(unsaved.map(pendingSaveLabel))].join(", ") })
							: m.settings_data_backup_silent();
				}
				return;
			}
			const result = await invoke<{ path: string }>("backup_app_data", { destParent: folder, stamp: backupStamp() });
			if (run === backupRun) backupPath = result.path;
		} catch (error) {
			if (run === backupRun) backupError = String(error);
		} finally {
			if (run === backupRun) backupRunning = false;
		}
	}

	async function handleClearAllData() {
		if (!canClear) return;
		const includeNotes = clearIncludeNotes;
		clearConfirmOpen = false;
		resetClearPanel();
		clearing = true;
		try {
			await clearAllData(includeNotes);
		} finally {
			clearing = false;
		}
	}

	// Get data path on mount
	let dataPath = $state("Loading...");
	invoke<string>("get_data_path").then(path => { dataPath = path; }).catch(() => { dataPath = "Unknown"; });
</script>

<!-- While a toast shows, the end of the page keeps its height free, so the last button can always be scrolled clear of it. -->
<div
	class="settings-view space-y-1.5 max-h-[calc(100vh-150px)] overflow-auto pr-1"
	style:padding-bottom={$toastStackHeightStore > 0 ? `${$toastStackHeightStore + 16}px` : undefined}
>
	<div class="gold-header"><h2 class="screen-title">{m.settings_title()}</h2></div>

	<!-- Top tabs: General / Bosses -->
	<div>
		<SubTabs
			tabs={[
				{ id: "general", label: m.settings_tab_general() },
				{ id: "bosses", label: m.settings_tab_bosses() },
			]}
			active={$settingsTabStore}
			onSelect={(id) => settingsTabStore.set(id as "general" | "bosses")}
		/>
	</div>

	<ErrorGuard resetKey={$settingsTabStore}>
	{#if $settingsTabStore === "bosses"}
		<BossSettingsPanel />
	{:else}
	<!-- ===== DISPLAY SECTION ===== -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.display}
			onclick={() => toggleSection('display')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_display()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.display ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.display}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<!-- Opacity (how solid the window is — 100% = fully opaque) -->
				<div>
					<div class="flex items-center justify-between">
						<span class="text-fs-body font-medium text-foreground">{m.settings_display_opacity()}</span>
						<span class="text-fs-body font-mono font-bold text-foreground">{transparencyPercent}%</span>
					</div>
					<input
						type="range"
						aria-label={m.settings_display_opacity()}
						min="20"
						max="100"
						step="5"
						value={transparencyPercent}
						onchange={handleTransparencyChange}
						oninput={(e) => transparencyPercent = parseInt((e.target as HTMLInputElement).value, 10)}
						class="settings-slider"
					/>
				</div>


				<fieldset class="theme-picker">
					<legend class="text-fs-body font-medium">{m.settings_theme()}</legend>
					<div class="theme-options">
						{#each themes as choice (choice)}
							<label>
								<input type="radio" name="theme" value={choice}
									checked={$settingsStore.theme === choice}
									onchange={() => setThemePreference(choice)} />
								<span>{themeLabels[choice]}</span>
							</label>
						{/each}
					</div>
					{#if $settingsStore.theme === "system"}
						<p role="status" class="help-text mt-1">{m.settings_theme_current({ theme: themeLabels[resolvedTheme] })}</p>
					{/if}
				</fieldset>

				<!-- Font Size -->
				<div class="space-y-1.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_display_font_size()}</span>
					<div class="grid grid-cols-6 gap-1.5">
						{#each FONT_SIZES as size}
							{@const isActive = ($settingsStore.font_size ?? 'default') === size.id}
							<button
								onclick={() => setFontSize(size.id)}
								aria-pressed={isActive}
								class="setting-choice px-0.5 py-1.5 rounded border-2 text-fs-meta font-bold transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{size.name}
							</button>
						{/each}
					</div>
				</div>

				<!-- Font Bold -->
				<div class="flex items-center justify-between">
					<span class="text-fs-body font-medium text-foreground">{m.settings_display_bold_text()}</span>
					<ToggleSwitch
						checked={$settingsStore.font_bold}
						onchange={setFontBold}
						title={m.settings_display_bold_title()}
					/>
				</div>

				<!-- Always on Top -->
				<div class="flex items-center justify-between">
					<span class="text-fs-body font-medium text-foreground">{m.settings_display_always_on_top()}</span>
					<ToggleSwitch
						checked={$settingsStore.always_on_top}
						onchange={setAlwaysOnTop}
						title={m.settings_display_always_on_top_title()}
					/>
				</div>

				<!-- Mini Mode Clocks -->
				<div class="flex items-center justify-between">
					<div class="min-w-0">
						<span class="text-fs-body font-medium text-foreground">{m.settings_display_mini_clocks()}</span>
						<p class="help-text">{m.settings_display_mini_clocks_subtitle()}</p>
					</div>
					<ToggleSwitch
						checked={$settingsStore.mini_show_clocks ?? true}
						onchange={setMiniShowClocks}
						title={m.settings_display_mini_clocks_title()}
					/>
				</div>

				<!-- Clock Format -->
				{#if ($settingsStore.mini_show_clocks ?? true)}
					<div class="space-y-1.5">
						<span class="block text-fs-body font-medium text-foreground">{m.settings_display_clock_format()}</span>
						<div class="grid grid-cols-2 gap-1.5">
							{#each [
								{ id: true, label: "24h", sample: "20:14" },
								{ id: false, label: "12h", sample: "8:14 PM" },
							] as opt}
								{@const isActive = ($settingsStore.clock_format_24h ?? true) === opt.id}
								<button
									onclick={() => setClockFormat24h(opt.id)}
									aria-pressed={isActive}
									class="setting-choice px-2 py-1.5 rounded border-2 text-fs-body font-bold transition-all flex items-center justify-center gap-2
										{isActive
											? 'border-primary bg-primary text-primary-foreground'
											: 'text-muted-foreground hover:text-foreground'}"
								>
									<span>{opt.label}</span>
									<span class="text-fs-body font-mono">{opt.sample}</span>
								</button>
							{/each}
						</div>
					</div>
				{/if}

				<!-- Language -->
				<div class="space-y-1.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_language_label()}</span>
					<div class="grid grid-cols-2 gap-1.5">
						{#each [
							{ id: "en" as Locale, label: m.settings_language_english() },
							{ id: "es" as Locale, label: m.settings_language_spanish() },
						] as opt (opt.id)}
							{@const isActive = ($settingsStore.locale ?? "en") === opt.id}
							<button
								onclick={() => setLocale(opt.id)}
								aria-pressed={isActive}
								class="setting-choice px-2 py-1.5 rounded border-2 text-fs-body font-bold transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{opt.label}
							</button>
						{/each}
					</div>
				</div>
			</div>
		{/if}
	</div>

	<!-- ===== LAYOUT SECTION (Parchment 7.3 — handoff "Configurable layout") ===== -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.layout}
			onclick={() => toggleSection('layout')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_layout()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.layout ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.layout}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<!-- Status strip slot -->
				<div class="space-y-1.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_layout_strip()}</span>
					<div class="grid grid-cols-3 gap-1.5">
						{#each [
							{ id: "top" as StripSlot, label: m.settings_layout_strip_top() },
							{ id: "bottom" as StripSlot, label: m.settings_layout_strip_bottom() },
							{ id: "hidden" as StripSlot, label: m.settings_layout_strip_hidden() },
						] as opt (opt.id)}
							{@const isActive = $settingsStore.strip_slot === opt.id}
							<button
								onclick={() => setStripSlot(opt.id)}
								aria-pressed={isActive}
								class="setting-choice px-2 py-1.5 rounded border-2 text-fs-body font-bold transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{opt.label}
							</button>
						{/each}
					</div>
				</div>

				<!-- Crafting lead module -->
				<div class="space-y-1.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_layout_lead()}</span>
					<div class="grid grid-cols-2 gap-1.5">
						{#each [
							{ id: "list" as CraftingLead, label: m.settings_layout_lead_list() },
							{ id: "detail" as CraftingLead, label: m.settings_layout_lead_detail() },
						] as opt (opt.id)}
							{@const isActive = $settingsStore.crafting_lead === opt.id}
							<button
								onclick={() => setCraftingLead(opt.id)}
								aria-pressed={isActive}
								class="setting-choice px-2 py-1.5 rounded border-2 text-fs-body font-bold transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{opt.label}
							</button>
						{/each}
					</div>
				</div>

				<!-- Crafting density -->
				<div class="space-y-1.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_layout_density()}</span>
					<div class="grid grid-cols-2 gap-1.5">
						{#each [
							{ id: "comfortable" as CraftingDensity, label: m.settings_layout_density_comfortable() },
							{ id: "compact" as CraftingDensity, label: m.settings_layout_density_compact() },
						] as opt (opt.id)}
							{@const isActive = $settingsStore.crafting_density === opt.id}
							<button
								onclick={() => setCraftingDensity(opt.id)}
								aria-pressed={isActive}
								class="setting-choice px-2 py-1.5 rounded border-2 text-fs-body font-bold transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{opt.label}
							</button>
						{/each}
					</div>
				</div>

				<!-- Last-kill line -->
				<div class="flex items-center justify-between">
					<div class="min-w-0">
						<span class="text-fs-body font-medium text-foreground">{m.settings_layout_last_kill()}</span>
						<p class="help-text">{m.settings_layout_last_kill_sub()}</p>
					</div>
					<ToggleSwitch
						checked={$settingsStore.show_last_kill}
						onchange={setShowLastKill}
						title={m.settings_layout_last_kill()}
					/>
				</div>

				<!-- Used-in panel -->
				<div class="flex items-center justify-between">
					<div class="min-w-0">
						<span class="text-fs-body font-medium text-foreground">{m.settings_layout_used_in()}</span>
						<p class="help-text">{m.settings_layout_used_in_sub()}</p>
					</div>
					<ToggleSwitch
						checked={$settingsStore.show_used_in}
						onchange={setShowUsedIn}
						title={m.settings_layout_used_in()}
					/>
				</div>

				<!-- UI scale -->
				<div class="space-y-1.5">
					<div class="min-w-0">
						<span class="text-fs-body font-medium text-foreground">{m.settings_layout_ui_scale()}</span>
						<p class="help-text">{m.settings_layout_ui_scale_sub()}</p>
					</div>
					<div class="grid grid-cols-4 gap-1.5">
						{#each UI_SCALE_STEPS as step (step)}
							{@const isActive = $settingsStore.ui_scale === step}
							<button
								onclick={() => setUiScale(step)}
								aria-pressed={isActive}
								class="setting-choice px-1.5 py-1.5 rounded border-2 text-fs-body font-bold font-mono transition-all
									{isActive
										? 'border-primary bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground'}"
							>
								{step}%
							</button>
						{/each}
					</div>
					<p class="help-text">{m.settings_layout_ui_scale_note()}</p>
				</div>
			</div>
		{/if}
	</div>

	<!-- ===== NOTIFICATIONS SECTION ===== -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.notifications}
			onclick={() => toggleSection('notifications')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_notifications()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.notifications ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.notifications}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<!-- Boss Spawn Alert -->
				<div class="space-y-1">
					<div class="flex items-center justify-between">
						<span class="text-fs-body font-medium text-foreground">{m.settings_notifications_boss_alert()}</span>
						<ToggleSwitch
						checked={$settingsStore.boss_sound_enabled}
						onchange={setBossSoundEnabled}
						title={m.settings_notifications_boss_alert_title()}
					/>
					</div>
					{#if $settingsStore.boss_sound_enabled || $discordStatus?.choices.bossWarnings}
						<div class="flex items-center gap-1.5">
							<span class="text-fs-meta text-muted-foreground">{m.settings_notifications_alert()}</span>
							<input
								type="text"
								inputmode="numeric"
								pattern="[0-9]*"
								aria-label={m.settings_notifications_alert()}
								value={$settingsStore.boss_alert_minutes}
								oninput={(e) => {
									const input = e.currentTarget.value;
									const val = Number(input);
									if (/^\d+$/.test(input) && val >= 1 && val <= 30) setBossAlertMinutes(val);
								}}
								onblur={(e) => { e.currentTarget.value = String($settingsStore.boss_alert_minutes); }}
								class="w-10 bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
							/>
							<span class="text-fs-meta text-muted-foreground">{m.settings_notifications_min_before()}</span>
						</div>
						{#if $discordStatus?.choices.bossWarnings}
							<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_shared_lead()}</p>
						{/if}
					{/if}
				</div>

				<!-- Timer Completion Sound -->
				<div class="flex items-center justify-between">
					<span class="text-fs-body font-medium text-foreground">{m.settings_notifications_timer_sound()}</span>
					<ToggleSwitch
						checked={$settingsStore.timer_sound_enabled}
						onchange={setTimerSoundEnabled}
						title={m.settings_notifications_timer_sound_title()}
					/>
				</div>

				<!-- New version notice -->
				<div class="flex items-center justify-between">
					<div class="min-w-0">
						<span class="text-fs-body font-medium text-foreground">{m.settings_update_check()}</span>
						<p class="help-text">{m.settings_update_check_sub()}</p>
					</div>
					<ToggleSwitch
						checked={$settingsStore.update_check}
						onchange={setUpdateCheck}
						title={m.settings_update_check()}
					/>
				</div>
				<DiscordNotifications locale={$settingsStore.locale ?? "en"}
					bossLeadMinutes={$settingsStore.boss_alert_minutes} />
				<PictureChannels />
			</div>
		{/if}
	</div>

	<!-- ===== GAME SECTION ===== -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.game}
			onclick={() => toggleSection('game')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_game()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.game ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.game}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<!-- Server Region -->
				<div class="space-y-0.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_game_server_region()}</span>
					<select
						aria-label={m.settings_game_server_region()}
						value={$settingsStore.server_region}
						onchange={(e) => setServerRegion((e.target as HTMLSelectElement).value)}
						class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
					>
						<option value="NA">{m.settings_game_region_na()}</option>
						<option value="EU">{m.settings_game_region_eu()}</option>
						<option value="SEA">{m.settings_game_region_sea()}</option>
						<option value="SA">{m.settings_game_region_sa()}</option>
						<option value="MENA">{m.settings_game_region_mena()}</option>
					</select>
					<span class="help-text">{m.settings_game_server_region_subtitle()}</span>
				</div>

				<!-- Market Region -->
				<div class="space-y-0.5">
					<label for="market-region" class="block text-fs-body font-medium text-foreground">{m.settings_game_market_region()}</label>
					<select
						id="market-region"
						value={validMarket ? $settingsStore.market_region : ""}
						aria-invalid={!validMarket}
						aria-describedby="market-region-help"
						onchange={(e) => setMarketRegion((e.target as HTMLSelectElement).value)}
						class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
					>
						{#if !validMarket}<option value="" disabled>{m.market_prices_choose()}</option>{/if}
						{#each MARKET_REGIONS as code (code)}
							<option value={code}>{marketLabels[code]()}</option>
						{/each}
					</select>
					<span id="market-region-help" class="help-text">{validMarket ? m.settings_game_market_region_subtitle() : m.market_prices_choose()}</span>
				</div>

				<!-- Life Skill Ranks -->
				<div class="space-y-1">
					<span class="block text-fs-body font-semibold text-foreground">{m.settings_game_life_skills()}</span>
					<div class="grid grid-cols-2 gap-2">
						<!-- Cooking -->
						<div class="space-y-0.5">
							<label for="cooking-mastery" class="block text-fs-body font-medium text-foreground">{m.settings_game_cooking_mastery()}</label>
							<input
								id="cooking-mastery"
								type="text"
								inputmode="numeric"
								pattern="[0-9]*"
								value={$settingsStore.cooking_total_mastery}
								oninput={(e) => {
									const val = parseInt(e.currentTarget.value, 10);
									if (!isNaN(val) && val >= 0 && val <= 3000) setCookingTotalMastery(val);
									else if (e.currentTarget.value === '') setCookingTotalMastery(0);
								}}
								placeholder={m.settings_game_mastery_placeholder()}
								class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
							/>
						</div>
						<!-- Alchemy -->
						<div class="space-y-0.5">
							<label for="alchemy-mastery" class="block text-fs-body font-medium text-foreground">{m.settings_game_alchemy_mastery()}</label>
							<input
								id="alchemy-mastery"
								type="text"
								inputmode="numeric"
								pattern="[0-9]*"
								value={$settingsStore.alchemy_total_mastery}
								oninput={(e) => {
									const val = parseInt(e.currentTarget.value, 10);
									if (!isNaN(val) && val >= 0 && val <= 3000) setAlchemyTotalMastery(val);
									else if (e.currentTarget.value === '') setAlchemyTotalMastery(0);
								}}
								placeholder={m.settings_game_mastery_placeholder()}
								class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
							/>
						</div>
					</div>
				</div>

				<!-- Bartering -->
				<div class="space-y-1">
					<span class="block text-fs-body font-semibold text-foreground">{m.settings_game_bartering()}</span>
					<div class="grid grid-cols-2 gap-2">
						<div class="space-y-0.5">
							<label for="barter-rank" class="block text-fs-body font-medium text-foreground">{m.settings_game_barter_level()}</label>
							<select
								id="barter-rank"
								value={$settingsStore.barter_level || "Beginner 1"}
								onchange={(e) => setBarterLevel((e.target as HTMLSelectElement).value)}
								class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
							>
								{#each BARTER_LEVELS as level}
									<option value={level}>{level}</option>
								{/each}
							</select>
						</div>
						<div class="space-y-0.5 flex flex-col justify-end">
							<label class="flex items-center gap-1.5 text-fs-body font-medium text-foreground cursor-pointer py-1">
								<ToggleSwitch checked={$settingsStore.has_value_pack} onchange={setValuePack} />
								{m.settings_game_value_pack()}
							</label>
						</div>
					</div>
				</div>
			</div>
		{/if}
	</div>

	<!-- ===== NOTES SECTION ===== -->
	<!-- Category rename/recolour/delete live here rather than in the note
	     editor: deleteCategory destroys every note in the category, which is
	     not something to sit one stray click from the dropdown you use to
	     switch category while typing. -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.notes}
			onclick={() => toggleSection('notes')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_notes()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.notes ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.notes}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<div class="space-y-0.5">
					<span class="block text-fs-body font-semibold text-foreground">{m.settings_notes_categories()}</span>
					<p class="help-text">{m.settings_notes_categories_subtitle()}</p>
				</div>

				<div class="space-y-1">
					{#each $noteCategoriesStore as cat (cat.key)}
						{@const count = noteCountFor(cat.key)}
						<div class="category-row flex flex-wrap items-center gap-1.5">
							<!-- Colour: cycles the six sticky tones -->
							<button
								onclick={() => cycleColor(cat.key, cat.color)}
								title={m.settings_notes_recolor()}
								aria-label={m.settings_notes_recolor()}
								class="w-3 h-3 rounded-full flex-none border border-border"
								style="background:{STICKY_COLORS[cat.color].fg}"
							></button>
							<input
								type="text"
								aria-label={cat.name}
								value={cat.name}
								maxlength={MAX_CATEGORY_NAME_LEN}
								onblur={(e) => commitRename(cat.key, cat.name, (e.target as HTMLInputElement))}
								onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
								class="flex-1 min-w-0 bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
							/>
							<span class="text-fs-meta font-mono text-[color:var(--ink-faint)] flex-none w-8 text-right">{count}</span>
							{#if confirmingCategory === cat.key}
								<button
									onclick={() => doDeleteCategory(cat.key)}
									class="text-fs-body font-bold text-destructive px-1.5 py-0.5 rounded hover:bg-destructive hover:text-destructive-foreground transition-colors flex-none"
								>{m.settings_notes_delete_yes()}</button>
								<button
									onclick={() => (confirmingCategory = null)}
									class="text-fs-meta text-muted-foreground px-1.5 py-0.5 rounded hover:bg-secondary flex-none"
								>{m.note_remove_confirm_no()}</button>
							{:else}
								<button
									onclick={() => (confirmingCategory = cat.key)}
									disabled={$noteCategoriesStore.length <= 1}
									title={$noteCategoriesStore.length <= 1 ? m.settings_notes_delete_last() : categoryDeleteText(count)}
									aria-label={categoryDeleteText(count)}
									class="w-5 h-5 flex items-center justify-center rounded text-fs-meta text-muted-foreground hover:text-foreground hover:bg-secondary disabled:cursor-not-allowed flex-none"
								>✕</button>
							{/if}
						</div>
					{/each}
				</div>

				{#if confirmingCategory}
					<p class="text-fs-body text-destructive leading-snug">
						{categoryDeleteWarning(noteCountFor(confirmingCategory))}
					</p>
				{/if}

				<button
					onclick={handleAddCategory}
					disabled={$noteCategoriesStore.length >= MAX_CATEGORIES}
					class="text-fs-body font-bold text-primary hover:underline disabled:no-underline"
				>{m.settings_notes_add_category()}</button>
			</div>
		{/if}
	</div>

	<!-- ===== DATA SECTION ===== -->
	<div class="paper-card rounded overflow-hidden">
		<button
			aria-expanded={openSections.data}
			onclick={() => toggleSection('data')}
			class="w-full flex items-center justify-between px-2 py-1.5 hover:bg-secondary/50 transition-colors"
		>
			<h3 class="text-fs-title font-bold text-foreground">{m.settings_section_data()}</h3>
			<svg
				viewBox="0 0 24 24"
				class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 {openSections.data ? 'rotate-180' : ''}"
				fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
			>
				<polyline points="6 9 12 15 18 9" />
			</svg>
		</button>
		{#if openSections.data}
			<div class="px-2 pb-2 space-y-2 border-t border-border/50 pt-1.5">
				<!-- Data Location -->
				<div class="space-y-0.5">
					<span class="block text-fs-body font-medium text-foreground">{m.settings_data_storage_location()}</span>
					<input
						type="text"
						aria-label={m.settings_data_storage_location()}
						value={dataPath}
						readonly
						title={m.settings_data_storage_location_title()}
						class="w-full bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body font-mono focus:outline-hidden focus:ring-1 focus:ring-primary opacity-70"
					/>
				</div>

				<!-- Statistics -->
				<div class="data-stats grid grid-cols-2 gap-1.5">
					<div class="bg-secondary rounded p-1 text-center">
						<p class="text-fs-body font-bold text-primary">{availableFavoritesCount}</p>
						<p class="text-fs-meta text-muted-foreground">{m.settings_data_favorites()}</p>
					</div>
					<div class="bg-secondary rounded p-1 text-center">
						<p class="text-fs-body font-bold text-primary">v{$appVersionStore}</p>
						<p class="text-fs-meta text-muted-foreground">{m.settings_data_version()}</p>
					</div>
				</div>

				<!-- Danger Zone -->
				<div class="pt-1 border-t border-border/50">
					{#if clearConfirmOpen}
						<div class="paper-card rounded p-2 border border-destructive space-y-1.5" role="alertdialog" aria-labelledby="clear-confirm-text">
							<p id="clear-confirm-text" class="text-fs-body text-foreground whitespace-pre-line">{m.settings_data_clear_confirm({ notesLine: clearNotesLine })}</p>
							<div class="space-y-1">
								<Button variant="secondary" size="sm" onclick={handleBackup} disabled={backupRunning} class="w-full">
									{backupRunning ? m.settings_data_backup_running() : m.settings_data_backup_btn()}
								</Button>
								<p class="text-fs-meta break-words {backupError || backupUnsaved ? 'text-destructive' : backupPath ? 'text-foreground' : 'text-muted-foreground'}" role="status">
									{#if backupUnsaved}
										{backupUnsaved}
									{:else if backupError}
										{m.settings_data_backup_failed({ error: backupError })}
									{:else if backupPath}
										{m.settings_data_backup_done({ path: backupPath })}
									{:else}
										{m.settings_data_backup_none()}
									{/if}
								</p>
								<label class="flex items-start gap-2 text-fs-body text-foreground cursor-pointer">
									<input type="checkbox" bind:checked={skipBackup} class="mt-1 shrink-0" />
									<span>{m.settings_data_backup_skip()}</span>
								</label>
							</div>
							<label class="flex items-start gap-2 text-fs-body text-foreground cursor-pointer">
								<input type="checkbox" bind:checked={clearIncludeNotes} class="mt-1 shrink-0" />
								<span>{m.settings_data_clear_notes_checkbox()}</span>
							</label>
							<div class="flex gap-2 justify-end flex-wrap">
								<Button variant="ghost" size="sm" onclick={closeClearConfirm}>{m.settings_data_clear_cancel()}</Button>
								<Button variant="danger" size="sm" onclick={handleClearAllData} disabled={!canClear}>{m.settings_data_clear_confirm_btn()}</Button>
							</div>
						</div>
					{:else}
						<Button variant="danger" size="sm" onclick={openClearConfirm} class="w-full">
							{m.settings_data_clear_all()}
						</Button>
					{/if}
				</div>
			</div>
		{/if}
	</div>

	{/if}
	</ErrorGuard>
	</div>

<style>
	.theme-picker {
		container-type: inline-size;
		min-width: 0;
	}
	.theme-options {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		padding: 4px;
		margin-top: 6px;
		background: var(--track);
		border-radius: 10px;
	}
	.theme-options label {
		position: relative;
		cursor: pointer;
	}
	.theme-options input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
	}
	.theme-options span {
		display: block;
		padding: 7px 4px;
		text-align: center;
		border-radius: 7px;
		font-size: var(--fs-meta);
		font-weight: var(--fw-title);
		overflow-wrap: anywhere;
	}
	.theme-options label:hover span { background: var(--chip); }
	.theme-options input:checked + span {
		color: var(--gold-action-ink);
		background: var(--gold-action);
	}
	.theme-options input:checked + span::before { content: "✓ "; }
	.theme-options input:focus-visible + span {
		outline: 2px solid var(--focus-ring);
		outline-offset: 2px;
	}
	@container (width < 400px) {
		.theme-options { grid-template-columns: 1fr; }
	}

	.settings-view { container: settings / inline-size; }
	.settings-slider { --teal: var(--gold-ink); --slider-hover: var(--ink-mid); }
	.settings-view .paper-card:not([role="alertdialog"]) { border-color: var(--gold-line); }
	button[aria-expanded] { text-align: left; gap: 6px; }
	button[aria-expanded] svg { flex: none; }
	button[aria-expanded="true"] { background: var(--gold-wash); box-shadow: inset 3px 0 var(--gold-ink); }
	button[aria-expanded="true"] :is(h3, svg), .data-stats .text-primary { color: var(--gold-ink); }
	button[aria-expanded]:hover, .setting-choice:hover { background: var(--gold-selected); }
	button[aria-expanded]:focus-visible { outline-offset: -3px; }
	.setting-choice { min-width: 0; overflow-wrap: anywhere; flex-wrap: wrap; }
	.setting-choice[aria-pressed="true"] {
		background: var(--gold-selected);
		border-color: var(--gold-ink);
		color: var(--gold-ink);
	}
	.settings-view :is(select, input[type="text"]) { border-color: var(--gold-line); font-variant-numeric: tabular-nums; }
	.settings-view :is(select, input[type="text"]):focus-visible {
		outline: 2px solid var(--gold-ink);
		outline-offset: 1px;
	}
	.settings-view select[aria-invalid="true"] { border-color: var(--rust-ink); }
	.settings-view input[type="checkbox"] { accent-color: var(--gold-ink); }
	.settings-view .category-row input { min-width: 7ch; }
	.data-stats > div { background: var(--gold-wash); font-variant-numeric: tabular-nums; }
	.settings-view :global(.btn) { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
	.settings-view [role="alertdialog"] { background: var(--rust-tint); }
	.settings-view [role="alertdialog"] :global(.btn-danger:not(:disabled)) {
		color: var(--rust-ink);
		border-color: var(--rust-ink);
		background: var(--card-bg);
	}
	.settings-view [role="alertdialog"] :global(.btn-danger:hover:not(:disabled)) {
		color: hsl(var(--destructive-foreground));
		background: hsl(var(--destructive));
	}
	@container settings (max-width: 365px) {
		.grid-cols-6 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
		.grid-cols-3, .grid-cols-2.gap-2 { grid-template-columns: 1fr; }
		.grid-cols-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
</style>
