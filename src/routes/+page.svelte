<script lang="ts">
	import { fade } from "svelte/transition";
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { getCurrentWebview } from "@tauri-apps/api/webview";
	import { listen, type UnlistenFn } from "@tauri-apps/api/event";
	import { notifyRecoveredFiles } from "$lib/services/recovered-files";
	import TitleBar from "$lib/components/TitleBar.svelte";
	import MiniMode from "$lib/components/MiniMode.svelte";
	import MediumMode from "$lib/components/MediumMode.svelte";
	import PicturePreview from "$lib/components/PicturePreview.svelte";
	import { pictureDialogOpen, pictureRequestStore } from "$lib/stores/picture-request";
	import CraftingScreen from "$lib/components/CraftingScreen.svelte";
	import InventoryView from "$lib/components/InventoryView.svelte";
	import GrindingTracker from "$lib/components/GrindingTracker.svelte";
	import TreasureTracker from "$lib/components/TreasureTracker.svelte";
	import HuntingTracker from "$lib/components/HuntingTracker.svelte";
	import LootView from "$lib/components/LootView.svelte";
	import BarteringView from "$lib/components/BarteringView.svelte";
	import FishingView from "$lib/components/FishingView.svelte";
	import WeeklyTasksView from "$lib/components/WeeklyTasksView.svelte";
	import AboutView from "$lib/components/AboutView.svelte";
	import DashboardView from "$lib/components/DashboardView.svelte";
	import SettingsView from "$lib/components/SettingsView.svelte";
	import StatusStrip from "$lib/components/StatusStrip.svelte";
	import UpdateNotice from "$lib/components/UpdateNotice.svelte";
	import Scratchpad from "$lib/components/Scratchpad.svelte";
	import ItemPanel from "$lib/components/ItemPanel.svelte";
	import AppSearch from "$lib/components/AppSearch.svelte";
	import ToastContainer from "$lib/components/ToastContainer.svelte";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { detachedMap, syncDetachedMapStores } from "$lib/services/detached-map-main";
	import ErrorGuard from "$lib/components/ErrorGuard.svelte";
	import StartupWait from "$lib/components/StartupWait.svelte";
	import SubTabs from "$lib/components/ui/SubTabs.svelte";
	// Tabs import removed — using side nav with direct state switching
	import { onMount, onDestroy } from "svelte";
	import { derived } from "svelte/store";
	import type { BossId, Region } from "$lib/constants/boss-data";
	import { connectDiscordEventHooks } from "$lib/services/discord-event-hooks";
	import { setTrackerTimerCallback } from "$lib/stores/grinding";
	import { recipeRepository } from "$lib/services";
	import {
		catalogsStore,
		activeCategoryStore,
		selectedRecipeStore,
		selectedRecipesByCategoryStore,
		searchTextStore,
		searchTextByCategoryStore,
		showOnlyFavoritesStore,
		initInventory,
		initSettings,
		settingsStore,
		loadCraftingLog,
		loadGrindingData,
		grindingDataStore,
		huntingDataStore,
		selectSpot,
		selectHuntingSpot,
		loadGrindingLog,
		loadPlannerData,
		loadTreasureData,
		loadTreasureProgress,
		loadHuntingData,
		loadHuntingLog,
		loadBarterData,
		loadBarterInventory,
		loadBarterLog,
		loadIslandsData,
		loadBarterMapLayout,
		loadCurrentRoute,
		loadRouteLogs,
		loadShipData,
		loadShipProgress,
		loadSailorRoster,
		loadWeeklyTasksData,
		loadWeeklyTasksProgress,
		loadMarketPrices,
		loadNotesData,
		initNotesSync,
		initAppVersion,
		navigateToRecipeStore,
		viewModeStore,
		activeTabStore,
		clickThroughStore,
		startBossTimer,
		stopBossTimer,
		nextBossSpawn,
		cleanupGrindingTimer,
		discordNotifications,
		saveWindowState,
		setReminderFireCallback,
		startReminderTick,
		stopReminderTick,
		showToast,
		type ActiveTab,
		type FontSize,
	} from "$lib/stores";
	import { appSearchOpenStore, craftingSubTabStore, craftingLogOpenStore, myWorkshopsOpenStore, grindingSubTabStore, type GrindingSubTab } from "$lib/stores/ui-state";
	import { closeItemPanel, navigateToSpotStore } from "$lib/stores/item-info";
	import { showFish } from "$lib/services/fishing-jump";
	import { loadCraftQueue } from "$lib/stores/craft-queue";
	import { checkForUpdateOnStart } from "$lib/stores/update-check";
	import { applyFontSettings } from "$lib/services/font-settings";
	import { createThemeListener, type ResolvedTheme } from "$lib/services/theme";
	import { initLoot, type LootInitHandle } from "$lib/services/loot-init";
	import {
		openScratchpadWindow,
		summonScratchpadWindow,
		saveScratchpadBoundsNow,
	} from "$lib/services/scratchpad-window";
	import {
		openNoteEditor,
		saveNoteEditorBoundsNow,
	} from "$lib/services/note-window";
	import { setShutdownTask, shutdownApp, exitTask } from "$lib/services/app-exit";
	import { listenForSessionEnd } from "$lib/services/session-end";
	import { cleanupManualSessions, initManualSessions } from "$lib/stores/manual-sessions";
	import { isFullModeSize, restoreWindow } from "$lib/services/window-mode";
	import { watchHotkeyStatus } from "$lib/services/hotkey-status";
	import { lateFilesStore } from "$lib/services/disk-wait";
	import { onPadSummon } from "$lib/services/pad-summon";
	import { setFullWindowSize } from "$lib/stores/settings";
	import { cleanupCaptureSession } from "$lib/stores/loot-session";
	import { playBossAlert } from "$lib/utils/audio";
	import { decideShortcut, isTypingTarget } from "$lib/services/app-shortcuts";
	import { m } from "$lib/paraglide/messages";

	const appWindow = getCurrentWindow();

	let loading = $state(true);
	let resolvedTheme = $state<ResolvedTheme>("parchment");
	let themeReady = $state(false);
	const themeListener = createThemeListener((theme) => {
		resolvedTheme = theme;
		document.documentElement.dataset.theme = theme;
	});

	// All three modes share the same root. Never save a media-query result.
	$effect.pre(() => {
		if (!themeReady) return;
		themeListener.setPreference($settingsStore.theme);
		detachedMap.setTheme($settingsStore.theme);
	});
	let error = $state<string | null>(null);
	/** A data file does not answer: the loading screen says so (StartupWait). */
	const diskWaits = $derived(loading && $lateFilesStore.length > 0);

	// Active main tab (side nav)
	let activeTab: ActiveTab = $derived($activeTabStore);
	// Width of the main column in CSS px (zoom included): picks the item panel's shape.
	let mainWidth = $state(0);
	// The rail scrolls on short windows: keep the active button in view.
	let railEl = $state<HTMLElement | null>(null);

	// Rail tabs in their visible order (Ctrl+1..9 follows this order).
	const railTabs = $derived([
		{ id: "crafting", label: m.nav_crafting(), img: "/icons/crafting.png", bottom: false },
		{ id: "timer", label: m.nav_grinding(), img: "/icons/grinding.png", bottom: false },
		{ id: "bartering", label: m.nav_bartering(), img: "/icons/bartering.png", bottom: false },
		{ id: "fishing", label: m.nav_fishing(), img: "/icons/fishing.png", bottom: false },
		{ id: "inventory", label: m.nav_inventory(), img: "/icons/inventory.png", bottom: false },
		{ id: "weekly", label: m.nav_weekly(), img: "/icons/weekly.png", bottom: false },
		{ id: "log", label: m.nav_dashboard(), img: "/icons/dashboard.png", bottom: false },
		{ id: "settings", label: m.nav_settings(), img: "/icons/settings.png", bottom: true },
		{ id: "about", label: m.nav_about(), img: "/icons/about.png", bottom: false },
	]);

	// Instant rail label (replaces the native title): hover and keyboard focus.
	let railTip = $state<{ text: string; n: number; top: number; left: number } | null>(null);
	function showRailTip(btn: HTMLElement, text: string, index: number) {
		const r = btn.getBoundingClientRect();
		railTip = { text, n: index + 1, top: r.top + r.height / 2, left: r.right + 6 };
	}
	function hideRailTip() {
		railTip = null;
	}

	// In-app shortcuts: Ctrl+1..9 (rail tabs), "/" (focus the screen's search field), Ctrl+K
	// (search across the app) and, in the mini and medium widgets, Ctrl+N (the scratchpad's own window).
	function findSearchField(): HTMLInputElement | null {
		const fields = document.querySelectorAll<HTMLInputElement>("main [data-app-search]");
		for (const f of fields) if (!f.disabled && f.offsetParent !== null) return f;
		return null;
	}
	function handleShortcutKeydown(e: KeyboardEvent) {
		if ($pictureRequestStore) return;
		const action = decideShortcut(e, {
			typing: isTypingTarget(e.target),
			fullMode: $viewModeStore === "full" && !loading && !error,
			widgetMode: $viewModeStore !== "full" && !loading && !error,
		});
		if (!action || pictureDialogOpen()) return;
		if (action.kind === "tab") {
			const tab = railTabs[action.index];
			if (!tab) return;
			e.preventDefault();
			activeTabStore.set(tab.id as ActiveTab);
		} else if (action.kind === "pad") {
			e.preventDefault();
			void summonScratchpadWindow();
		} else if (action.kind === "find") {
			e.preventDefault();
			appSearchOpenStore.update((open) => !open);
		} else {
			const field = findSearchField();
			if (!field) return;
			e.preventDefault();
			field.focus();
			field.select();
		}
	}
	let unlistenClickThrough: UnlistenFn | null = null;
	let unlistenPadSummon: UnlistenFn | null = null;
	let lootHandle: LootInitHandle | null = null;
	let unlistenCloseRequested: UnlistenFn | null = null;
	let unlistenSessionEnd: UnlistenFn | null = null;
	let unlistenResized: UnlistenFn | null = null;
	let unlistenMoved: UnlistenFn | null = null;
	let unsubscribeSettings: (() => void) | null = null;
	let unsubscribeDiscordBoss: (() => void) | null = null;
	let discordHooks: ReturnType<typeof connectDiscordEventHooks> | null = null;
	let mounted = false;

	// Debounce window-state captures so a drag or resize doesn't spam disk writes.
	// persistWindowState() schedules a save; the 500ms debounce inside the settings
	// store coalesces multiple captures into a single write.
	let windowStateDebounce: ReturnType<typeof setTimeout> | null = null;
	function schedulePersistWindowState() {
		if (windowStateDebounce) clearTimeout(windowStateDebounce);
		windowStateDebounce = setTimeout(() => {
			if (!loading) persistWindowState();
		}, 300);
	}

	// Boss alert tracking — prevent re-firing for the same spawn
	let lastAlertedSpawnTime: number | null = null;
	let bossAlertInitialized = false;

	const FONT_ZOOM: Record<FontSize, string> = {
		xs: "0.85",
		small: "0.92",
		default: "1",
		large: "1.10",
		xl: "1.25",
		xxl: "1.45",
	};

	// Save current window state to settings
	async function persistWindowState() {
		try {
			// A minimized window reports the Windows "iconic" sentinel position
			// (-32000,-32000) and a collapsed size; persisting that strands the
			// window off-screen on the next launch. Keep the last normal state.
			if (await appWindow.isMinimized()) return;
			// innerSize, not outerSize: the saved size is restored with setSize(),
			// which sets the inner size. Saving the outer size grew the window by
			// its invisible frame (16x9 px) on every launch and every return to full.
			const size = await appWindow.innerSize();
			const pos = await appWindow.outerPosition();
			const mode = $viewModeStore;
			saveWindowState({
				width: size.width,
				height: size.height,
				x: pos.x,
				y: pos.y,
				view_mode: mode,
			});
			// The full-mode size gets its own record: window_state above is
			// rewritten with the widget size while mini/medium shows, which is
			// why returning to full used to land on the default size.
			if (mode === "full" && (await isFullModeSize(size.width, size.height, await appWindow.scaleFactor()))) {
				const prev = $settingsStore.full_window_size;
				if (!prev || prev.width !== size.width || prev.height !== size.height) {
					setFullWindowSize({ width: size.width, height: size.height });
				}
			}
		} catch {
			// Window API may not be available during SSR
		}
	}

	onMount(syncDetachedMapStores);
	$effect(() => {
		getCurrentLocale();
		detachedMap.refreshLocale();
	});
	onMount(async () => {
		mounted = true;
		document.documentElement.dataset.theme = "boot";
		try {
			// The recipe catalogues are the slow part and show no message of
			// their own: start them first. Settings come next and alone,
			// because the loaders below build their "could not be loaded"
			// toasts the moment they fail, and that text is written in the
			// language initSettings applies. In parallel they spoke English
			// to a Spanish user. One small file; the catalogues still load
			// meanwhile.
			const catalogsLoading = recipeRepository.loadAll();
			catalogsLoading.catch(() => {}); // reported by the Promise.all below; this only avoids a stray unhandled rejection while settings load
			await initSettings();
			if (!mounted) return;
			themeReady = true;
			// Load all data in parallel
			const [catalogs] = await Promise.all([
				catalogsLoading,
				initInventory(),
				loadCraftingLog(),
				initManualSessions(),
				loadGrindingData(),
				loadGrindingLog(),
				loadPlannerData(),
				loadTreasureData(),
				loadTreasureProgress(),
				loadHuntingData(),
				loadHuntingLog(),
				loadBarterData(),
				loadBarterInventory(),
				loadBarterLog(),
				loadIslandsData(),
				loadBarterMapLayout(),
				loadCurrentRoute(),
				loadRouteLogs(),
				loadShipData(),
				loadShipProgress(),
				loadSailorRoster(),
				loadWeeklyTasksData(),
				loadWeeklyTasksProgress(),
				loadMarketPrices(),
				loadNotesData().then(() => initNotesSync()),
				loadCraftQueue(),
				initAppVersion(),
				initLoot().then((h) => {
					lootHandle = h;
				}),
			]);
			if (!mounted) return;

			catalogsStore.set(catalogs);

			// Every store has loaded: report any data file Rust had to set aside.
			void notifyRecoveredFiles();

			// The scratchpad was detached when the app last closed (or the
			// detached-by-default migration just set it) — respawn its window.
			// focus:false — a boot spawn must not steal focus from the main window.
			if ($settingsStore.scratchpad_detached) {
				void openScratchpadWindow({ focus: false });
			}

			// The editor was open when the app last closed — reopen it on the
			// same note. teardownNoteEditorForExit skips the destroy handler
			// precisely so note_editing_id survives to be read here.
			const heldNote = $settingsStore.note_editing_id;
			if (heldNote) {
				void openNoteEditor(heldNote);
			}

			// Apply transparency, font, and always-on-top whenever settings change.
			// All fields are normalized by initSettings before the subscription fires,
			// so no `??` fallbacks needed here.
			unsubscribeSettings = settingsStore.subscribe((settings) => {
				document.documentElement.style.setProperty("--app-opacity", String(settings.transparency));
				applyFontSettings(settings.font_family, settings.font_bold);
				appWindow.setAlwaysOnTop(settings.always_on_top).catch((e) => {
					console.warn("Failed to set always-on-top:", e);
				});
			});

			if ($settingsStore.window_state) await restoreWindow(appWindow, $settingsStore.window_state);
			if (!mounted) return;

			// Start boss countdown timer
			startBossTimer();

			// Wire reminder firing: toast + reuse the boss-alert sound. The store
			// only invokes this when a reminder's `when` time has arrived and
			// `fired` is still false. One-shot — see notes store.
			setReminderFireCallback((r, observedMs, startup) => {
				showToast(m.notes_reminder_fired({ title: r.title }), "info", 6000);
				void playBossAlert();
				discordHooks?.reminderFired(r, observedMs, startup);
			});
			startReminderTick();

			if (appWindow.label === "main" && getCurrentWebview().label === "main") {
				discordHooks = connectDiscordEventHooks(discordNotifications, getCurrentLocale);
				setTrackerTimerCallback(discordHooks.timerChanged);
				const bossSchedule = derived([nextBossSpawn, settingsStore], ([next, settings]) => ({
					observedMs: next ? next.spawnDate.getTime() - next.remainingMs : Date.now(),
					monotonicMs: performance.now(),
					region: (settings.server_region ?? "NA") as Region,
					leadMinutes: settings.boss_alert_minutes,
					hiddenBosses: (settings.hidden_bosses ?? []) as BossId[],
					group: next ? { spawnMs: next.spawnDate.getTime(), visibleBossIds: next.spawn.bosses } : null,
				}));
				unsubscribeDiscordBoss = bossSchedule.subscribe(discordHooks.observeBoss);
			}

			// Listen for click-through toggle event from Rust (Ctrl+Shift+L global shortcut)
			unlistenClickThrough = await listen("toggle-click-through", async () => {
				const current = !$clickThroughStore;
				clickThroughStore.set(current);
				await appWindow.setIgnoreCursorEvents(current);
			});

			// Ctrl+Shift+L / Ctrl+Shift+End / Ctrl+Alt+N are registered by Rust
			// after startup and may be taken by another program: tell the user
			// which one.
			void watchHotkeyStatus();

			// Ctrl+Alt+N while this window shows the mini or medium widget: the
			// docked pad only exists in full mode, so the pad opens in its own
			// window instead (it takes the cursor on open). In full mode the
			// docked Scratchpad answers the same event itself.
			unlistenPadSummon = await onPadSummon("main", () => {
				if ($viewModeStore !== "full") void openScratchpadWindow();
			});

			// Capture window state on every resize/move, debounced so a drag doesn't
			// spam disk writes. persistWindowState() schedules the settings save;
			// the exit flush below writes any pending change before the process ends.
			unlistenResized = await appWindow.onResized(() => {
				schedulePersistWindowState();
			});
			unlistenMoved = await appWindow.onMoved(() => {
				schedulePersistWindowState();
			});

			// What must be saved before the process ends. Every way of quitting
			// runs this exactly once through shutdownApp() (app-exit.ts), which
			// first asks whether every note is saved and warns once if not: the
			// title bar's ✕ calls it directly, and the OS close (Alt+F4, the
			// taskbar) arrives at onCloseRequested below.
			const persistWindowStateNow = async () => {
				if (windowStateDebounce) {
					clearTimeout(windowStateDebounce);
					windowStateDebounce = null;
				}
				await persistWindowState();
			};
			setShutdownTask(() =>
				exitTask({ windowState: persistWindowStateNow, loot: async () => lootHandle?.flush(), map: detachedMap.shutdown }),
			);

			// OS close: Tauri's onCloseRequested would destroy only this window
			// after the handler. Prevent that and take the one exit path, which
			// flushes and then ends the process.
			unlistenCloseRequested = await appWindow.onCloseRequested(async (event) => {
				event.preventDefault();
				await shutdownApp();
			});

			// Windows shutting down or signing out sends no close request: save
			// only, nothing closes (another program may still cancel it).
			unlistenSessionEnd = await listenForSessionEnd(() =>
				Promise.all([persistWindowStateNow(), saveScratchpadBoundsNow(), saveNoteEditorBoundsNow()]),
			);

			loading = false;

			// Once a day at most, and nothing waits for it.
			void checkForUpdateOnStart();
		} catch (e) {
			themeReady = true;
			error = e instanceof Error ? e.message : "Failed to load data";
			loading = false;
		}
	});

	onDestroy(() => {
		mounted = false;
		unsubscribeDiscordBoss?.();
		discordHooks?.stop();
		discordHooks = null;
		setTrackerTimerCallback(null);
		setReminderFireCallback(null);
		themeListener.dispose();
		if (typeof document !== "undefined") delete document.documentElement.dataset.theme;
		stopBossTimer();
		stopReminderTick();
		cleanupGrindingTimer();
		cleanupManualSessions();
		cleanupCaptureSession();
		unlistenClickThrough?.();
		unlistenPadSummon?.();
		unlistenCloseRequested?.();
		unlistenSessionEnd?.();
		setShutdownTask(null);
		unlistenResized?.();
		unlistenMoved?.();
		unsubscribeSettings?.();
		void lootHandle?.cleanup();
		if (windowStateDebounce) clearTimeout(windowStateDebounce);
	});

	// Save window state when view mode changes
	$effect(() => {
		const mode = $viewModeStore;
		// Debounce to let window resize settle before saving
		const timeout = setTimeout(() => {
			if (!loading) persistWindowState();
		}, 500);
		return () => clearTimeout(timeout);
	});


	// Boss spawn alert — play sound when remaining time crosses below threshold
	$effect(() => {
		const next = $nextBossSpawn;
		const settings = $settingsStore;
		if (!next || loading) return;

		const thresholdMs = settings.boss_alert_minutes * 60 * 1000;
		const spawnTime = next.spawnDate.getTime();

		// Sound off: stay silent, but remember a spawn already inside the window, so turning
		// the sound on mid-window does not play the alert for it at once.
		if (!settings.boss_sound_enabled) {
			if (next.remainingMs <= thresholdMs) lastAlertedSpawnTime = spawnTime;
			return;
		}

		// On first run, mark current spawn as alerted if already within threshold (no sound on launch)
		if (!bossAlertInitialized) {
			bossAlertInitialized = true;
			if (next.remainingMs <= thresholdMs) {
				lastAlertedSpawnTime = spawnTime;
			}
			return;
		}

		// Fire alert when we cross below the threshold for a new spawn
		if (next.remainingMs <= thresholdMs && lastAlertedSpawnTime !== spawnTime) {
			lastAlertedSpawnTime = spawnTime;
			void playBossAlert();
		}
	});

	// Watch for jump-to-craft navigation from CraftingPlanner. Setting the
	// category store directly (not setActiveCategory) bypasses the per-category
	// memory restore so the jumped-to recipe wins.
	$effect(() => {
		const nav = $navigateToRecipeStore;
		if (nav) {
			// The item panel can send you here from any screen.
			activeTabStore.set("crafting");
			craftingSubTabStore.set(nav.category);
			// The craft log and My Workshops replace the recipe view: close them or the jump shows nothing.
			craftingLogOpenStore.set(false);
			myWorkshopsOpenStore.set(false);
			activeCategoryStore.set(nav.category);
			selectedRecipeStore.set(nav.recipe);
			searchTextStore.set(nav.recipe.name);
			showOnlyFavoritesStore.set(false);
			navigateToRecipeStore.set(null);
		}
	});

	// "Drops at" and "Fished at" in the item panel jump to a spot or a fish. This page owns
	// the tab state, so it consumes the request.
	$effect(() => {
		const nav = $navigateToSpotStore;
		if (!nav) return;
		navigateToSpotStore.set(null);
		if (nav.kind === "fishing") {
			if (showFish(nav.fishId, nav.zone)) activeTabStore.set("fishing");
		} else if (nav.kind === "grinding") {
			const spot = $grindingDataStore?.spots.find((sp) => sp.id === nav.spotId);
			if (!spot) return;
			activeTabStore.set("timer");
			grindingSubTabStore.set("tracker");
			selectSpot(spot);
		} else {
			const spot = $huntingDataStore?.spots.find((sp) => sp.id === nav.spotId);
			if (!spot) return;
			activeTabStore.set("timer");
			grindingSubTabStore.set("hunting");
			selectHuntingSpot(spot);
		}
	});

	$effect(() => {
		void activeTab;
		railEl?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest" });
	});

	// The item panel is a transient lookup: a tab or sub-tab change (or a widget mode)
	// closes it. Focus is not restored: the icon that opened it has left the page.
	$effect(() => {
		void activeTab;
		void $grindingSubTabStore;
		void $craftingSubTabStore;
		void $viewModeStore;
		closeItemPanel(false);
	});

	// Mirror selectedRecipeStore + searchTextStore changes into per-category memory
	// so that when the user picks a recipe or types a search, the memory stays in sync.
	$effect(() => {
		const cat = $activeCategoryStore;
		const rec = $selectedRecipeStore;
		selectedRecipesByCategoryStore.update((m) => (m[cat] === rec ? m : { ...m, [cat]: rec }));
	});
	$effect(() => {
		const cat = $activeCategoryStore;
		const search = $searchTextStore;
		searchTextByCategoryStore.update((m) => (m[cat] === search ? m : { ...m, [cat]: search }));
	});

	// Widget modes float a rounded paper shell on the transparent window —
	// keep the body ground from painting behind its corners.
	$effect(() => {
		document.body.classList.toggle("widget-mode", $viewModeStore !== "full");
	});

	// The ONE webview-zoom writer. Two settings ride on zoom and they compose:
	//   - UI scale (7.3)
	//   - Font size
	// Both apply to the full window only. The mini/medium widgets are
	// fixed-size windows (400x56, 460x150 logical) whose layouts assume 1:1:
	// at Font size XL the mini's Close button landed outside the window and
	// medium clipped, so the zoom is pinned to 1 while a widget shows.
	// Anything else that calls setZoom will fight this effect and lose, because
	// the effect re-runs on every settings write.
	$effect(() => {
		const full = $viewModeStore === "full";
		const uiScale = full ? ($settingsStore.ui_scale ?? 100) / 100 : 1;
		const fontZoom = full ? parseFloat(FONT_ZOOM[$settingsStore.font_size] ?? "1") : 1;
		getCurrentWebview()
			.setZoom(uiScale * fontZoom)
			.catch((e) => console.warn("Failed to set zoom:", e));
	});
</script>

<svelte:window onkeydown={handleShortcutKeydown} />

{#if $clickThroughStore}
	<div class="fixed inset-0 z-50 pointer-events-none rounded click-through-border">
		<div class="absolute top-0 left-1/2 -translate-x-1/2 bg-card/90 text-accent text-fs-body font-bold px-2 py-px rounded-b border border-t-0 border-accent/40">
			Ctrl+Shift+L
		</div>
	</div>
{/if}
{#key $viewModeStore}
<div in:fade={{ duration: 150, delay: 50 }} out:fade={{ duration: 100 }}>
{#if $viewModeStore === "mini"}
	<!-- Mini Mode Widget -->
	<div class="h-screen w-screen">
		{#if diskWaits}<StartupWait shape="mini" />{:else}<ErrorGuard shape="mini"><MiniMode /></ErrorGuard>{/if}
	</div>
{:else if $viewModeStore === "medium"}
	<!-- Medium Mode Widget -->
	<div class="h-screen w-screen">
		{#if diskWaits}<StartupWait shape="medium" />{:else}<ErrorGuard shape="medium"><MediumMode /></ErrorGuard>{/if}
	</div>
{:else}
	<!-- Keep Modern Gold local to full mode, including during widget transitions. -->
	<div class="modern-gold flex flex-col h-screen overflow-hidden relative z-[1]">
		<!-- Title Bar -->
		<div class="shrink-0">
			<TitleBar starting={loading} />
		</div>

		{#if !loading && !error}
			<ErrorGuard shape="part"><UpdateNotice /></ErrorGuard>
		{/if}

		<!-- Boss row — full-width status strip above the rail and content
		     (slot 0; strip_slot preference can dock it below the body or hide it) -->
		{#if !loading && !error && $settingsStore.strip_slot === "top"}
			<div class="shell-strip shell-strip-top">
				<ErrorGuard shape="part" resetKey={activeTab}><StatusStrip craftingActions={activeTab === "crafting"} /></ErrorGuard>
			</div>
		{/if}

		<!-- Body: Side Nav + Content (16px page padding, 16px gap — spec 5a;
		     tighter on short or narrow windows, see .shell-body) -->
		<div class="shell-body">

			<!-- Side Navigation -->
			{#if !loading && !error}
				<nav class="nav-rail z-30" bind:this={railEl} onscroll={hideRailTip}>
					{#each railTabs as tab, i}
						<button
							onclick={() => activeTabStore.set(tab.id as ActiveTab)}
							onmouseenter={(e) => showRailTip(e.currentTarget, tab.label, i)}
							onmouseleave={hideRailTip}
							onfocus={(e) => { if (e.currentTarget.matches(":focus-visible")) showRailTip(e.currentTarget, tab.label, i); }}
							onblur={hideRailTip}
							class="rail-btn {activeTab === tab.id ? 'rail-active' : ''} {tab.bottom ? 'mt-auto' : ''}"
							aria-label={tab.label}
							aria-keyshortcuts="Control+{i + 1}"
							aria-current={activeTab === tab.id ? "page" : undefined}
						>
							<img src={tab.img} alt="" class="rail-icon" />
						</button>
					{/each}
				</nav>
				{#if railTip}
					<!-- position: fixed so the rail's scroll overflow cannot clip it -->
					<div class="rail-tip" role="tooltip" style="top:{railTip.top}px;left:{railTip.left}px">
						<span>{railTip.text}</span><span class="rail-tip-key">Ctrl+{railTip.n}</span>
					</div>
				{/if}
			{/if}

			<!-- Main Content Area -->
			<main class="flex-1 flex overflow-hidden min-w-0 relative" bind:clientWidth={mainWidth}>
				<!-- Scrollable content — top row is the status strip (boss row), per spec 5a -->
				<div class="flex-1 overflow-auto flex flex-col min-h-0 min-w-0" class:crafting-scroll={activeTab === "crafting"}>
					{#if loading}
						<div class="shell-loading text-center py-8" role="status">
							<p class="timer-accent text-fs-body">{m.chrome_loading()}</p>
							{#if diskWaits}
								<StartupWait />
							{:else}
								<p class="text-[var(--ink-faint)] text-fs-meta mt-1">{m.chrome_loading_subtitle()}</p>
							{/if}
						</div>
					{:else if error}
						<div class="shell-error text-center py-8" role="alert">
							<p class="text-destructive text-fs-body">{m.chrome_error()}</p>
							<p class="text-[var(--ink-faint)] text-fs-meta mt-1">{error}</p>
						</div>
					{:else}
						<ErrorGuard resetKey={activeTab}>
							<!-- Crafting -->
							{#if activeTab === "crafting"}
								<CraftingScreen />

							<!-- Inventory -->
							{:else if activeTab === "inventory"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<InventoryView />
								</div>

							<!-- Dashboard -->
							{:else if activeTab === "log"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<DashboardView {resolvedTheme} />
								</div>

							<!-- Grinding -->
							{:else if activeTab === "timer"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<!-- Sub-tabs (unified, sticky) -->
									<div class="subtab-bar sticky top-3 z-10 mb-2 -mx-2 px-2 border-b border-outline-variant shrink-0" style="background: var(--surface-lowest);">
										<SubTabs
											tabs={[
												{ id: "tracker", label: m.grinding_subtab_tracker() },
												{ id: "treasures", label: m.grinding_subtab_treasures() },
												{ id: "hunting", label: m.grinding_subtab_hunting() },
												{ id: "ocr", label: m.grinding_subtab_ocr() },
											]}
											active={$grindingSubTabStore}
											onSelect={(id) => grindingSubTabStore.set(id as GrindingSubTab)}
										/>
									</div>

									<div class="flex-1 flex flex-col min-h-0">
										<ErrorGuard resetKey={$grindingSubTabStore}>
											{#if $grindingSubTabStore === "tracker"}
												<GrindingTracker />
											{:else if $grindingSubTabStore === "treasures"}
												<TreasureTracker />
											{:else if $grindingSubTabStore === "hunting"}
												<HuntingTracker />
											{:else}
												<LootView />
											{/if}
										</ErrorGuard>
									</div>
								</div>

							<!-- Bartering -->
							{:else if activeTab === "bartering"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<BarteringView />
								</div>

							<!-- Fishing -->
							{:else if activeTab === "fishing"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<FishingView />
								</div>

							<!-- Weekly Tasks -->
							{:else if activeTab === "weekly"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<WeeklyTasksView />
								</div>

							<!-- Settings -->
							{:else if activeTab === "settings"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<SettingsView {resolvedTheme} />
								</div>

							<!-- About -->
							{:else if activeTab === "about"}
								<div class="paper-card card-frame p-3 flex-1 flex flex-col min-h-0">
									<AboutView />
								</div>
							{/if}
						</ErrorGuard>
					{/if}
				</div>

				<!-- Item details: a drawer beside the screen when the main column is wide
				     enough to keep a usable screen next to it, a modal sheet over it when not. -->
				<ErrorGuard shape="part" resetKey={activeTab}><ItemPanel wide={mainWidth >= 720} /></ErrorGuard>
			</main>
		</div>

		<!-- Boss row docked below the body (strip_slot = "bottom", spec order 9) -->
		{#if !loading && !error && $settingsStore.strip_slot === "bottom"}
			<div class="shell-strip shell-strip-bottom">
				<ErrorGuard shape="part" resetKey={activeTab}><StatusStrip craftingActions={activeTab === "crafting"} /></ErrorGuard>
			</div>
		{/if}
	</div>
{/if}
</div>
{/key}

{#if $viewModeStore === "full" && !loading}
	<ErrorGuard shape="part" resetKey={activeTab}><Scratchpad /></ErrorGuard>
{/if}

{#if $viewModeStore === "full" && !loading && !error && $appSearchOpenStore}
	<ErrorGuard shape="part" onfailure={() => appSearchOpenStore.set(false)}><AppSearch /></ErrorGuard>
{/if}

{#if $pictureRequestStore && appWindow.label === "main" && getCurrentWebview().label === "main"}
	{#key $pictureRequestStore}
		<ErrorGuard shape="part" onfailure={() => pictureRequestStore.set(null)}>
			<PicturePreview request={$pictureRequestStore} />
		</ErrorGuard>
	{/key}
{/if}
<ToastContainer />

<style>
	.crafting-scroll { container-type: size; }
	.click-through-border {
		/* Still on purpose. This shows while the player is in the game, and a pulsing border
		   repaints the window on every frame (about 25% of a processor core at 144 Hz). */
		border: 2px solid hsl(var(--accent) / 0.8);
	}

	/* ── Shell spacing (spec 5a: 16 px page padding, 16 px gap) ── */
	.shell-strip {
		flex: none;
		padding: 12px 16px 0;
	}
	.shell-strip-bottom {
		padding: 0 16px 12px;
	}
	.shell-body {
		display: flex;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		gap: 16px;
		padding: 12px 16px 16px;
	}

	/* Short or narrow window (the minimum 480x500 at Font size XL is
	   384x400 CSS px): the chrome gives its space back to the content. */
	@media (max-height: 600px), (max-width: 520px) {
		.shell-strip { padding: 8px 10px 0; }
		.shell-strip-bottom { padding: 0 10px 8px; }
		.shell-body {
			gap: 10px;
			padding: 8px 10px 10px;
		}
	}
</style>
