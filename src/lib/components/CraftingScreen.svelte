<!--
	Crafting — full-window screen (spec 5a). Content column ordered by CSS
	`order` so slots stay configurable: status strip (0) · page head (1) ·
	search wrapper with the summoned list (3) · selected recipe detail (5) ·
	queued (7, Phase 4). No permanent table: the recipe list is summoned under
	the search field while it has focus / a query, and dismisses on pick, Esc
	or click-away.

	Economics: the profit of a recipe is the saved Central Market price of one
	product (docs/MARKET_PRICES_DESIGN.md), loaded only by "Refresh prices".
	Ingredient prices, cost to craft and market tiles stay out: the detail card
	shows the computable block (stocked · craftable · mastery) and the profit
	line. See PARCHMENT_REDESIGN_TODO.
-->
<script lang="ts">
	import { tick, untrack } from "svelte";
	import type { Recipe, RecipeCategory } from "$lib/models";
	import { listSignature, openHighlight, restoreAction, placeToSave, type OpenList } from "$lib/services/list-place";
	import { exactRecipeMatchesFirst } from "$lib/services/exact-product-search";
	import {
		activeCatalogStore,
		activeCategoryStore,
		setActiveCategory,
		selectedRecipeStore,
		searchTextStore,
		showOnlyFavoritesStore,
		filteredRecipesStore,
		favoritesStore,
		inventoryStore,
		setInventoryQuantity,
		catalogsStore,
		recipeIndexStore,
		navigateToRecipeStore,
	} from "$lib/stores";
	import { craftingSubTabStore, craftingLogOpenStore, craftingCraftableOnlyStore, craftingSortStore, craftingListPlaceStore, furnitureFilterStore, myWorkshopsOpenStore, processingFilterStore, alchemyCrystalsOnlyStore, type CraftingSubTab } from "$lib/stores/ui-state";
	import { activeTabStore } from "$lib/stores/view-mode";
	import { settingsTabStore, settingsFocusFieldStore } from "$lib/stores/ui-state";
	import { ownedHouseCount, ownedRegions } from "$lib/services/my-workshops";
	import { toggleFavorite as toggleSettingsFavorite, settingsStore } from "$lib/stores/settings";
	import { getHeldQuantity, inventoryKey } from "$lib/services/inventory-keys";
	import { marketPricesStore, marketPricesRefreshingStore, refreshCategoryPrices } from "$lib/stores/market-prices";
	import { resolveMarketRegion } from "$lib/stores/market-region";
	import type { MarketRegion } from "$lib/services/persistence";
	import { priceOf, craftSilver, productGameId, sortByProfit, formatMarketPriceTime, formatProfitCompact } from "$lib/services/market-prices";
	import { planRecipeConsumption } from "$lib/services/ingredient-allocation";
	import { craftingLogStore, pendingCraftSharingStore } from "$lib/stores/crafting-log";
	import { logCraft, undoLoggedCraft, type LogCraftOptions } from "$lib/services/craft-undo";
	import { selectCraftResult, selectedCraftRecipe } from "$lib/services/craft-session-result";
	import { openPicture } from "$lib/stores/picture-request";
	import {
		completedRecipeCraftingSessionStore, craftingSessionStore, reviewRecipeCraftingSessionStore,
		startCraftingSession, startRecipeCraftingSession, stoppedRecipeCraftingSessionStore,
	} from "$lib/stores/crafting-session";
	import type { PictureSource, RecordedOutput } from "$lib/models/session-sharing";
	import CraftExtraOutputs from "$lib/components/CraftExtraOutputs.svelte";
	import {
		craftQueueStore,
		craftQueueSecPerCraftStore,
		addToQueue,
		removeFromQueue,
		setQueueQuantity,
		setSecPerCraft,
	} from "$lib/stores/craft-queue";
	import { tickStore } from "$lib/stores/boss-timer";
	import { activeSessionStore } from "$lib/stores/active-session";
	import { createPlan } from "$lib/stores/planner";
	import { showToast } from "$lib/stores/toast";
	import { getMaterialExplanation } from "$lib/constants/materials";
	import {
		itemPanelStore,
		itemIndexStore,
		ensureItemIndex,
		openItemPanel,
	} from "$lib/stores/item-info";
	import { directUsedInCount, isDesignItem, isPermitItem } from "$lib/services/item-usage";
	import {
		DEFAULT_FURNITURE_FILTER,
		FURNITURE_LEVEL_OPTIONS,
		craftedAtRows,
		distinctWorkshopCount,
		filterFurniture,
		furnitureMenuCounts,
		isFurnitureFilterActive,
		sortFurniture,
		typesInRegion,
		workshopsInRegion,
		type FurnitureFilter,
		type FurnitureWorkshopType,
	} from "$lib/services/furniture-filter";
	import {
		alternativesLine,
		anyIngredientHeld as anyHeldIn,
		calculateCanCraft as canCraftWith,
		isSlotCovered,
		stockedSlotCount,
		validAlternatives,
	} from "$lib/services/recipe-stock";
	import { FURNITURE_KINDS, type FurnitureKind } from "$lib/services/furniture-kinds";
	import {
		DEFAULT_PROCESSING_FILTER,
		PROCESSING_METHODS,
		buildProcessingItems,
		gearOnlyMatchCount,
		gearWayCount,
		hiddenByGear,
		isProcessingFilterActive,
		orderWays,
		processingList,
		shownWays,
		yieldRange,
		type ProcessingFilter,
		type ProcessingItem,
		type ProcessingRow,
	} from "$lib/services/processing-browse";
	import { ingredientMatchReason, usesExactIngredient } from "$lib/services/match-reason";
	import { sameNameDifferences } from "$lib/services/recipe-index";
	import { allRecipesStore } from "$lib/stores/planner";
	import { processingMethodLabel } from "$lib/utils/processing-labels";
	import { isCrystalName } from "$lib/services/crystal-filter";
	import ErrorGuard from "./ErrorGuard.svelte";
	import CraftingPlanner from "./CraftingPlanner.svelte";
	import CraftingLogView from "./CraftingLogView.svelte";
	import FurnitureCraftedAt from "./FurnitureCraftedAt.svelte";
	import MyWorkshopsPanel from "./MyWorkshopsPanel.svelte";
	import ItemIcon from "./ItemIcon.svelte";
	import { typeOptionLabel, workshopTypeFull, workshopTypeShort } from "./furniture-labels";
	import { SubTabs, Button, QuantityInput } from "$lib/components/ui";
	import { formatQuantity } from "$lib/utils/quantity-format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { formatListDate } from "$lib/utils/format";
	import { startOfLocalDay } from "$lib/utils/note-format";
	import { m } from "$lib/paraglide/messages";
	import { otherMethodsMatchText, queueBatchesText, queueCraftsText } from "$lib/utils/count-labels";

	// ── Sub-tab (segmented control in the page head) ──
	function handleSubTabSelect(id: string) {
		craftingLogOpenStore.set(false);
		craftingSubTabStore.set(id as CraftingSubTab);
		if (id === "cooking" || id === "alchemy" || id === "draughts" || id === "furniture" || id === "processing") {
			setActiveCategory(id);
		}
	}

	// ── Furniture (docs/WORKSHOP_CRAFTING_DESIGN.md): a fourth category with houses, not mastery ──
	const isFurniture = $derived($activeCategoryStore === "furniture");
	// The tab is offered only when the catalog has recipes (the public build ships no data).
	const furnitureCatalog = $derived($catalogsStore.get("furniture") ?? null);
	const workshops = $derived(furnitureCatalog?.workshops ?? new Map());
	// recipe id -> kind; empty when the kinds file is missing, and then the Kind chip is hidden.
	const furnitureKinds = $derived(furnitureCatalog?.kinds ?? new Map());
	const hasKinds = $derived(!!furnitureCatalog?.kinds);
	const furnitureFilter = $derived($furnitureFilterStore);
	function setFurnitureFilter(patch: Partial<FurnitureFilter>) {
		furnitureFilterStore.update((f) => ({ ...f, ...patch }));
	}
	function clearFurnitureFilters() {
		furnitureFilterStore.set({ ...DEFAULT_FURNITURE_FILTER });
	}

	// ── My workshops (W4): the houses you set and their levels (settings), the panel (session store) ──
	const owned = $derived($settingsStore.my_workshops ?? {});
	const ownedCount = $derived(ownedHouseCount(owned, workshops));
	// The panel replaces the search card, list and card on Furniture, the way Craft log does.
	const workshopsPanelOpen = $derived(isFurniture && $myWorkshopsOpenStore);
	function toggleCraftLog() {
		const next = !$craftingLogOpenStore;
		if (next) myWorkshopsOpenStore.set(false);
		craftingLogOpenStore.set(next);
	}
	function openMyWorkshops() {
		craftingLogOpenStore.set(false);
		myWorkshopsOpenStore.set(true);
		listOpen = false;
		void tick().then(() => document.getElementById("mw-title")?.focus());
	}
	function closeMyWorkshops() {
		myWorkshopsOpenStore.set(false);
		void tick().then(() => document.getElementById("my-workshops-toggle")?.focus());
	}
	function toggleMyWorkshops() {
		if ($myWorkshopsOpenStore) closeMyWorkshops();
		else openMyWorkshops();
	}
	// "Balenos, Serendia and Calpheon" in the reader's language.
	function listText(items: string[]): string {
		try {
			return new Intl.ListFormat(getCurrentLocale(), { type: "conjunction" }).format(items);
		} catch {
			return items.join(", ");
		}
	}

	// ── Processing (docs/CRAFTING_DATA_DESIGN.md §10): one row per item, its ways under the card ──
	const isProcessing = $derived($activeCategoryStore === "processing");
	const isAlchemy = $derived($activeCategoryStore === "alchemy");
	const keepListOpen = $derived(isFurniture || isProcessing);
	// The tab is offered only when the catalog has recipes (the public build ships no data).
	const processingCatalog = $derived($catalogsStore.get("processing") ?? null);
	const procFilter = $derived($processingFilterStore);
	function setProcFilter(patch: Partial<ProcessingFilter>) {
		processingFilterStore.update((f) => ({ ...f, ...patch }));
	}
	// "Clear filters" resets what filters (Method, the gear switch); Sort and the open list stay.
	function clearProcFilters() {
		processingFilterStore.update((f) => ({ ...f, method: DEFAULT_PROCESSING_FILTER.method, showGear: DEFAULT_PROCESSING_FILTER.showGear, crystalsOnly: DEFAULT_PROCESSING_FILTER.crystalsOnly }));
	}
	const procActive = $derived(isProcessingFilterActive(procFilter));
	// "Crystals" pill: Processing keeps it in its filter, Alchemy in its own store (both survive navigation).
	const crystalsOn = $derived(isProcessing ? procFilter.crystalsOnly : $alchemyCrystalsOnlyStore);
	function toggleCrystals() {
		if (isProcessing) setProcFilter({ crystalsOnly: !procFilter.crystalsOnly });
		else alchemyCrystalsOnlyStore.update((v) => !v);
	}

	// The recipe an item already has outside processing: the Planner's one (services/recipe-index.ts).
	function findExisting(name: string) {
		const entry = $recipeIndexStore.get(name.toLowerCase());
		return entry && entry.category !== "processing" ? { recipe: entry.recipe, category: entry.category as string } : null;
	}
	const processingItems = $derived.by((): ProcessingItem[] =>
		processingCatalog ? buildProcessingItems(processingCatalog.recipes, findExisting) : [],
	);
	const processingByKey = $derived(new Map(processingItems.map((i) => [i.key, i])));

	// The category a shown recipe belongs to: the tab's own, except on Processing, where an item that
	// already has a cooking or alchemy recipe shows that recipe (artboard 8). The index knows the catalog.
	const selectedCraft = $derived(selectedCraftRecipe($selectedRecipeStore, $activeCategoryStore, $catalogsStore));
	const shownCategory = $derived(selectedCraft?.category ?? $activeCategoryStore);
	const cardCatalog = $derived(isProcessing ? ($catalogsStore.get(shownCategory) ?? null) : $activeCatalogStore);
	const shownIsWay = $derived(isProcessing && shownCategory === "processing");

	// ── Mastery for the page head + detail card ──
	const mastery = $derived(
		shownCategory === "cooking"
			? $settingsStore.cooking_total_mastery
			: shownCategory === "furniture" || shownCategory === "processing"
				? 0
				: $settingsStore.alchemy_total_mastery,
	);
	const MASTERY_CAP = 2000;

	// Mastery lives in Settings → Game; this opens it on the matching field.
	function openMasterySettings() {
		settingsFocusFieldStore.set(shownCategory === "cooking" ? "cooking-mastery" : "alchemy-mastery");
		settingsTabStore.set("general");
		activeTabStore.set("settings");
	}

	// ── Craftable computation (checks object-format alternatives) ──
	// The rule lives in services/recipe-stock.ts, shared with the stocked count and
	// the row's short state, so the three cannot disagree.
	function calculateCanCraft(recipe: Recipe | null): number {
		return canCraftWith(recipe, $inventoryStore);
	}

	// ── Reverse index: how many recipes use each recipe's output (all catalogs) ──
	// Built by services/item-usage.ts once the catalogs are in; it also feeds the
	// item panel.
	$effect(() => {
		void $catalogsStore;
		void ensureItemIndex();
	});

	function usedInCountFor(recipe: Recipe): number {
		return directUsedInCount($itemIndexStore, recipe.name);
	}

	// ── Market prices (docs/MARKET_PRICES_DESIGN.md): profit = the market price of one product ──
	// Same region rule as the grinding tracker's fetch. Only the saved prices of THIS region are read,
	// so switching the Market Region shows that region's prices or "—", never the other one's.
	const marketRegion = $derived(resolveMarketRegion($settingsStore));
	const profitOf = $derived.by(() => {
		const gameIds = $itemIndexStore?.gameIds;
		const file = $marketPricesStore;
		const region = marketRegion;
		return (name: string, bdolyticsId?: number): number | null =>
			gameIds && region ? priceOf(file, region, productGameId(name, gameIds, bdolyticsId)) : null;
	});
	const refreshingCategory = $derived($marketPricesRefreshingStore);
	const pricesCategory = $derived(isProcessing ? "processing" : $activeCategoryStore);
	const pricesFetchedAt = $derived(marketRegion ? $marketPricesStore.regions[marketRegion]?.fetchedAt[pricesCategory] ?? null : null);
	let refreshingMarket = $state<MarketRegion | null>(null);
	let previousMarket: MarketRegion | null | undefined;
	let switchedMarket = $state(false);
	let failedCategories = $state<Record<string, boolean>>({});
	$effect(() => {
		const region = marketRegion;
		if (previousMarket !== undefined && previousMarket !== region) switchedMarket = true;
		previousMarket = region;
	});
	const localDayStart = $derived(startOfLocalDay($tickStore));
	const pricesFromText = $derived(pricesFetchedAt === null ? null : m.market_prices_from({
		time: formatMarketPriceTime(
			pricesFetchedAt,
			localDayStart,
			$settingsStore.clock_format_24h ?? true,
			(when, today) => formatListDate(when, getCurrentLocale(), today),
		),
	}));
	const pricesStampText = $derived(
		!marketRegion ? m.market_prices_invalid()
			: refreshingCategory === pricesCategory && refreshingMarket === marketRegion ? m.market_prices_refreshing()
			: failedCategories[`${marketRegion}:${pricesCategory}`] ? m.market_prices_failed()
			: pricesFromText !== null ? pricesFromText
			: switchedMarket ? m.market_prices_switched()
			: m.market_prices_none()
	);
	// The whole category, not the filtered list, so the sort is complete.
	async function refreshPrices() {
		const region = marketRegion;
		if (!region || refreshingCategory !== null) return;
		const category = pricesCategory;
		const key = `${region}:${category}`;
		const products = isProcessing
			? processingItems.map((i) => ({ name: i.name }))
			: ($activeCatalogStore?.recipes ?? []).map((r) => ({ name: r.name, bdolyticsId: r.bdolytics_id }));
		switchedMarket = false;
		failedCategories[key] = false;
		refreshingMarket = region;
		try {
			const result = await refreshCategoryPrices(category, products);
			failedCategories[key] = !result.cancelled && result.failedBatches > 0;
		} catch (error) {
			console.error("Failed to refresh category prices:", error);
			failedCategories[key] = true;
		} finally {
			refreshingMarket = null;
		}
	}
	// The selected recipe's profit (the card's line). Null when it has no price in this region.
	const cardProfit = $derived($selectedRecipeStore ? profitOf($selectedRecipeStore.name, $selectedRecipeStore.bdolytics_id) : null);
	function profitCompact(p: number | null): string {
		return p === null ? "—" : formatProfitCompact(p, getCurrentLocale());
	}
	function profitFull(p: number | null): string {
		return p === null ? "—" : p.toLocaleString(getCurrentLocale());
	}

	// ── Summoned list ──
	let listOpen = $state(false);
	// Rows take the highlight on mousemove, not mouseenter: a list that changes under a resting mouse fires
	// mouseenter, and Enter would then pick the row under the mouse.
	let highlightIndex = $state(0);
	let listEl: HTMLDivElement | null = $state(null);
	let listRowsEl: HTMLDivElement | null = $state(null);

	// Craftable count per recipe of the active catalog, computed once per inventory/catalog change and read by
	// the craftable-only filter and every row (never per row).
	const craftableById = $derived.by(() => {
		const map = new Map<string, number>();
		// Processing counts its own default ways inside processingList (4,000+ recipes are not all needed).
		if (isProcessing) return map;
		for (const r of $activeCatalogStore?.recipes ?? []) map.set(r.id, canCraftWith(r, $inventoryStore));
		return map;
	});

	// Processing: one row per item, filtered and sorted by the pure service. Search, Favorites only and
	// Can process now are the shared crafting stores; Method, Sort and the gear switch are processingFilterStore.
	const procOptions = $derived({
		query: $searchTextStore,
		favoritesOnly: $showOnlyFavoritesStore,
		favorites: $favoritesStore,
		craftableOnly: $craftingCraftableOnlyStore,
		filter: procFilter,
		canMake: (r: Recipe) => canCraftWith(r, $inventoryStore),
		usedIn: (name: string) => directUsedInCount($itemIndexStore, name),
		profitOf: (name: string) => profitOf(name),
	});
	const procResult = $derived(isProcessing ? processingList(processingItems, procOptions) : null);
	const procRows = $derived<ProcessingRow[]>(procResult?.rows ?? []);

	// Furniture narrows the shared search/favorites result by region, type, level and Manor, and sorts
	// ignoring a leading bracket tag. Filtering runs here, in $derived, never in a store.
	const baseList = $derived.by(() => {
		if (isProcessing) return procRows.map((r) => r.recipe);
		const list = isFurniture
			? sortFurniture(filterFurniture($filteredRecipesStore, workshops, furnitureFilter, furnitureKinds, owned))
			: isAlchemy && $alchemyCrystalsOnlyStore
				? $filteredRecipesStore.filter((r) => isCrystalName(r.name))
				: $filteredRecipesStore;
		return $craftingSortStore === "profit" ? sortByProfit(list, profitOf) : list;
	});
	// Every recipe that passes search, favourites, "craftable now" and the Furniture filters; the list scrolls.
	const matches = $derived.by(() => {
		let list = baseList;
		if (isProcessing) return list;
		if ($craftingCraftableOnlyStore) list = list.filter((r) => (craftableById.get(r.id) ?? 0) > 0);
		const catalog = $activeCatalogStore;
		return exactRecipeMatchesFirst(list, $searchTextStore, (r) => r.name, (r, query) =>
			usesExactIngredient(r, query, (id) => catalog?.itemFor(id).name ?? id),
		);
	});

	$effect(() => {
		if (highlightIndex >= matches.length) highlightIndex = 0;
	});

	function scrollRowIntoView(idx: number, block: ScrollLogicalPosition = "nearest") {
		requestAnimationFrame(() => {
			const rows = listRowsEl;
			const el = rows?.querySelector(`[data-idx="${idx}"]`);
			if (!rows || !el) return;
			const bounds = rows.getBoundingClientRect();
			const row = el.getBoundingClientRect();
			if (block === "center") rows.scrollTop += row.top - bounds.top + (row.height - bounds.height) / 2;
			else if (row.top < bounds.top) rows.scrollTop += row.top - bounds.top;
			else if (row.bottom > bounds.bottom) rows.scrollTop += row.bottom - bounds.bottom;
		});
	}
	function moveHighlight(idx: number) {
		highlightIndex = Math.max(0, Math.min(idx, matches.length - 1));
		scrollRowIntoView(highlightIndex);
	}
	// Columns of the rendered grid (1 for rows). Read from the browser each time it is needed, so a resize
	// or a different font size is always honoured.
	function gridColumns(): number {
		if (!isFurniture || !listRowsEl) return 1;
		const tracks = getComputedStyle(listRowsEl).gridTemplateColumns;
		if (!tracks || tracks === "none") return 1;
		return Math.max(1, tracks.split(" ").filter(Boolean).length);
	}
	// Items that fit in the visible part of the list (for PageUp / PageDown): rows, or rows x columns in the grid.
	function visibleRowCount(): number {
		const row = listRowsEl?.querySelector(isFurniture ? ".tile" : ".list-row") as HTMLElement | null;
		if (!listRowsEl || !row || row.offsetHeight === 0) return 5;
		const gap = isFurniture ? 6 : 2;
		return Math.max(1, Math.floor(listRowsEl.clientHeight / (row.offsetHeight + gap))) * gridColumns();
	}
	// Up / Down: one tile row in the grid (stays put on the first / last row), one row elsewhere.
	function moveVertical(dir: 1 | -1) {
		const cols = gridColumns();
		if (cols === 1) return moveHighlight(highlightIndex + dir);
		const target = highlightIndex + dir * cols;
		if (target < 0) return;
		if (target >= matches.length) {
			const lastRowStart = Math.floor((matches.length - 1) / cols) * cols;
			if (highlightIndex >= lastRowStart) return;
			return moveHighlight(matches.length - 1);
		}
		moveHighlight(target);
	}

	// ── Your place in the list ──
	// The signature names the result set the offset belongs to (see services/list-place.ts).
	const listSig = $derived(
		listSignature({
			search: $searchTextStore,
			favoritesOnly: $showOnlyFavoritesStore,
			craftableOnly: $craftingCraftableOnlyStore,
			furniture: isFurniture
				? { ...furnitureFilter, sort: $craftingSortStore }
				: isProcessing
					? { method: procFilter.method, sort: procFilter.sort, showGear: procFilter.showGear, crystalsOnly: procFilter.crystalsOnly }
					: isAlchemy
						? { crystalsOnly: $alchemyCrystalsOnlyStore, sort: $craftingSortStore }
						: { sort: $craftingSortStore },
		}),
	);
	let liveScroll = 0;
	let wasOpen = false;
	// The list was closed and typing opened it (Escape, then more text): start on the first row.
	let openedByTyping = false;
	function handleSearchInput() {
		openedByTyping = !listOpen;
		listOpen = true;
	}
	// The tab and result set the open list belongs to, captured when it opens (or when the tab changes
	// under it). The deferred close saves these, never the live values.
	let openList: OpenList | null = null;
	let lastSig = "";
	let lastCategory: RecipeCategory | null = null;

	function flushPlace() {
		const saved = placeToSave(openList, liveScroll);
		openList = null;
		if (!saved) return;
		const category = saved.category as RecipeCategory;
		craftingListPlaceStore.update((s) => ({ ...s, [category]: saved.place }));
	}
	function beginPlace() {
		const category = $activeCategoryStore;
		openList = { category, signature: listSig };
		liveScroll = 0;
		const selId = $selectedRecipeStore?.id;
		const typed = openedByTyping;
		openedByTyping = false;
		const selIdx = selId && !typed ? matches.findIndex((r) => r.id === selId) : -1;
		const action = restoreAction(typed ? undefined : $craftingListPlaceStore[category], listSig, selIdx);
		highlightIndex = openHighlight(typed, selIdx, highlightIndex);
		void tick().then(() => {
			if (!listRowsEl) return;
			if (action.kind === "offset") listRowsEl.scrollTop = action.scrollTop;
			else if (action.kind === "index") scrollRowIntoView(action.index, "center");
			else listRowsEl.scrollTop = 0;
		});
	}

	// Open: restore the place. Close: save it. The scroll offset is tracked as it happens, since the
	// list element is gone by the time the close is seen.
	$effect(() => {
		const open = listOpen;
		if (open === wasOpen) return;
		wasOpen = open;
		untrack(() => {
			if (open) beginPlace();
			else flushPlace();
		});
	});
	// A different result set while the list is open starts at the top. A different tab while it is open
	// saves the old tab's place first, then opens the new tab's.
	$effect(() => {
		const sig = listSig;
		const category = $activeCategoryStore;
		if (sig === lastSig && category === lastCategory) return;
		const tabChanged = category !== lastCategory;
		lastSig = sig;
		lastCategory = category;
		untrack(() => {
			if (!listOpen) return;
			if (tabChanged && openList) {
				// The old signature and scroll are still the captured ones.
				flushPlace();
				beginPlace();
				return;
			}
			if (openList) openList = { ...openList, signature: sig };
			liveScroll = 0;
			highlightIndex = 0;
			if (listRowsEl) listRowsEl.scrollTop = 0;
		});
	});

	// Menu counts: each option shows how many recipes it would leave with the other filters applied.
	const furnitureCraftable = $derived($craftingCraftableOnlyStore ? craftableById : undefined);
	const furnitureCounts = $derived(isFurniture
		? furnitureMenuCounts($filteredRecipesStore, workshops, furnitureFilter, furnitureKinds, owned, furnitureCraftable)
		: null);
	// "Other" is offered only when something falls into it (or it is the chosen value).
	const kindChoices = $derived(FURNITURE_KINDS.filter((k) => k !== "other" || (furnitureCounts?.kinds.get(k) ?? 0) > 0 || furnitureFilter.kind === k));
	const furnitureActive = $derived(isFurnitureFilterActive(furnitureFilter));
	const TYPE_ORDER: FurnitureWorkshopType[] = ["furniture", "old-moon", "specialty"];

	function optionLabel(label: string, count: number): string {
		return m.furniture_filter_option_count({ label, count });
	}

	// The summary line of a list row: the best-matching house first, then "+N more".
	function summaryFor(recipe: Recipe) {
		const rows = craftedAtRows(recipe, workshops, furnitureFilter, owned);
		const first = rows[0];
		if (!first) return null;
		return { first, more: rows.length - 1 };
	}

	// The empty result always says why and offers the way out.
	// "In my workshops" never turns itself off (artboard 6): with no house set, or none in the chosen region,
	// or a search that only other workshops answer, the list says so and offers the way out.
	const furnitureEmpty = $derived.by(() => {
		if (!isFurniture || matches.length > 0) return null;
		const f = furnitureFilter;
		if (f.mine && ownedCount === 0) return { kind: "mine-none" as const };
		if (f.mine && f.region !== "all") {
			const regions = ownedRegions(owned, workshops);
			if (!regions.includes(f.region)) return { kind: "mine-region" as const, region: f.region, list: listText(regions) };
		}
		const query = $searchTextStore.trim();
		if (f.mine && query !== "" && baseList.length === 0) {
			const elsewhere = filterFurniture($filteredRecipesStore, workshops, { ...f, mine: false }, furnitureKinds, owned);
			const craftable = furnitureCraftable;
			const other = craftable ? elsewhere.filter((r) => (craftable.get(r.id) ?? 0) > 0).length : elsewhere.length;
			if (other > 0) return { kind: "mine-search" as const, query, other };
		}
		if (f.region !== "all" && f.type !== "all" && !typesInRegion(workshops, f.region).includes(f.type)) {
			const list = [...new Set(workshopsInRegion(workshops, f.region).map((w) => workshopTypeFull(w)))].join(", ");
			return { kind: "no-type" as const, type: f.type, region: f.region, list };
		}
		return { kind: "generic" as const };
	});
	// Processing: an empty list always says why (artboard 6) and offers the one action that brings results back.
	type ProcEmpty =
		| { kind: "favorites" }
		| { kind: "craftable" }
		| { kind: "method"; method: string; query: string; count: number }
		| { kind: "gear"; query: string; count: number }
		| { kind: "generic"; query: string };
	const procEmpty = $derived.by((): ProcEmpty | null => {
		if (!isProcessing || !procResult || procResult.rows.length > 0) return null;
		const query = $searchTextStore.trim();
		const o = procOptions;
		if (o.favoritesOnly && processingList(processingItems, { ...o, craftableOnly: false }).rows.length === 0) return { kind: "favorites" };
		if (o.craftableOnly && processingList(processingItems, { ...o, craftableOnly: false }).rows.length > 0) return { kind: "craftable" };
		if (query !== "" && procFilter.method !== "all" && procResult.allMethods > 0) {
			return { kind: "method", method: processingMethodLabel(procFilter.method), query, count: procResult.allMethods };
		}
		if (query !== "" && !procFilter.showGear) {
			const count = gearOnlyMatchCount(processingItems, o);
			if (count > 0) return { kind: "gear", query, count };
		}
		return { kind: "generic", query };
	});
	// An item the search names but the switch hides (every way melts gear): a notice above the results.
	const procHidden = $derived(isProcessing ? (hiddenByGear(processingItems, $searchTextStore, procFilter.showGear)[0] ?? null) : null);

	// The method chip's menu: each option shows how many items it leaves with the other filters applied.
	function procOptionLabel(label: string, count: number): string {
		return m.processing_filter_option_count({ label, count });
	}
	function categoryLabel(category: string): string {
		switch (category) {
			case "cooking":
				return m.log_filter_cooking();
			case "alchemy":
				return m.log_filter_alchemy();
			case "draughts":
				return m.log_filter_draughts();
			case "furniture":
				return m.log_filter_furniture();
			case "processing":
				return m.log_filter_processing();
			default:
				return category;
		}
	}
	function waysText(count: number): string {
		return count === 1 ? m.processing_other_ways_one() : m.processing_other_ways_count({ count: count.toLocaleString() });
	}
	function procHead(): string {
		const items = procRows.length;
		const ways = waysText(procResult?.wayTotal ?? 0);
		return items === 1 ? m.processing_head_items_one({ ways }) : m.processing_head_items({ count: items.toLocaleString(), ways });
	}
	function inputsText(recipe: Recipe, category: string): string {
		// Processing inputs are item names already; the other catalogs map ids to names.
		const catalog = category === "processing" ? null : $catalogsStore.get(category);
		return recipe.ingredients
			.map((i) => `${catalog ? catalog.itemFor(i.itemId).name : i.itemId} ×${formatQuantity(i.amount, getCurrentLocale())}`)
			.join(", ");
	}
	// The row's second line (where Cooking shows the effect): the way, its inputs; "+N ways" or "another way".
	function procRowLine(row: ProcessingRow): string {
		const r = row.recipe;
		const lead = row.isWay ? processingMethodLabel(r.method) : categoryLabel(row.item.existing?.category ?? "");
		return `${lead} · ${inputsText(r, row.isWay ? "processing" : (row.item.existing?.category ?? "processing"))}`;
	}
	// Two recipes for one item (Makgeolli from Dough or from Corn Dough) have one name in the list.
	const sameName = $derived(isProcessing || isFurniture ? new Map<string, string>() : sameNameDifferences($activeCatalogStore?.recipes ?? []));
	// The queue spans every category: two recipes with one name (Makgeolli) get "uses Dough" under the name.
	const queueSameName = $derived(sameNameDifferences($allRecipesStore.filter((r) => r.category !== "furniture").map((r) => r.recipe)));
	// "uses Beer": why a row is in the list when only an ingredient matched, else what tells it apart
	// from another recipe with the same name (null otherwise).
	function matchedViaIngredient(recipe: Recipe): string | null {
		const reason =
			ingredientMatchReason(recipe, $searchTextStore, (id) => $activeCatalogStore?.itemFor(id)?.name ?? id) ??
			sameName.get(recipe.id) ??
			null;
		return reason === null ? null : m.crafting_match_uses({ name: reason });
	}
	// Processing: the row's way is the one the search led to; its inputs are named by id.
	function procMatchedVia(row: ProcessingRow): string | null {
		const reason = ingredientMatchReason({ name: row.item.name, ingredients: row.recipe.ingredients }, $searchTextStore, (id) => id);
		return reason === null ? null : m.crafting_match_uses({ name: reason });
	}
	function moreWaysText(count: number): string {
		return count === 1 ? m.processing_more_ways_one() : m.processing_more_ways({ count: count.toLocaleString() });
	}

	// Favourites or "Craftable now" left nothing: name the toggle and offer to turn it off, on every tab.
	const toggleEmpty = $derived.by((): "favorites" | "craftable" | null => {
		if (matches.length > 0) return null;
		if (isProcessing) return procEmpty?.kind === "favorites" || procEmpty?.kind === "craftable" ? procEmpty.kind : null;
		if ($showOnlyFavoritesStore && baseList.length === 0) return "favorites";
		if ($craftingCraftableOnlyStore && baseList.length > 0) return "craftable";
		return null;
	});
	function turnOffToggle(which: "favorites" | "craftable") {
		if (which === "favorites") showOnlyFavoritesStore.set(false);
		else craftingCraftableOnlyStore.set(false);
	}
	function noTypeMessage(type: FurnitureWorkshopType, region: string): string {
		if (type === "old-moon") return m.furniture_empty_no_old_moon({ region });
		if (type === "specialty") return m.furniture_empty_no_specialty({ region });
		return m.furniture_empty_no_furniture({ region });
	}

	const KIND_LABELS: Record<FurnitureKind, () => string> = {
		table: () => m.furniture_kind_table(),
		chair: () => m.furniture_kind_chair(),
		sofa_bench: () => m.furniture_kind_sofa_bench(),
		bed: () => m.furniture_kind_bed(),
		storage: () => m.furniture_kind_storage(),
		bookshelf_shelf: () => m.furniture_kind_bookshelf_shelf(),
		lighting: () => m.furniture_kind_lighting(),
		carpet_floor: () => m.furniture_kind_carpet_floor(),
		wall: () => m.furniture_kind_wall(),
		plants: () => m.furniture_kind_plants(),
		tableware_kitchen: () => m.furniture_kind_tableware_kitchen(),
		outdoor_manor: () => m.furniture_kind_outdoor_manor(),
		decoration: () => m.furniture_kind_decoration(),
		other: () => m.furniture_kind_other(),
	};
	function kindLabel(kind: FurnitureKind): string {
		return KIND_LABELS[kind]();
	}

	// A tile's tooltip: the name, then the same summary the rows used to show.
	function tileTitle(recipe: Recipe): string {
		const sum = summaryFor(recipe);
		const price = profitOf(recipe.name, recipe.bdolytics_id);
		const profit = price === null ? "" : `\n${m.market_profit_value({ amount: profitFull(price) })}`;
		if (!sum) return `${recipe.name}${profit}`;
		const parts = [workshopTypeShort(sum.first.workshop), sum.first.workshop.house, m.furniture_summary_level({ level: sum.first.level })];
		if (sum.more > 0) parts.push(m.furniture_summary_more({ count: sum.more }));
		return `${recipe.name}\n${parts.join(" · ")}${profit}`;
	}

	// The hero line: the house when there is one, else how many workshops craft it.
	function craftedHero(recipe: Recipe): string {
		const rows = craftedAtRows(recipe, workshops);
		if (rows.length === 0) return "";
		return rows.length === 1 ? m.furniture_hero_one({ house: rows[0].workshop.house }) : m.furniture_hero_many({ count: rows.length });
	}

	// On Furniture the list stays open while focus is anywhere in the search area, so a filter change
	// shows its result at once.
	let searchWrapEl: HTMLDivElement | null = $state(null);
	function handleWrapFocusIn() {
		if (keepListOpen) listOpen = true;
	}
	function handleWrapFocusOut(e: FocusEvent) {
		if (!keepListOpen) return;
		const next = e.relatedTarget as Node | null;
		if (next && searchWrapEl?.contains(next)) return;
		setTimeout(() => {
			if (!searchWrapEl?.contains(document.activeElement)) listOpen = false;
		}, 150);
	}

	// A pick from the list leaves the search box as typed, so reopening shows the same results.
	function pickFromList(recipe: Recipe) {
		selectedRecipeStore.set(recipe);
		listOpen = false;
		// A search can start at the bottom of the previous recipe.
		searchWrapEl?.closest(".crafting-scroll")?.scrollTo({ top: 0 });
	}
	// A jump from the detail card (ingredient link, "used in" chip) clears the search: the list on
	// reopening is the whole tab with the recipe highlighted.
	function jumpToRecipe(recipe: Recipe) {
		searchWrapEl?.closest(".crafting-scroll")?.scrollTo({ top: 0 });
		// A recipe of another tab (an ingredient made by processing, a "used in" chip) opens in its own tab.
		const category = $recipeIndexStore.get(recipe.id.toLowerCase())?.category;
		if (category && category !== $activeCategoryStore) {
			navigateToRecipeStore.set({ recipe, category });
			listOpen = false;
			return;
		}
		selectedRecipeStore.set(recipe);
		searchTextStore.set("");
		listOpen = false;
	}

	function handleSearchKeyDown(e: KeyboardEvent) {
		if (!listOpen) {
			if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length > 0) {
				e.preventDefault();
				listOpen = true;
			}
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			moveVertical(1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			moveVertical(-1);
		} else if (e.key === "PageDown") {
			e.preventDefault();
			moveHighlight(highlightIndex + visibleRowCount());
		} else if (e.key === "PageUp") {
			e.preventDefault();
			moveHighlight(highlightIndex - visibleRowCount());
		} else if (e.key === "Enter") {
			e.preventDefault();
			const recipe = matches[highlightIndex];
			if (recipe) pickFromList(recipe);
		} else if (e.key === "Escape") {
			e.preventDefault();
			listOpen = false;
		} else if (e.key === "Home") {
			e.preventDefault();
			moveHighlight(0);
		} else if (e.key === "End") {
			e.preventDefault();
			moveHighlight(matches.length - 1);
		}
	}

	function clearSearch() {
		searchTextStore.set("");
		handleSearchInput();
	}

	// ── Cross-catalog lookups (navigate to an ingredient's own recipe) ──
	function findRecipeByItemId(itemId: string): Recipe | null {
		const searchId = itemId.toLowerCase();
		for (const catalog of $catalogsStore.values()) {
			// An existing recipe wins (the Planner's rule); processing is looked up by item below.
			if (catalog.category === "processing") continue;
			for (const recipe of catalog.recipes) {
				if (recipe.id.toLowerCase() === searchId || recipe.name.toLowerCase() === searchId) {
					return recipe;
				}
			}
		}
		// A processed ingredient opens its item's default way in the Processing tab.
		return processingByKey.get(inventoryKey(itemId))?.defaultRecipe ?? null;
	}
	function navigateToRecipe(itemId: string) {
		const found = findRecipeByItemId(itemId);
		if (found) jumpToRecipe(found);
	}

	// ── Used-in list for the selected recipe (named chips, per-craft qty) ──
	// The header counts every recipe that uses it; the chips show the first six.
	const usedInAll = $derived.by(() => {
		const recipe = $selectedRecipeStore;
		if (!recipe) return [];
		const searchName = recipe.name.toLowerCase();
		const results: Array<{ recipe: Recipe; amount: number }> = [];
		for (const catalog of $catalogsStore.values()) {
			for (const r of catalog.recipes) {
				if (r.id === recipe.id) continue;
				const ing = r.ingredients.find((i) => i.itemId.toLowerCase() === searchName);
				if (ing) results.push({ recipe: r, amount: ing.amount });
			}
		}
		return results;
	});
	const usedInRecipes = $derived(usedInAll.slice(0, 6));

	// Plurals: paraglide messages here carry no plural syntax, so the singular
	// form is its own `_one` key (same convention as ShipMaterialTotals).
	function usedInHeader(count: number): string {
		return count === 1 ? m.crafting_used_in_header_one() : m.crafting_used_in_header({ count });
	}
	function ingredientCount(count: number): string {
		return count === 1 ? m.crafting_ingredient_count_one() : m.crafting_ingredient_count({ count });
	}

	// ── Selected recipe derived data ──
	const canCraft = $derived(calculateCanCraft($selectedRecipeStore));
	// A slot an alternative covers counts as stocked, the same rule as calculateCanCraft.
	const stockedCount = $derived(stockedSlotCount($selectedRecipeStore, $inventoryStore));
	// Rust is kept for the shortfall that matters: a recipe with nothing of any
	// ingredient held is simply unstocked, so its rows stay neutral ink and the
	// summary line alone states the gap.
	const anyIngredientHeld = $derived(anyHeldIn($selectedRecipeStore, $inventoryStore));
	function isFavorite(recipeId: string | undefined): boolean {
		if (!recipeId) return false;
		return $favoritesStore.has(recipeId);
	}
	function ingredientName(itemId: string): string {
		return cardCatalog?.itemFor(itemId)?.name ?? itemId;
	}

	// ── Log a craft ──
	// Not persisted on purpose: an open half-filled form is a transient action,
	// not view state (same as the planner's "creating" flag).
	let showLogger = $state(false);
	let logCrafted = $state(1);
	let logYielded = $state(1);
	let extraOutputs = $state.raw<RecordedOutput[] | null>([]);
	let stoppedTimerId = $state<string | undefined>();
	let lastCraftSource = $state.raw<Extract<PictureSource, { kind: "craft" }> | null>(null);
	const readyCraftSource = $derived(lastCraftSource && selectedCraft
		&& lastCraftSource.category === selectedCraft.category && lastCraftSource.recipeId === selectedCraft.recipeId
		&& selectCraftResult($craftingLogStore, lastCraftSource, $pendingCraftSharingStore)
		? lastCraftSource : null);
	const timedCraftSource = $derived.by(() => {
		const clock = $completedRecipeCraftingSessionStore;
		if (!clock || clock.category !== selectedCraft?.category || clock.recipeId !== selectedCraft.recipeId) return null;
		const { category, recipeId, timerId } = clock;
		const source = { kind: "timedRecipe", category, recipeId, timerId } as const;
		return selectCraftResult($craftingLogStore, source, $pendingCraftSharingStore) ? source : null;
	});
	// The boss bar holds the pause and stop buttons, so no timer starts while that bar is hidden.
	const canTimeRecipe = $derived(!$activeSessionStore && !$stoppedRecipeCraftingSessionStore
		&& $settingsStore.strip_slot !== "hidden");
	function timeRecipe() {
		if (!selectedCraft || !startRecipeCraftingSession(selectedCraft)) return;
		// The button leaves the card once the timer runs. Keep the keyboard on the recipe.
		void tick().then(() => document.getElementById("crafting-recipe-title")?.focus({ preventScroll: true }));
	}
	const loggerConflict = $derived.by(() => {
		const clock = $craftingSessionStore?.recipeClock;
		const selected = $selectedRecipeStore;
		return clock && selected && (clock.category !== shownCategory || clock.recipeId !== selected.id) ? clock : null;
	});
	const conflictRecipeName = $derived(loggerConflict
		? $catalogsStore.get(loggerConflict.category)?.recipes.find((recipe) => recipe.id === loggerConflict.recipeId)?.name
		: undefined);
	// Processing: Yielded starts at crafted × the lower number of the yield range, until the player types in it.
	let yieldTouched = $state(false);
	const loggerLower = $derived(shownIsWay ? ($selectedRecipeStore?.outputAmount ?? 1) : 1);
	function setLogCrafted(value: number) {
		logCrafted = value;
		if (shownIsWay && !yieldTouched) logYielded = value * loggerLower;
	}

	// The selected recipe changed: a form opened for the previous one closes.
	let loggerRecipeId: string | null = null;
	$effect(() => {
		const id = $selectedRecipeStore ? `${shownCategory}:${$selectedRecipeStore.id}` : null;
		if (id !== loggerRecipeId) {
			loggerRecipeId = id;
			lastCraftSource = null;
			closeLogger(false);
		}
	});

	$effect(() => {
		const request = $reviewRecipeCraftingSessionStore;
		const stopped = $stoppedRecipeCraftingSessionStore;
		if (!request || !stopped || stopped.clock.timerId !== request || !selectedCraft
			|| stopped.clock.category !== selectedCraft.category || stopped.clock.recipeId !== selectedCraft.recipeId
			|| $craftingLogOpenStore || $craftingSubTabStore === "planner") return;
		reviewRecipeCraftingSessionStore.set(null);
		openLogger(request);
	});

	function openLogger(timerId?: string) {
		stoppedTimerId = timerId;
		if (!showLogger) {
			showLogger = true;
			yieldTouched = false;
			logYielded = logCrafted * loggerLower;
		}
		// Focus the first field once the form is in the DOM.
		requestAnimationFrame(() => (document.getElementById("log-crafted") as HTMLInputElement | null)?.select());
	}
	function closeLogger(restoreFocus = true) {
		showLogger = false;
		logCrafted = 1;
		logYielded = 1;
		yieldTouched = false;
		stoppedTimerId = undefined;
		extraOutputs = [];
		if (restoreFocus) (document.getElementById("crafting-log-toggle") as HTMLButtonElement | null)?.focus();
	}
	function handleLoggerKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") {
			e.preventDefault();
			closeLogger();
		}
	}
	function toggleLogger() {
		if (showLogger) closeLogger();
		else openLogger();
	}

	// What Log & consume will do to inventory (owner, 2026-12-13): the listed item
	// first, then its alternatives in recipe order, until the need is met. A slot
	// the whole stock cannot meet takes what is there and the rest is not deducted.
	const loggerPlan = $derived.by(() => {
		const recipe = $selectedRecipeStore;
		if (!recipe) return null;
		return planRecipeConsumption(recipe, logCrafted, $inventoryStore);
	});
	// Display name for an inventory key: the recipe's own spelling of the item.
	function nameForKey(recipe: Recipe, key: string): string {
		for (const ing of recipe.ingredients) {
			if (inventoryKey(ing.itemId) === key) return ingredientName(ing.itemId);
			for (const alt of validAlternatives(ing)) if (inventoryKey(alt.itemId) === key) return ingredientName(alt.itemId);
		}
		return key;
	}
	const loggerShortNote = $derived.by(() => {
		const short = loggerPlan?.short ?? [];
		if (short.length === 0) return null;
		const items = short
			.map((p) => m.crafting_logger_short_item({ held: p.held.toLocaleString(), need: p.need.toLocaleString(), name: ingredientName(p.itemId) }))
			.join(", ");
		return m.crafting_logger_short_note({ items });
	});

	function handleLogSession(conflict?: LogCraftOptions["conflict"]) {
		const recipe = $selectedRecipeStore;
		if (!recipe || extraOutputs === null || (loggerConflict && !conflict)) return;
		const crafted = logCrafted;
		// Workshop crafts make one item each: yielded = crafted, no proc field.
		const yielded = shownCategory === "furniture" ? crafted : logYielded;
		// One tested step: log row, stock, running-session counters. The handle is what an undo needs.
		// Estimated silver at the prices loaded now (price of one product x amount yielded); none without a price.
		const silver = craftSilver(profitOf(recipe.name, recipe.bdolytics_id), yielded);
		const handle = logCraft({
			recipe, category: shownCategory, mastery, crafted, yielded, canCraft, silver,
			additionalOutputs: extraOutputs.length ? extraOutputs : undefined,
		}, {
			conflict,
			stoppedTimerId: stoppedTimerId === $stoppedRecipeCraftingSessionStore?.clock.timerId ? stoppedTimerId : undefined,
		});
		lastCraftSource = { kind: "craft", category: shownCategory, recipeId: recipe.id, entryId: handle.logId };
		const taken = [...handle.taken].map(([key, qty]) => ({ name: nameForKey(recipe, key), take: qty }));
		closeLogger();
		const qty = crafted.toLocaleString();
		// Runs from the toast store, not from this component: still works after leaving the tab.
		const undoAction = {
			label: m.crafting_undo_action(),
			run: () => {
				const r = undoLoggedCraft(handle);
				if (r.status === "nothing") showToast(m.crafting_undo_nothing(), "info");
				else if (r.status === "product-used") showToast(m.crafting_undo_product_used({ name: recipe.name }), "info", 5000);
				else showToast(m.crafting_undo_done({ qty, name: recipe.name }), "success");
			},
		};
		if (taken.length > 0) {
			const items = taken
				.map((p) => m.crafting_logged_toast_item({ qty: p.take.toLocaleString(), name: p.name }))
				.join(", ");
			showToast(m.crafting_logged_toast_took({ qty, name: recipe.name, items }), "success", 8000, undoAction);
		} else {
			showToast(m.crafting_logged_toast({ qty, name: recipe.name }), "success", 8000, undoAction);
		}
	}

	function handleAddToPlanner() {
		const recipe = $selectedRecipeStore;
		if (!recipe) return;
		createPlan(recipe.id, recipe.name, shownCategory, 1);
		craftingSubTabStore.set("planner");
	}

	function updateHeld(itemId: string, value: string) {
		const qty = parseInt(value, 10);
		if (!isNaN(qty) && qty >= 0) setInventoryQuantity(itemId, qty);
	}

	// ── Processing card: the item's ways, the default and the one shown ──
	const procItem = $derived.by((): ProcessingItem | null => {
		const r = $selectedRecipeStore;
		return isProcessing && r ? (processingByKey.get(inventoryKey(r.name)) ?? null) : null;
	});
	// The card shows the item's default (the recipe plans use) unless a way was picked.
	const cardIsDefault = $derived(!!procItem && $selectedRecipeStore?.id === procItem.defaultRecipe.id);
	// Every way to make it melts gear and nothing is pinned: plans treat the item as a plain material.
	const gearOnlyItem = $derived(
		!!procItem && !procItem.existing && procItem.ways.every((w) => w.meltsGear === true) && !procItem.ways.some((w) => w.primary === true),
	);
	const WAYS_CAP = 5;
	const GEAR_CAP = 3;
	let showAllPlain = $state(false);
	let showAllGear = $state(false);
	// A different item starts with its lists capped again.
	let waysItemKey: string | null = null;
	$effect(() => {
		const key = procItem?.key ?? null;
		if (key !== waysItemKey) {
			waysItemKey = key;
			showAllPlain = false;
			showAllGear = false;
		}
	});
	// The other ways: what you can make now first, then the file's order; gear ways in their own section.
	const waysView = $derived.by(() => {
		const sel = $selectedRecipeStore;
		if (!procItem || !sel) return null;
		const pool = shownWays(procItem, procFilter.showGear);
		// The default way, when it is the one shown, is not "another" way. Anything else lists every way.
		const hide = shownIsWay && cardIsDefault ? sel.id : null;
		const ordered = orderWays(
			pool.filter((w) => w.id !== hide),
			(r) => canCraftWith(r, $inventoryStore),
		);
		const plain = ordered.filter((w) => w.meltsGear !== true);
		const gear = ordered.filter((w) => w.meltsGear === true);
		const froms = [...new Set([...plain, ...gear].map((w) => w.ingredients[0]?.itemId ?? ""))].filter(Boolean);
		return {
			plain,
			gear,
			total: ordered.length,
			fromNames: froms.slice(0, 4),
			fromMore: ordered.length - Math.min(4, froms.length),
			// Ways that melt gear and are hidden by the switch.
			hiddenGear: procFilter.showGear ? 0 : gearWayCount(procItem),
		};
	});
	function pickWay(way: Recipe) {
		selectedRecipeStore.set(way);
	}
	function backToDefault() {
		if (procItem) selectedRecipeStore.set(procItem.defaultRecipe);
	}
	function openExistingRecipe() {
		const existing = procItem?.existing;
		if (existing) navigateToRecipeStore.set({ recipe: existing.recipe, category: existing.category as RecipeCategory });
	}
	function wayCan(way: Recipe): number {
		return canCraftWith(way, $inventoryStore);
	}
	function byproductsText(way: Recipe): string {
		return (way.byproducts ?? []).map((b) => `${b.itemId} ×${byproductQty(b)}`).join(", ");
	}
	/** "4" or "1–4": an en dash, as in `yieldRange`. */
	function byproductQty(b: { amount: number; amountMax?: number }): string {
		return [b.amount, ...(b.amountMax !== undefined ? [b.amountMax] : [])].map((n) => formatQuantity(n, getCurrentLocale())).join("–");
	}

	// ── Craft queue (Phase 4) ──
	function findRecipeById(recipeId: string): Recipe | null {
		const searchId = recipeId.toLowerCase();
		const indexed = $recipeIndexStore.get(searchId)?.recipe;
		if (indexed?.id.toLowerCase() === searchId) return indexed;
		// A recipe name can shadow another recipe’s ID in the Planner index.
		if (!indexed) return null;
		for (const catalog of $catalogsStore.values()) {
			for (const recipe of catalog.recipes) {
				if (recipe.id.toLowerCase() === searchId) return recipe;
			}
		}
		return null;
	}

	function formatDuration(totalSeconds: number): string {
		const mins = Math.ceil(totalSeconds / 60);
		if (mins >= 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
		return `${mins}m`;
	}

	const queueCrafts = $derived($craftQueueStore.reduce((sum, b) => sum + b.quantity, 0));
	const queueSeconds = $derived(queueCrafts * $craftQueueSecPerCraftStore);
	const queueDuration = $derived(formatDuration(queueSeconds));
	// Only reformat when the displayed finish minute changes.
	const finishMinute = $derived(Math.floor(($tickStore + queueSeconds * 1000) / 60_000));
	const queueFinish = $derived.by(() => {
		const finish = new Date(finishMinute * 60_000);
		if (!Number.isFinite(finish.getTime())) return "—";
		return finish.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });
	});

	function handleQueueSelected() {
		const recipe = $selectedRecipeStore;
		if (!recipe) return;
		addToQueue(recipe.id, recipe.name, shownCategory, 100);
	}

	function handleRunQueue() {
		const first = $craftQueueStore[0];
		if (!first) return;
		if (!$craftingSessionStore) startCraftingSession(first.category);
	}

	// Layout preference (7.3): detail-first pulls the detail card above the
	// search wrapper (order 3); list-first keeps the spec's order 5.
	const detailOrder = $derived($settingsStore.crafting_lead === "detail" ? 2 : 5);
	let pageHeadHeight = $state(0);
	let searchHeight = $state(0);
</script>

{#snippet sortChip()}
	<!-- Sort is not a filter: never highlighted, and Clear filters leaves it alone (Processing's sort chip, same rule). -->
	<label class="fchip">
		<span><span class="dim">{m.processing_sort_label()}:</span> {$craftingSortStore === "profit" ? m.market_profit() : m.crafting_sort_name()}</span>
		<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
		<select
			class="fchip-select"
			aria-label={m.processing_sort_label()}
			value={$craftingSortStore}
			onchange={(e) => craftingSortStore.set(e.currentTarget.value === "profit" ? "profit" : "name")}
		>
			<option value="name">{m.crafting_sort_name()}</option>
			<option value="profit">{m.market_profit()}</option>
		</select>
	</label>
{/snippet}

{#snippet priceControls()}
	<!-- Market prices load only from this button, for the category on screen. Both labels sit in one
	     grid cell so the button keeps its width while it reads "Refreshing…". -->
	<button
		type="button"
		class="tag-pill price-refresh"
		onclick={refreshPrices}
		disabled={refreshingCategory !== null || !marketRegion}
		aria-busy={refreshingCategory !== null}
	>
		<span class:price-hidden={refreshingCategory !== null}>{m.market_prices_refresh()}</span>
		<span class:price-hidden={refreshingCategory === null} aria-hidden={refreshingCategory === null}>
			{refreshingMarket && refreshingMarket !== marketRegion ? m.market_prices_refreshing_market({ region: refreshingMarket }) : m.market_prices_refreshing()}
		</span>
	</button>
	<span class="price-stamp" role="status">
		{#if marketRegion}<strong>{m.market_prices_market({ region: marketRegion })}</strong>{" · "}{/if}{pricesStampText}
	</span>
{/snippet}

<div class="screen" class:planner-screen={$craftingSubTabStore === "planner"} data-density={$settingsStore.crafting_density} style:--page-head-height="{pageHeadHeight}px" style:--search-height="{searchHeight}px">
	<!-- Slot 0 (status strip) now lives app-level above the nav rail -->

	<!-- Slot 1 · page head -->
	<header class="slot page-head gold-header" style="order:1" bind:offsetHeight={pageHeadHeight}>
		<div class="head-text">
			<h2 class="page-title screen-title">{m.nav_crafting()}</h2>
			{#if isProcessing}
				<p class="page-stat">{procHead()}</p>
			{:else if isFurniture}
				{@const wc = distinctWorkshopCount(baseList, workshops, furnitureFilter, owned)}
				<p class="page-stat">{baseList.length === 1 ? m.furniture_head_recipes_one() : m.furniture_head_recipes({ count: baseList.length })} · {wc === 1 ? m.furniture_workshop_count_one() : m.furniture_workshop_count({ count: wc })}</p>
			{:else}
				<p class="page-stat">{$filteredRecipesStore.length === 1
					? m.crafting_head_stat_one({ mastery: mastery.toLocaleString() })
					: m.crafting_head_stat({ count: $filteredRecipesStore.length, mastery: mastery.toLocaleString() })}</p>
			{/if}
			<div class="head-pills">
				<button
					type="button"
					class="tag-pill log-toggle {$craftingLogOpenStore ? 'tag-active' : ''}"
					onclick={toggleCraftLog}
					aria-pressed={$craftingLogOpenStore}
				>{m.crafting_log_open()}{$craftingLogStore.length > 0 ? ` (${$craftingLogStore.length})` : ""}</button>
				{#if isFurniture}
					<!-- My workshops (W4): the Craft log pattern, with the count of houses set in brackets. -->
					<button
						type="button"
						id="my-workshops-toggle"
						class="tag-pill log-toggle {workshopsPanelOpen && !$craftingLogOpenStore ? 'tag-active' : ''}"
						onclick={toggleMyWorkshops}
						aria-pressed={workshopsPanelOpen && !$craftingLogOpenStore}
					>{m.my_workshops_open()}{ownedCount > 0 ? ` (${ownedCount})` : ""}</button>
				{/if}
			</div>
		</div>
		<div class="head-tabs">
			<SubTabs
				variant="icons"
				tabs={[
					{ id: "cooking", label: m.log_filter_cooking(), icon: "/icons/cooking.png" },
					{ id: "alchemy", label: m.log_filter_alchemy(), icon: "/icons/alchemy.png" },
					/* the asset is singular: draught.png, not draughts.png */
					{ id: "draughts", label: m.log_filter_draughts(), icon: "/icons/draught.png" },
					...(furnitureCatalog ? [{ id: "furniture", label: m.log_filter_furniture(), icon: "/icons/furniture.png" }] : []),
					...(processingCatalog ? [{ id: "processing", label: m.log_filter_processing(), icon: "/icons/processing.png" }] : []),
					{ id: "planner", label: m.crafting_subtab_planner(), icon: "/icons/planner.png" },
				]}
				active={$craftingLogOpenStore ? "" : $craftingSubTabStore}
				onSelect={handleSubTabSelect}
			/>
		</div>
	</header>

	<ErrorGuard resetKey={`${$craftingLogOpenStore}|${$craftingSubTabStore}`}>
	{#if $craftingLogOpenStore}
		<div class="slot log-slot" style="order:5">
			<CraftingLogView />
		</div>
	{:else if $craftingSubTabStore === "planner"}
		<div class="slot planner-slot" style="order:5">
			<CraftingPlanner />
		</div>
	{:else if workshopsPanelOpen}
		<div class="slot" style="order:5">
			<MyWorkshopsPanel {workshops} recipes={furnitureCatalog?.recipes ?? []} onDone={closeMyWorkshops} />
		</div>
	{:else}
		<!-- Slot 3 · search wrapper (holds the summoned list) -->
		<div class="slot search-wrap" style="order:3" bind:this={searchWrapEl} bind:offsetHeight={searchHeight} onfocusin={handleWrapFocusIn} onfocusout={handleWrapFocusOut}>
			<div class="search-field furn">
				<svg class="flex-none" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="var(--gold-ink)" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
					<circle cx="6" cy="6" r="4.6" /><path d="M9.5 9.5 13 13" />
				</svg>
				<input
					id="crafting-search"
					type="text"
					bind:value={$searchTextStore}
					onfocus={() => (listOpen = true)}
					onclick={() => (listOpen = true)}
					oninput={handleSearchInput}
					onblur={() => { if (!keepListOpen) setTimeout(() => (listOpen = false), 150); }}
					onkeydown={handleSearchKeyDown}
					data-app-search
					placeholder={isProcessing ? m.processing_search_placeholder() : m.crafting_search_placeholder()}
					role="combobox"
					aria-expanded={listOpen && matches.length > 0}
					aria-autocomplete="list"
					aria-controls="crafting-search-listbox"
					aria-activedescendant={listOpen && matches.length > 0 ? `crafting-match-${highlightIndex}` : undefined}
					class="search-input"
				/>
				{#if $searchTextStore}
					<button type="button" class="search-clear" onclick={clearSearch} aria-label={m.crafting_search_clear()} title={m.crafting_search_clear()}>
						<svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
							<path d="M1 1l6 6M7 1 1 7" />
						</svg>
					</button>
				{/if}
				<div class="search-filters">
					<button
						type="button"
						class="tag-pill {$showOnlyFavoritesStore ? 'tag-active' : ''}"
						onclick={() => showOnlyFavoritesStore.update((v) => !v)}
						aria-pressed={$showOnlyFavoritesStore}
					>{m.crafting_favorites_only()}</button>
					<button
						type="button"
						class="tag-pill {$craftingCraftableOnlyStore ? 'tag-active' : ''}"
						onclick={() => craftingCraftableOnlyStore.update((v) => !v)}
						aria-pressed={$craftingCraftableOnlyStore}
					>{isProcessing ? m.processing_can_process_now() : m.crafting_craftable_now()}</button>
					{#if isProcessing || isAlchemy}
						<button
							type="button"
							class="tag-pill {crystalsOn ? 'tag-active' : ''}"
							onclick={toggleCrystals}
							aria-pressed={crystalsOn}
							title={m.crafting_filter_crystals_title()}
						>{m.crafting_filter_crystals()}</button>
					{/if}
				</div>
				{#if isProcessing}
					<!-- Filter row (artboard 1): Method and Sort are native selects drawn as chips, the gear switch a toggle pill. -->
					<div class="filter-row" role="group" aria-label={m.furniture_filters_label()}>
						<label class="fchip {procFilter.method !== 'all' ? 'on' : ''}">
							<span>{procFilter.method === "all" ? m.processing_filter_method() : processingMethodLabel(procFilter.method)}</span>
							<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
							<select
								class="fchip-select"
								aria-label={m.processing_filter_method()}
								value={procFilter.method}
								onchange={(e) => setProcFilter({ method: e.currentTarget.value as ProcessingFilter["method"] })}
							>
								<option value="all">{procOptionLabel(m.processing_filter_method_all(), procResult?.allMethods ?? 0)}</option>
								{#each PROCESSING_METHODS as method (method)}
									{@const n = procResult?.methodCounts.get(method) ?? 0}
									<option value={method} disabled={n === 0 && procFilter.method !== method}>{procOptionLabel(processingMethodLabel(method), n)}</option>
								{/each}
							</select>
						</label>
						<!-- Sort is not a filter: never highlighted, and Clear filters leaves it alone. -->
						<label class="fchip">
							<span><span class="dim">{m.processing_sort_label()}:</span> {procFilter.sort === "used" ? m.processing_sort_used() : procFilter.sort === "profit" ? m.market_profit() : m.processing_sort_az()}</span>
							<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
							<select
								class="fchip-select"
								aria-label={m.processing_sort_label()}
								value={procFilter.sort}
								onchange={(e) => setProcFilter({ sort: e.currentTarget.value as ProcessingFilter["sort"] })}
							>
								<option value="used">{m.processing_sort_used()}</option>
								<option value="az">{m.processing_sort_az()}</option>
								<option value="profit">{m.market_profit()}</option>
							</select>
						</label>
						<button
							type="button"
							class="tag-pill {procFilter.showGear ? 'tag-active' : ''}"
							onclick={() => setProcFilter({ showGear: !procFilter.showGear })}
							aria-pressed={procFilter.showGear}
							title={m.processing_show_gear_title()}
						>{m.processing_show_gear()}</button>
						{@render priceControls()}
					</div>
				{:else if furnitureCounts}
					<!-- Filter row: a wrapping second line. Each chip is a native select drawn as a chip (the
					     dimension at rest, the value when set), so the keyboard and screen readers get a real select.
					     "In my workshops" (W4) is the last chip; nothing here fixes the number of chips. -->
					<div class="filter-row" role="group" aria-label={m.furniture_filters_label()}>
						<label class="fchip {furnitureFilter.region !== 'all' ? 'on' : ''}">
							<span>{furnitureFilter.region === "all" ? m.furniture_filter_region() : furnitureFilter.region}</span>
							<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
							<select
								class="fchip-select"
								aria-label={m.furniture_filter_region()}
								value={furnitureFilter.region}
								onchange={(e) => setFurnitureFilter({ region: e.currentTarget.value })}
							>
								<option value="all">{optionLabel(m.furniture_filter_region_all(), furnitureCounts.regionAll)}</option>
								{#each furnitureCounts.regions as [region, n] (region)}
									<option value={region} disabled={n === 0 && furnitureFilter.region !== region}>{optionLabel(region, n)}</option>
								{/each}
							</select>
						</label>
						<label class="fchip {furnitureFilter.type !== 'all' ? 'on' : ''}">
							<span>{furnitureFilter.type === "all" ? m.furniture_filter_type() : typeOptionLabel(furnitureFilter.type)}</span>
							<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
							<select
								class="fchip-select"
								aria-label={m.furniture_filter_type()}
								value={furnitureFilter.type}
								onchange={(e) => setFurnitureFilter({ type: e.currentTarget.value as FurnitureFilter["type"] })}
							>
								<option value="all">{optionLabel(m.furniture_filter_type_all(), furnitureCounts.typeAll)}</option>
								{#each TYPE_ORDER as type (type)}
									{@const n = furnitureCounts.types[type]}
									<option value={type} disabled={n === 0 && furnitureFilter.type !== type}>{optionLabel(typeOptionLabel(type), n)}</option>
								{/each}
							</select>
						</label>
						{#if hasKinds}
							<label class="fchip {furnitureFilter.kind !== 'all' ? 'on' : ''}">
								<span>{furnitureFilter.kind === "all" ? m.furniture_filter_kind() : kindLabel(furnitureFilter.kind)}</span>
								<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
								<select
									class="fchip-select"
									aria-label={m.furniture_filter_kind()}
									value={furnitureFilter.kind}
									onchange={(e) => setFurnitureFilter({ kind: e.currentTarget.value as FurnitureFilter["kind"] })}
								>
									<option value="all">{optionLabel(m.furniture_filter_kind_all(), furnitureCounts.kindAll)}</option>
									{#each kindChoices as kind (kind)}
										{@const n = furnitureCounts.kinds.get(kind) ?? 0}
										<option value={kind} disabled={n === 0 && furnitureFilter.kind !== kind}>{optionLabel(kindLabel(kind), n)}</option>
									{/each}
								</select>
							</label>
						{/if}
						<label class="fchip {furnitureFilter.maxLevel !== 'all' ? 'on' : ''}">
							<span>{furnitureFilter.maxLevel === "all" ? m.furniture_filter_level() : m.furniture_filter_level_up_to({ level: furnitureFilter.maxLevel })}</span>
							<svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3 3 3-3" /></svg>
							<select
								class="fchip-select"
								aria-label={m.furniture_filter_level()}
								value={String(furnitureFilter.maxLevel)}
								onchange={(e) => setFurnitureFilter({ maxLevel: e.currentTarget.value === "all" ? "all" : Number(e.currentTarget.value) })}
							>
								<option value="all">{optionLabel(m.furniture_filter_level_all(), furnitureCounts.levelAll)}</option>
								{#each FURNITURE_LEVEL_OPTIONS as level (level)}
									{@const n = furnitureCounts.levels.get(level) ?? 0}
									<option value={String(level)} disabled={n === 0 && furnitureFilter.maxLevel !== level}>{optionLabel(m.furniture_filter_level_up_to({ level }), n)}</option>
								{/each}
							</select>
						</label>
						<button
							type="button"
							class="tag-pill {furnitureFilter.manorOnly ? 'tag-active' : ''}"
							onclick={() => setFurnitureFilter({ manorOnly: !furnitureFilter.manorOnly })}
							aria-pressed={furnitureFilter.manorOnly}
						>{m.furniture_filter_manor()}</button>
						<button
							type="button"
							class="tag-pill {furnitureFilter.mine ? 'tag-active' : ''}"
							onclick={() => setFurnitureFilter({ mine: !furnitureFilter.mine })}
							aria-pressed={furnitureFilter.mine}
							title={m.furniture_filter_mine_title()}
						>{m.furniture_filter_mine()}</button>
						{@render sortChip()}
						{@render priceControls()}
					</div>
				{:else}
					<div class="filter-row" role="group" aria-label={m.furniture_filters_label()}>
						{@render sortChip()}
						{@render priceControls()}
					</div>
				{/if}
			</div>

			{#if listOpen && (matches.length > 0 || furnitureEmpty || toggleEmpty || isProcessing)}
				<!-- A press inside the list (its scrollbar included) must not take focus off the search box: where blur closes the list, that would close it under the pointer. -->
				<div class="summoned {isProcessing ? 'proc' : ''}" bind:this={listEl} id="crafting-search-listbox" role="listbox" tabindex="-1" onmousedown={(e) => e.preventDefault()}>
					{#if isProcessing && matches.length > 0}
					<div class="list-header">
						<span class="flex-1 eyebrow">{m.processing_col_item()}</span>
						<span class="row-nums">
							<span class="col-craftable eyebrow">{m.processing_col_can_process()}</span>
							<span class="col-used eyebrow">{m.crafting_col_used_in()}</span>
							<span class="col-profit eyebrow">{m.market_profit()}</span>
						</span>
					</div>
					{#if procHidden}
						<!-- The search names an item that the gear switch hides: say so, and offer the switch. -->
						<div class="list-notice" role="status">
							<span>{m.processing_notice_gear({ name: procHidden.name })}</span>
							<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setProcFilter({ showGear: true }); }} onclick={() => setProcFilter({ showGear: true })}>{m.processing_show_gear()}</button>
						</div>
					{/if}
					{:else if !isFurniture && matches.length > 0}
					<div class="list-header">
						<span class="flex-1 eyebrow">{m.crafting_col_recipe()}</span>
						<span class="row-nums">
							<span class="col-craftable eyebrow">{m.crafting_col_craftable()}</span>
							<span class="col-used eyebrow">{m.crafting_col_used_in()}</span>
							<span class="col-profit eyebrow">{m.market_profit()}</span>
						</span>
					</div>
					{/if}
					{#if matches.length === 0}
						<!-- Nothing here: say why and offer the way out. Filters never change by themselves. -->
						<div class="list-empty" role="status">
							{#if isProcessing && procEmpty}
								{#if procEmpty.kind === "favorites" || procEmpty.kind === "craftable"}
									<p>{procEmpty.kind === "favorites" ? m.crafting_empty_favorites() : m.processing_empty_can()}</p>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); turnOffToggle(procEmpty.kind as "favorites" | "craftable"); }} onclick={() => turnOffToggle(procEmpty.kind as "favorites" | "craftable")}>{procEmpty.kind === "favorites" ? m.crafting_empty_favorites_off() : m.processing_empty_can_off()}</button>
								{:else if procEmpty.kind === "method"}
									<p>{m.processing_empty_method({ method: procEmpty.method, query: procEmpty.query })}</p>
									<p>{otherMethodsMatchText(procEmpty.count)}</p>
									<span class="acts">
										<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setProcFilter({ method: "all" }); }} onclick={() => setProcFilter({ method: "all" })}>{m.processing_show_all_methods()}</button>
										<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearProcFilters(); }} onclick={clearProcFilters}>{m.furniture_filter_clear()}</button>
									</span>
								{:else if procEmpty.kind === "gear"}
									<p>{m.processing_empty_gear({ query: procEmpty.query })}</p>
									<p>{procEmpty.count === 1 ? m.processing_empty_gear_has_one() : m.processing_empty_gear_has({ count: procEmpty.count.toLocaleString() })}</p>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setProcFilter({ showGear: true }); }} onclick={() => setProcFilter({ showGear: true })}>{m.processing_show_gear()}</button>
								{:else}
									<p>{procEmpty.query ? m.processing_empty_gear({ query: procEmpty.query }) : m.processing_empty()}</p>
									{#if procActive}
										<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearProcFilters(); }} onclick={clearProcFilters}>{m.furniture_filter_clear()}</button>
									{/if}
								{/if}
							{:else if furnitureEmpty?.kind === "mine-none"}
								<p>{m.my_workshops_empty()}</p>
								<p>{m.my_workshops_empty_hint()}</p>
								<span class="acts">
									<button type="button" class="text-action" onmousedown={(e) => e.preventDefault()} onclick={openMyWorkshops}>{m.my_workshops_set_up()}</button>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setFurnitureFilter({ mine: false }); }} onclick={() => setFurnitureFilter({ mine: false })}>{m.my_workshops_show_all()}</button>
								</span>
							{:else if furnitureEmpty?.kind === "mine-region"}
								<p>{m.my_workshops_empty_region({ region: furnitureEmpty.region })}</p>
								<p>{m.my_workshops_empty_yours_in({ list: furnitureEmpty.list })}</p>
								<span class="acts">
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setFurnitureFilter({ mine: false }); }} onclick={() => setFurnitureFilter({ mine: false })}>{m.my_workshops_show_all()}</button>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearFurnitureFilters(); }} onclick={clearFurnitureFilters}>{m.furniture_filter_clear()}</button>
								</span>
							{:else if furnitureEmpty?.kind === "no-type"}
								<p>{noTypeMessage(furnitureEmpty.type, furnitureEmpty.region)}</p>
								<p>{m.furniture_empty_region_has({ list: furnitureEmpty.list })}</p>
								<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setFurnitureFilter({ type: "all" }); }} onclick={() => setFurnitureFilter({ type: "all" })}>{m.furniture_show_all_types()}</button>
							{:else if toggleEmpty}
									<p>{toggleEmpty === "favorites" ? m.crafting_empty_favorites() : m.crafting_empty_craftable()}</p>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); turnOffToggle(toggleEmpty); }} onclick={() => turnOffToggle(toggleEmpty)}>{toggleEmpty === "favorites" ? m.crafting_empty_favorites_off() : m.crafting_empty_craftable_off()}</button>
								{:else if furnitureEmpty?.kind === "mine-search"}
									<p>{m.my_workshops_empty_search({ query: furnitureEmpty.query })}</p>
									<p>{furnitureEmpty.other === 1 ? m.my_workshops_empty_search_other_one() : m.my_workshops_empty_search_other({ count: furnitureEmpty.other })}</p>
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); setFurnitureFilter({ mine: false }); }} onclick={() => setFurnitureFilter({ mine: false })}>{m.my_workshops_show_all()}</button>
								{:else}
								<p>{$searchTextStore.trim() ? m.furniture_empty_search({ query: $searchTextStore.trim() }) : m.furniture_empty()}</p>
								{#if furnitureActive}
									<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearFurnitureFilters(); }} onclick={clearFurnitureFilters}>{m.furniture_filter_clear()}</button>
								{/if}
							{/if}
						</div>
					{:else}
					<div class="list-rows {isFurniture ? 'tile-grid' : ''}" bind:this={listRowsEl} onscroll={(e) => (liveScroll = e.currentTarget.scrollTop)}>
						{#if isProcessing}
						{#each procRows as row, i (row.item.key)}
							{@const selected = procItem?.key === row.item.key}
							<button
								id="crafting-match-{i}"
								type="button"
								role="option"
								aria-selected={selected}
								data-idx={i}
								onmousedown={() => pickFromList(row.recipe)}
								onmousemove={() => (highlightIndex = i)}
								class="list-row {selected ? 'row-selected' : ''} {i === highlightIndex ? 'row-highlight' : ''}"
							>
								<div class="row-thumb"><ItemIcon name={row.item.name} /></div>
								<div class="flex-1 min-w-0 text-left">
									<div title={row.item.name} class="row-name {selected ? 'font-semibold' : ''}">{isFavorite(row.item.defaultRecipe.id) ? "★ " : ""}{row.item.name}{#if row.melts}<span class="d-badge" title={m.processing_show_gear_title()}>{m.processing_melts_gear()}</span>{/if}</div>
									<div class="row-effect" title={procRowLine(row)}>{procRowLine(row)}{#if row.via} · <i class="via">{m.processing_via_other_way()}</i>{:else if row.otherWays > 0} · <span class="more">{moreWaysText(row.otherWays)}</span>{/if}</div>
									{#if procMatchedVia(row)}
										<div class="row-uses">{procMatchedVia(row)}</div>
									{/if}
								</div>
								<span class="row-nums">
									<span class="col-craftable row-num {row.canProcess === 0 ? 'num-zero' : ''} {selected ? 'num-selected' : ''}">{row.canProcess.toLocaleString()}</span>
									<span class="col-used row-num-faint">{row.usedIn.toLocaleString()}</span>
									<span class="col-profit row-num-faint" class:loss={row.profit !== null && row.profit < 0} title={row.profit === null ? m.market_profit_none_title() : profitFull(row.profit)}>{profitCompact(row.profit)}</span>
								</span>
							</button>
						{/each}
						{:else}
						{#each matches as recipe, i (recipe.id)}
							{@const rowCraftable = craftableById.get(recipe.id) ?? 0}
							{@const selected = $selectedRecipeStore?.id === recipe.id}
							{#if isFurniture}
							<button
								id="crafting-match-{i}"
								type="button"
								role="option"
								aria-selected={selected}
								data-idx={i}
								title={tileTitle(recipe)}
								onmousedown={() => pickFromList(recipe)}
								onmousemove={() => (highlightIndex = i)}
								class="tile {selected ? 'row-selected' : ''} {i === highlightIndex ? 'row-highlight' : ''}"
							>
								<span class="tile-thumb">
									{#if recipe.image}
										<img src="/{recipe.image}" alt="" class="w-full h-full object-contain" loading="lazy"
											onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
									{/if}
								</span>
								<span title={recipe.name} class="tile-name {selected ? 'font-semibold' : ''}">{#each recipe.name.split(" ") as word, wi}{#if wi > 0}{" "}{/if}<span class="tile-word">{word}</span>{/each}</span>
								<span class="tile-badge row-num {rowCraftable === 0 ? 'num-zero' : ''} {selected ? 'num-selected' : ''}">{rowCraftable}</span>
								{#if isFavorite(recipe.id)}<span class="tile-star" aria-label={m.crafting_remove_favorite()}>★</span>{/if}
							</button>
							{:else}
							{@const rowProfit = profitOf(recipe.name, recipe.bdolytics_id)}
							<button
								id="crafting-match-{i}"
								type="button"
								role="option"
								aria-selected={selected}
								data-idx={i}
								onmousedown={() => pickFromList(recipe)}
								onmousemove={() => (highlightIndex = i)}
								class="list-row {selected ? 'row-selected' : ''} {i === highlightIndex ? 'row-highlight' : ''}"
							>
								<div class="row-thumb">
									{#if recipe.image}
										<img src="/{recipe.image}" alt="" class="w-full h-full object-contain" loading="lazy"
											onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
									{/if}
								</div>
								<div class="flex-1 min-w-0 text-left">
									<div title={recipe.name} class="row-name {selected ? 'font-semibold' : ''}">{isFavorite(recipe.id) ? "★ " : ""}{recipe.name}</div>
									{#if recipe.effect}
										<div class="row-effect">{recipe.effect}</div>
									{/if}
									{#if matchedViaIngredient(recipe)}
										<div class="row-uses">{matchedViaIngredient(recipe)}</div>
									{/if}
								</div>
								<span class="row-nums">
									<span class="col-craftable row-num {rowCraftable === 0 ? 'num-zero' : ''} {selected ? 'num-selected' : ''}">{rowCraftable}</span>
									<span class="col-used row-num-faint">{usedInCountFor(recipe)}</span>
									<span class="col-profit row-num-faint" class:loss={rowProfit !== null && rowProfit < 0} title={rowProfit === null ? m.market_profit_none_title() : profitFull(rowProfit)}>{profitCompact(rowProfit)}</span>
								</span>
							</button>
							{/if}
						{/each}
						{/if}
					</div>
					{/if}
					{#if matches.length > 0}
					<div class="list-footer">
						<span>{isProcessing
							? (matches.length === 1 ? m.processing_results_count_one() : m.processing_results_count({ count: matches.length.toLocaleString() }))
							: (matches.length === 1 ? m.crafting_results_count_one() : m.crafting_results_count({ count: matches.length }))}</span>
						{#if isFurniture && furnitureActive}
							<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearFurnitureFilters(); }} onclick={clearFurnitureFilters}>{m.furniture_filter_clear()}</button>
						{:else if isProcessing && procActive}
							<button type="button" class="text-action" onmousedown={(e) => { e.preventDefault(); clearProcFilters(); }} onclick={clearProcFilters}>{m.furniture_filter_clear()}</button>
						{/if}
					</div>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Slot 5 · selected recipe detail card (never stretches) -->
		{#if $selectedRecipeStore}
			{@const recipe = $selectedRecipeStore}
			{@const favId = isProcessing && procItem ? procItem.defaultRecipe.id : recipe.id}
			<div class="slot detail-card" style="order:{detailOrder}">
				{#if isProcessing && procItem && !cardIsDefault}
					<!-- A way was picked: plans still use the default (artboard 3). -->
					<div class="way-banner" role="status">
						<span>{m.processing_other_shown()}</span>
						<button type="button" class="text-action" onclick={backToDefault}>{m.processing_back_default()}</button>
					</div>
				{/if}
				<!-- Hero row: wraps instead of squeezing the title; when narrow the
				     action group takes its own row (container rules below). -->
				<div class="hero">
					<!-- The picture opens the recipe's own item; "Open recipe" is hidden there, the recipe is already shown. -->
					<button
						type="button"
						class="hero-thumb gold-frame item-trigger {$itemPanelStore?.originKey === inventoryKey(recipe.name) ? 'is-open' : ''}"
						onclick={(e) => openItemPanel(recipe.name, e.currentTarget, { hideRecipeId: recipe.id })}
						aria-label={m.item_panel_open({ name: recipe.name })}
						title={m.item_panel_open({ name: recipe.name })}
						aria-expanded={$itemPanelStore?.originKey === inventoryKey(recipe.name) ? "true" : undefined}
					>
						{#if isProcessing}
							<ItemIcon name={recipe.name} />
						{:else if recipe.image}
							<img src="/{recipe.image}" alt="" class="w-full h-full object-contain"
								onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
						{/if}
					</button>
					<div class="hero-text">
						<div class="hero-title-row">
							<h3 class="hero-title" id="crafting-recipe-title" tabindex="-1">{recipe.name}</h3>
							<button
								type="button"
								onclick={() => favId && toggleSettingsFavorite(favId)}
								class="fav-btn {isFavorite(favId) ? 'fav-on' : ''}"
								title={isFavorite(favId) ? m.crafting_remove_favorite() : m.crafting_add_favorite()}
								aria-label={isFavorite(favId) ? m.crafting_remove_favorite() : m.crafting_add_favorite()}
								aria-pressed={isFavorite(favId)}
							>{isFavorite(favId) ? "★" : "☆"}</button>
						</div>
						<p class="hero-sub">
							{isProcessing
								? shownIsWay
									? [
											processingMethodLabel(recipe.method),
											recipe.meltsGear ? m.processing_melts_gear() : "",
											m.processing_hero_yield({ range: yieldRange(recipe) }),
											ingredientCount(recipe.ingredients.length),
										].filter(Boolean).join(" · ")
									: [m.processing_recipe_of({ category: categoryLabel(shownCategory) }), ingredientCount(recipe.ingredients.length)].join(" · ")
								: isFurniture
									? [craftedHero(recipe), ingredientCount(recipe.ingredients.length)].filter(Boolean).join(" · ")
									: [recipe.effect, recipe.duration, ingredientCount(recipe.ingredients.length)].filter(Boolean).join(" · ")}
						</p>
						{#if isFurniture && recipe.resultVariants && recipe.resultVariants.length > 1}
							<p class="hero-sub variants-note" title={m.furniture_result_unknown()}>
								{#each recipe.resultVariants as v (v.gameId)}
									{#if v.image}
										<img src="/{v.image}" alt="" class="variant-thumb" onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
									{/if}
								{/each}
								<span>{m.furniture_result_unknown()}</span>
							</p>
						{/if}
						<!-- Profit: the saved market price of one product, in full (the list shows it compact). -->
						{#if cardProfit !== null}
							<p class="hero-sub hero-profit" class:loss={cardProfit < 0}>{m.market_profit_value({ amount: profitFull(cardProfit) })}{pricesFromText !== null ? ` · ${pricesFromText}` : ""}</p>
						{:else}
							<p class="hero-sub hero-profit" title={m.market_profit_none_title()}>{m.market_profit_none()}</p>
						{/if}
					</div>
					<div class="hero-actions">
						<Button
							variant={showLogger ? "secondary" : "primary"}
							onclick={toggleLogger}
							aria-expanded={showLogger}
							aria-controls="crafting-logger"
							id="crafting-log-toggle"
						>{showLogger ? m.crafting_log_a_craft_close() : m.crafting_log_a_craft()}</Button>
						<Button variant="secondary" onclick={handleAddToPlanner}>{m.crafting_add_to_planner()}</Button>
						{#if selectedCraft}
							<!-- Short labels keep the row on one line. With a result to share as well, the full name tells them apart. -->
							<Button
								variant="secondary"
								onclick={() => openPicture({ kind: "recipe", ...selectedCraft })}
								title={m.craft_share_recipe()}
								aria-label={m.craft_share_recipe()}
							>{readyCraftSource || timedCraftSource ? m.craft_share_recipe() : m.recap_share()}</Button>
							{#if canTimeRecipe}
								<Button
									variant="secondary"
									onclick={timeRecipe}
									title={selectedCraft.category === "furniture"
										? `${m.craft_timer_start_recipe()}. ${m.craft_timer_furniture_manual()}` : m.craft_timer_start_recipe()}
									aria-label={m.craft_timer_start_recipe()}
								>{m.craft_timer_start_short()}</Button>
							{/if}
						{:else}
							<Button variant="secondary" disabled title={m.craft_share_recipe_unavailable()}>{m.craft_share_recipe()}</Button>
						{/if}
						{#if readyCraftSource}
							<Button variant="secondary" onclick={() => openPicture(readyCraftSource)}>{m.craft_share_result()}</Button>
						{/if}
						{#if timedCraftSource}
							<Button
								variant="secondary"
								onclick={() => openPicture(timedCraftSource)}
								title={m.craft_share_timed_recipe({ name: recipe.name })}
								aria-label={m.craft_share_timed_recipe({ name: recipe.name })}
							>{m.craft_share_timed_result()}</Button>
						{/if}
					</div>
				</div>

				{#if isProcessing && procItem}
					{#if procItem.existing && !shownIsWay}
						<!-- The item has a recipe elsewhere; plans use that one (artboard 8). -->
						<div class="card-note">
							<span>{m.processing_existing_note({ category: categoryLabel(procItem.existing.category) })}</span>
							<button type="button" class="text-action" onclick={openExistingRecipe}>
								{m.processing_open_in({ category: categoryLabel(procItem.existing.category) })}
								<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
							</button>
						</div>
					{:else if gearOnlyItem && cardIsDefault}
						<div class="card-note"><span>{m.processing_gear_only_note({ name: procItem.name })}</span></div>
					{/if}
				{/if}

				{#if showLogger}
					<form
						id="crafting-logger"
						class="logger"
						aria-label={m.crafting_logger_form_label({ name: recipe.name })}
						onsubmit={(e) => { e.preventDefault(); handleLogSession(); }}
					>
						<div class="logger-fields" style:grid-template-columns={shownCategory === "furniture" ? "minmax(0, 1fr)" : undefined}>
							<div>
								<label for="log-crafted" class="logger-label">{m.crafting_logger_crafted()}</label>
								<QuantityInput id="log-crafted" onkeydown={handleLoggerKeydown} value={logCrafted}
									oninput={(digits) => {
										const val = parseInt(digits, 10);
										if (!isNaN(val) && val >= 1) setLogCrafted(val);
										else if (digits === "") setLogCrafted(1);
									}}
									aria-describedby={loggerShortNote ? "logger-short-note" : undefined}
									class="logger-input no-spinner" />
							</div>
							<div class:hidden={shownCategory === "furniture"}>
								<label for="log-yielded" class="logger-label">{m.crafting_logger_yielded()}</label>
								<QuantityInput id="log-yielded" onkeydown={handleLoggerKeydown} value={logYielded}
									oninput={(digits) => {
										yieldTouched = true;
										const val = parseInt(digits, 10);
										if (!isNaN(val) && val >= 1) logYielded = val;
										else if (digits === "") logYielded = 1;
									}}
									class="logger-input no-spinner" />
							</div>
						</div>
						{#if shownCategory === "furniture"}
							<p class="logger-info">{m.crafting_logger_furniture_note()}</p>
						{:else if shownIsWay}
							<p class="logger-info">{m.processing_logger_note({ crafted: logCrafted.toLocaleString(), lower: loggerLower.toLocaleString() })}</p>
						{/if}
						{#if loggerShortNote}
							<p id="logger-short-note" class="logger-note" role="status">{loggerShortNote}</p>
						{/if}
						<CraftExtraOutputs primary={{ itemId: recipe.id, name: recipe.name }} onchange={(outputs) => { extraOutputs = outputs; }} />
						{#if stoppedTimerId && stoppedTimerId === $stoppedRecipeCraftingSessionStore?.clock.timerId}
							<p class="logger-info">{m.craft_timer_log_frozen()}</p>
						{/if}
						{#if loggerConflict}
							<p class="logger-note" role="status">{m.craft_timer_mixed_warning()}</p>
						{/if}
						<div class="logger-actions">
							<Button variant="ghost" type="button" onclick={() => closeLogger()}>{m.crafting_logger_cancel()}</Button>
							{#if loggerConflict}
								<Button variant="secondary" type="button" disabled={extraOutputs === null} onclick={() => handleLogSession("log-separately")}>
									{m.craft_timer_log_separately()}
								</Button>
								<Button variant="primary" type="button" disabled={extraOutputs === null} onclick={() => handleLogSession("finish-first")}>
									{conflictRecipeName ? m.craft_timer_finish_named({ name: conflictRecipeName }) : m.craft_timer_finish_first()}
								</Button>
							{:else}
								<Button variant="primary" type="submit" disabled={extraOutputs === null}>{m.crafting_logger_save()}</Button>
							{/if}
						</div>
					</form>
				{/if}

				<!-- Ingredients -->
				<div class="section-head">
					<span class="eyebrow">{m.crafting_ingredients_header()}</span>
					<span class="section-meta {canCraft === 0 ? 'meta-short' : ''}">{shownIsWay
						? m.processing_stocked_line({ stocked: stockedCount, total: recipe.ingredients.length, count: canCraft.toLocaleString() })
						: m.crafting_stocked_line({ stocked: stockedCount, total: recipe.ingredients.length, craftable: canCraft })}</span>
				</div>
				<div class="ing-grid">
					{#each recipe.ingredients as ingredient, slotIndex (`${slotIndex}:${ingredient.itemId}`)}
						{@const item = cardCatalog?.itemFor(ingredient.itemId)}
						{@const held = getHeldQuantity(ingredient.itemId, $inventoryStore)}
						{@const covered = isSlotCovered(ingredient, $inventoryStore)}
						{@const short = anyIngredientHeld && !covered}
						{@const explanation = getMaterialExplanation(ingredient.itemId)}
						{@const ingredientHasRecipe = findRecipeByItemId(ingredient.itemId) !== null}
						{@const name = item?.name ?? ingredient.itemId}
						{@const altLine = alternativesLine(ingredient, $inventoryStore, $itemIndexStore?.groups.has(inventoryKey(ingredient.itemId)) ?? false)}
						{@const panelOpen = $itemPanelStore?.originKey === inventoryKey(ingredient.itemId)}
						{@const designBadge = isDesignItem($itemIndexStore, ingredient.itemId)}
						{@const permitNote = isPermitItem($itemIndexStore, ingredient.itemId)}
						<div class="ing-row {short ? 'ing-short' : ''}" title={!ingredientHasRecipe && explanation ? `${name}: ${explanation}` : undefined}>
							<!-- The icon is its own button and opens the item panel; the name keeps its action. -->
							<button
								type="button"
								class="ing-thumb item-trigger {short ? '' : 'gold-frame'} {panelOpen ? 'is-open' : ''}"
								onclick={(e) => openItemPanel(name, e.currentTarget)}
								aria-label={m.item_panel_open({ name })}
								aria-expanded={panelOpen ? "true" : undefined}
							>
								<!-- Tries the catalog's picture, then gathering, grinding and hunting (Knitting Yarn
								     and Silk Thread exist only under gathering/). -->
								<ItemIcon {name} />
							</button>
							{#if ingredientHasRecipe}
								<button
									type="button"
									class="ing-main ing-link"
									onclick={() => navigateToRecipe(ingredient.itemId)}
									title={explanation ? `${name}: ${explanation}` : m.crafting_double_click_recipe()}
								>
									<span class="ing-name">{name}{#if designBadge}<span class="d-badge" title={m.furniture_design_badge_title()}>{m.furniture_design_badge()}</span>{/if}</span>
									<svg class="ing-chevron" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<path d="M1 1l4 4-4 4" />
									</svg>
								</button>
							{:else}
								<div class="ing-main">
									<span class="ing-name">{name}{#if designBadge}<span class="d-badge" title={m.furniture_design_badge_title()}>{m.furniture_design_badge()}</span>{/if}</span>
								</div>
							{/if}
							<span class="ing-count">
								<QuantityInput
									value={held}
									fit={[2, 13]}
									oninput={(digits) => updateHeld(ingredient.itemId, digits || "0")}
									class="held-input no-spinner {short && held < ingredient.amount ? 'held-short' : ''}"
									aria-label={name}
								/><span class="needed">/ {ingredient.amount}</span>
							</span>
							{#if permitNote}
								<!-- Where the permit is bought: the message key, attached by game id in code (never prose in data). -->
								<p class="ing-note">{m.furniture_permit_source()}</p>
							{/if}
							{#if altLine}
								<!-- Alternatives: text only, held ones first; the one that covers the slot is ink + check. -->
								<p class="ing-alts">
									{#each altLine.tokens as tok, i (tok.itemId)}
										<span class="alt {tok.covers ? 'alt-cover' : tok.held === 0 ? 'alt-zero alt-short' : 'alt-short'}">{#if i === 0}<span class="alts-lead">{altLine.lead === "any" ? m.crafting_alts_any_of() : m.crafting_alts_or()}</span> {/if}{#if tok.covers}<svg class="alt-check" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 5.2 4 7.6 8.6 2.4" /></svg>{/if}{ingredientName(tok.itemId)}&nbsp;<span class="alt-n">{tok.held.toLocaleString()}{#if tok.showNeed}<span class="alt-need">/ {tok.need.toLocaleString()}</span>{/if}</span>{#if tok.covers}<span class="sr-only"> ({m.crafting_alts_enough()})</span>{/if}{#if i < altLine.tokens.length - 1}<span class="alt-sep" aria-hidden="true">·</span>{/if}</span>{" "}
									{/each}
								</p>
							{/if}
						</div>
					{/each}
				</div>

				{#if shownIsWay}
				<!-- Result (per craft): what one craft gives. A range is shown as is and plans count the lower number;
				     a byproduct is shown on a dashed, unfilled row and never counted (owner, 2026-12-14). -->
				<div class="section-head">
					<span class="eyebrow">{m.processing_result_header()}</span>
					{#if recipe.outputAmountMax !== undefined && recipe.outputAmountMax > (recipe.outputAmount ?? 1)}
						<span class="section-meta">{m.processing_result_counts({ count: loggerLower.toLocaleString() })}</span>
					{/if}
				</div>
				<div class="res-grid">
					<div class="res-row">
						<span class="ing-thumb"><ItemIcon name={recipe.name} /></span>
						<span class="ing-name">{recipe.name}</span>
						<span class="res-qty">×{yieldRange(recipe)}</span>
					</div>
					<!-- Keyed by place: the source lists one name twice for some recipes (Torn Treasure Map Piece), and a repeated key stops the screen. -->
					{#each recipe.byproducts ?? [] as by, i (i)}
						<div class="res-row res-by" title={m.processing_byproduct_title()}>
							<span class="ing-thumb"><ItemIcon name={by.itemId} /></span>
							<span class="ing-name">{by.itemId}<span class="d-badge">{m.processing_byproduct()}</span></span>
							<span class="res-qty">×{byproductQty(by)}</span>
						</div>
					{/each}
				</div>
				{/if}

				{#if isProcessing && waysView && (waysView.total > 0 || waysView.hiddenGear > 0)}
				<!-- Other ways (artboards 3, 5): collapsed to a "From ..." line, opened to rows with a 36 px picture; gear ways
				     in their own section when the switch is on. Open or closed is remembered. -->
				<div class="section-head">
					<span class="eyebrow">{m.processing_other_ways()}</span>
					{#if waysView.total > 0}
						<span class="section-meta">{waysText(waysView.total)}&nbsp;&nbsp;<button
							type="button"
							class="text-action"
							aria-expanded={procFilter.otherWaysOpen}
							onclick={() => setProcFilter({ otherWaysOpen: !procFilter.otherWaysOpen })}
						>{procFilter.otherWaysOpen ? m.processing_hide() : m.processing_show()}<svg class="caret" width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={procFilter.otherWaysOpen ? "M1 4l3-3 3 3" : "M1 1l3 3 3-3"} /></svg></button></span>
					{/if}
				</div>
				{#if waysView.total > 0}
					{#if !procFilter.otherWaysOpen}
						<p class="ways-summary">{m.processing_other_ways_from({ list: waysView.fromNames.join(", ") })}{waysView.fromMore > 0 ? `, ${m.processing_other_ways_more({ count: waysView.fromMore.toLocaleString() })}` : ""}.</p>
					{:else}
						{#snippet wayRow(way: Recipe)}
							{@const first = way.ingredients[0]}
							{@const by = byproductsText(way)}
							{@const isDefaultWay = !!procItem && !procItem.existing && way.id === procItem.defaultRecipe.id}
							<button
								type="button"
								class="way-row {way.id === recipe.id ? 'is-shown' : ''}"
								onclick={() => pickWay(way)}
							>
								<span class="way-thumb">{#if first}<ItemIcon name={first.itemId} />{/if}</span>
								<span class="way-text">
									<span class="way-name">{#each way.ingredients as ing, i (`${i}:${ing.itemId}`)}{#if i > 0} · {/if}{ing.itemId} <span class="amt">×{formatQuantity(ing.amount, getCurrentLocale())}</span>{/each}</span>
									<span class="way-sub">{#if isDefaultWay}<span class="d-badge way-badge">{m.processing_default_badge()}</span>{/if}{#if way.meltsGear}<span class="d-badge way-badge">{m.processing_melts_gear()}</span>{/if}{processingMethodLabel(way.method)}{by ? ` · + ${by}` : ""}</span>
								</span>
								<span class="way-side">
									<span class="way-yield">×{yieldRange(way)}</span>
									<span class="way-can"><b>{wayCan(way).toLocaleString()}</b> {m.processing_way_can()}</span>
								</span>
								<svg class="ing-chevron way-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
							</button>
						{/snippet}
						{#if waysView.plain.length > 0}
							<div class="ways-list">
								{#each showAllPlain ? waysView.plain : waysView.plain.slice(0, WAYS_CAP) as way (way.id)}
									{@render wayRow(way)}
								{/each}
							</div>
							{#if waysView.plain.length > WAYS_CAP}
								<div class="ways-more">
									<button type="button" class="text-action" aria-expanded={showAllPlain} onclick={() => (showAllPlain = !showAllPlain)}>{showAllPlain ? m.item_panel_show_fewer() : m.item_panel_show_all({ count: waysView.plain.length.toLocaleString() })}</button>
								</div>
							{/if}
						{/if}
						{#if waysView.gear.length > 0}
							{@const gearCap = waysView.plain.length > 0 ? GEAR_CAP : WAYS_CAP}
							<div class="ways-sub"><span class="eyebrow">{m.processing_gear_section({ count: waysView.gear.length.toLocaleString() })}</span></div>
							<div class="ways-list">
								{#each showAllGear ? waysView.gear : waysView.gear.slice(0, gearCap) as way (way.id)}
									{@render wayRow(way)}
								{/each}
							</div>
							{#if waysView.gear.length > gearCap}
								<div class="ways-more">
									<button type="button" class="text-action" aria-expanded={showAllGear} onclick={() => (showAllGear = !showAllGear)}>{showAllGear ? m.item_panel_show_fewer() : m.item_panel_show_all({ count: waysView.gear.length.toLocaleString() })}</button>
								</div>
							{/if}
						{/if}
					{/if}
				{/if}
				{#if waysView.hiddenGear > 0}
					<p class="gear-hint">
						<span>{waysView.hiddenGear === 1 ? m.processing_gear_hidden_one() : m.processing_gear_hidden({ count: waysView.hiddenGear.toLocaleString() })}</span>
						<button type="button" class="text-action" onclick={() => setProcFilter({ showGear: true })}>{m.processing_show_gear()}</button>
					</p>
				{/if}
				{/if}

				{#if isFurniture}
					{@const caRows = craftedAtRows(recipe, workshops, furnitureFilter, owned)}
					{#if caRows.length > 0}
						<div class="section-head">
							<span class="eyebrow">{m.furniture_crafted_at()}</span>
							<span class="section-meta">{caRows.length === 1 ? m.furniture_workshop_count_one() : m.furniture_workshop_count({ count: caRows.length })}&nbsp;&nbsp;<button type="button" class="text-action" onclick={openMyWorkshops}>{m.furniture_ca_edit()}</button></span>
						</div>
						<FurnitureCraftedAt rows={caRows} />
					{/if}
				{/if}

				<!-- Used in + mastery band (furniture has no mastery) -->
				{#if (!isFurniture && !isProcessing) || ($settingsStore.show_used_in && usedInRecipes.length > 0)}
				<div class="band">
					{#if $settingsStore.show_used_in && usedInRecipes.length > 0}
						<div class="flex-1 min-w-0">
							<span class="eyebrow">{usedInHeader(usedInAll.length)}</span>
							<div class="chip-stack">
								{#each usedInRecipes as u (u.recipe.id)}
									<button type="button" class="entity-chip" onclick={() => jumpToRecipe(u.recipe)} title={u.recipe.name}>
										<span class="chip-thumb">
											{#if isProcessing}
												<ItemIcon name={u.recipe.name} />
											{:else if u.recipe.image}
												<img src="/{u.recipe.image}" alt="" class="w-full h-full object-contain"
													onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
											{/if}
										</span>
										<span title={u.recipe.name} class="flex-1 min-w-0 truncate text-left">{u.recipe.name}</span>
										<span class="chip-qty">×{u.amount}</span>
									</button>
								{/each}
							</div>
						</div>
					{/if}
					<div class="mastery-col" class:hidden={isFurniture || isProcessing}>
						<span class="eyebrow">{m.crafting_mastery_header()}</span>
						<div class="mastery-block">
							<div class="mastery-line">
								{#if mastery === 0}
									<button type="button" class="mastery-link" onclick={openMasterySettings}>{m.crafting_mastery_set()}</button>
								{:else}
									<button type="button" class="mastery-value mastery-link" title={m.crafting_mastery_open_settings()} onclick={openMasterySettings}>{mastery.toLocaleString()}</button>
								{/if}
								<span class="mastery-pct">{Math.min(100, Math.round((mastery / MASTERY_CAP) * 100))}%</span>
							</div>
							<div class="mastery-bar">
								<div class="mastery-fill" style="width:{Math.min(100, (mastery / MASTERY_CAP) * 100)}%"></div>
							</div>
						</div>
					</div>
				</div>
				{/if}
			</div>
		{:else}
			<div class="slot empty-card" style="order:{detailOrder}">
				<img src="/icons/crafting.png" alt="" class="h-11 w-auto mx-auto mb-2 opacity-90" />
				<p class="text-fs-body text-[var(--ink-muted)]">{m.crafting_select_to_view()}</p>
				{#if !isProcessing}
					<p class="text-fs-meta text-[var(--ink-faint)] mt-1">{baseList.length === 1 ? m.crafting_recipes_available_one() : m.crafting_recipes_available({ count: baseList.length })}</p>
				{/if}
			</div>
		{/if}

		<!-- Slot 7 · queued (hidden on Furniture: its seconds-per-craft timing is for the player's own crafting) -->
		{#if !isFurniture && !isProcessing}
		<div class="queued-card" style="order:7">
			<div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 flex-none">
				<span class="eyebrow">{m.crafting_queued().toUpperCase()}</span>
				<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<span class="section-meta">{queueBatchesText($craftQueueStore.length)} · {queueCraftsText(queueCrafts)}</span>
					<label class="sec-label">
						<input
							type="text"
							inputmode="numeric"
							value={$craftQueueSecPerCraftStore}
							oninput={(e) => {
								const v = parseInt(e.currentTarget.value, 10);
								if (!isNaN(v) && v > 0) setSecPerCraft(v);
							}}
							class="sec-input no-spinner"
						/>
						{m.crafting_queue_sec_per_craft()}
					</label>
					{#if $selectedRecipeStore}
						<button type="button" class="queue-add" onclick={handleQueueSelected} title={m.crafting_queue_add_title()}>
							{m.crafting_queue_add()}
						</button>
					{/if}
				</div>
			</div>

			{#if $craftQueueStore.length === 0}
				<div class="queue-empty">{m.crafting_queue_empty()}</div>
			{:else}
				<div class="queue-rows">
					{#each $craftQueueStore as batch, i (batch.id)}
						{@const qRecipe = findRecipeById(batch.recipeId)}
						{@const qCraftable = qRecipe ? calculateCanCraft(qRecipe) : 0}
						{@const short = qCraftable < batch.quantity}
						<div class="queue-row">
							<div class="q-thumb {short ? 'q-thumb-short' : ''}">
								{#if qRecipe?.image}
									<img src="/{qRecipe.image}" alt="" class="w-full h-full object-contain"
										onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
								{/if}
							</div>
							<span class="q-name">{batch.recipeName}{#if queueSameName.get(batch.recipeId)}<span class="q-uses">{m.crafting_match_uses({ name: queueSameName.get(batch.recipeId) ?? "" })}</span>{/if}</span>
							<span class="q-qty {short ? 'q-num-short' : ''}">×<QuantityInput
								value={batch.quantity}
								oninput={(digits) => {
									// An empty or 0 box keeps the last valid amount (the box redraws from it on blur).
									const v = parseInt(digits, 10);
									if (!isNaN(v) && v > 0) setQueueQuantity(batch.id, v);
								}}
								class="qty-input no-spinner {short ? 'q-num-short' : ''}"
								aria-label={batch.recipeName}
							/></span>
							{#if short}
								<span class="q-eta q-num-short">{m.crafting_queue_short({ count: formatQuantity(batch.quantity - qCraftable, getCurrentLocale()) })}</span>
							{:else}
								<span class="q-eta {i === 0 ? 'q-eta-next' : ''}">{formatDuration(batch.quantity * $craftQueueSecPerCraftStore)}</span>
							{/if}
							<button type="button" class="q-remove" onclick={() => removeFromQueue(batch.id)} title={m.crafting_queue_remove()} aria-label={m.crafting_queue_remove()}>✕</button>
						</div>
					{/each}
				</div>
				<div class="queue-footer">
					<span class="section-meta">{m.crafting_queue_total_finishes({ duration: queueDuration, time: queueFinish })}</span>
					<button type="button" class="queue-run" onclick={handleRunQueue}>{m.crafting_queue_run()}</button>
				</div>
			{/if}
		</div>
		{/if}
	{/if}
	</ErrorGuard>
	</div>

	<style>
	.screen {
		--crafting-gap: 11px;
		display: flex;
		flex-direction: column;
		gap: var(--crafting-gap);
		flex: none;
		min-height: 100%;
		/* Narrow rules answer this column, not the viewport: the rail, the
		   scratchpad dock and the font zoom all change its width. Shared
		   breakpoints across views: <=460 narrow, <=330 tight. */
		container: crafting / inline-size;
		/* Keeps right-aligned controls (tabs, plan delete, goal toggle) off
		   the shell's scrollbar, which sits flush against this column. */
		padding-right: 6px;
	}
	.planner-screen { height: 100%; }
	/* Compact density (7.3) — spec: comfortable gap:11/pad:15 vs compact gap:7/pad:12,
	   scaled to the post-legibility comfortable values (pad 17). */
	.screen[data-density="compact"] { --crafting-gap: 7px; }
	.screen[data-density="compact"] .detail-card { padding: 13px; }
	.screen[data-density="compact"] .ing-grid { gap: 5px; margin-top: 7px; }
	.screen[data-density="compact"] .ing-row { padding: 6px 10px; }
	.slot { flex: none; }
	.planner-slot {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	/* ── Page head ── */
	.screen .page-head {
		position: sticky;
		top: 0;
		z-index: 8;
		padding: 10px 12px;
		flex-wrap: wrap;
	}
	.page-head {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 12px;
	}
	.page-title {
		font: var(--fw-title) var(--fs-screen)/var(--lh-screen) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-screen);
		color: var(--ink);
	}
	.page-stat {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	/* Title, stat and the Craft log pill share one line while they fit. */
	.head-text {
		min-width: 0;
		flex: 1 1 16rem;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
	}
	.page-head .page-stat {
		color: var(--gold-caption);
		overflow-wrap: anywhere;
	}
	.head-pills .tag-pill {
		max-width: 100%;
		white-space: normal;
		overflow-wrap: anywhere;
		color: var(--gold-heading);
		background: #ffffff0a;
		box-shadow: inset 0 0 0 1px #aa9267;
		--focus-ring: #ffe6ad;
	}
	.head-pills .tag-pill:hover:not(:disabled) { background: #ffffff20; }
	.head-pills .tag-pill.tag-active {
		background: var(--gold-action);
		color: var(--gold-action-ink);
	}
	.screen .eyebrow { color: var(--gold-ink); }
	/* Craft log, and on Furniture My workshops: at the end of the title's line, wrapping under it as a group. */
	.head-pills {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px 8px;
		min-width: 0;
		margin-left: auto;
	}
	.head-tabs { min-width: 0; max-width: 100%; overflow-x: auto; }

	/* ── Search field ── */
	.search-wrap {
		position: sticky;
		top: var(--page-head-height);
		/* In detail-first mode the field follows the recipe. Keep it in reach
		   at the bottom until the recipe has scrolled past. */
		bottom: 0;
		z-index: 7;
	}
	.search-wrap:has(.summoned) {
		/* Make room below the field for the entire popup in either layout. */
		bottom: calc(100cqh - var(--page-head-height) - var(--crafting-gap) - var(--search-height));
	}
	.search-field {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 9px 13px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 11px;
	}
	/* The field is focused only when its text input is: a filter pill with
	   keyboard focus draws its own ring, not the field's border. */
	.search-field:has(.search-input:focus) {
		border-color: var(--gold-ink);
		box-shadow: 0 0 0 1px var(--gold-line);
	}
	.search-filters {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 9px;
		flex: none;
	}
	.search-input {
		flex: 1 1 10ch;
		/* Never collapses: below this the pills move to their own row. */
		min-width: 10ch;
		border: none;
		outline: none;
		background: transparent;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--ink);
		font-family: 'IBM Plex Sans', sans-serif;
	}
	.search-input::placeholder { color: var(--ink-faint); }
	.search-clear {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		flex: none;
		background: var(--chip);
		color: var(--eyebrow-ink);
		border: none;
		border-radius: 50%;
		cursor: pointer;
	}
	.search-clear:hover { color: var(--ink); }
	.tag-pill {
		flex: none;
		padding: 3px 10px;
		background: var(--chip);
		color: var(--ink-muted);
		border: none;
		border-radius: 999px;
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		white-space: nowrap;
		cursor: pointer;
	}
	.tag-active {
		background: var(--gold-selected);
		color: var(--gold-ink);
	}

	/* ── Summoned list ── */
	.summoned {
		position: absolute;
		top: calc(100% + 8px);
		left: 0;
		right: 0;
		/* The shell's scrollport is the nearest container that measures height. */
		max-height: min(clamp(260px, 62vh, 520px), calc(100cqh - var(--page-head-height) - var(--crafting-gap) - var(--search-height) - 8px));
		z-index: 6;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding: 13px 16px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
		box-shadow: var(--shadow-float);
	}
	.list-header {
		display: flex;
		align-items: center;
		flex: none;
	}
	.list-rows {
		display: flex;
		flex-direction: column;
		gap: 2px;
		/* The selected row bleeds 10px past the column (margin 0 -10px); this
		   inset holds that bleed inside the scroller so it never scrolls
		   sideways. */
		margin: 8px -10px 0;
		padding: 0 10px;
		overflow-x: hidden;
		overflow-y: auto;
		min-height: 0;
	}
	.list-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 9px 0;
		background: transparent;
		border: none;
		border-top: 1px solid var(--divider);
		cursor: pointer;
	}
	.list-row:first-child { border-top: none; }
	.row-highlight { background: var(--gold-wash); }
	.list-row.row-highlight, .tile.row-highlight { outline: 1px solid var(--gold-line); outline-offset: -1px; }
	.row-selected {
		background: var(--gold-selected);
		box-shadow: inset 3px 0 0 0 var(--gold-ink);
		border-radius: 10px;
		border-top-color: transparent;
		margin: 0 -10px;
		padding: 9px 10px;
	}
	.row-selected + .list-row { border-top-color: transparent; }
	/* Icon sizes are user-locked (40/38/36 + hero 64 + chips 38, per the
	   icons_handoff pass — boxes grew by the 3-4px tile inset; the art
	   inside stayed at the 2026-08-30 sizes) — do not change them in
	   styling passes without an explicit user request. */
	.row-thumb {
		border: 1px solid var(--thumb-border);
		width: 40px;
		height: 40px;
		flex: none;
		border-radius: 10px;
		background: var(--overlay-chip);
		padding: 3px;
		overflow: hidden;
	}
	.row-thumb, .tile .tile-thumb, .way-row .way-thumb, .q-thumb:not(.q-thumb-short) {
		border-color: var(--gold-trim);
		background: var(--gold-well);
		box-shadow: inset 0 0 0 1px #322b20, inset 0 0 0 2px var(--gold-trim);
	}
	.row-selected .row-thumb { border-color: var(--gold-ink); }
	.row-selected .row-effect { color: var(--ink-muted); }
	.row-name {
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.row-effect {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--eyebrow-ink);
		margin-top: 1px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* Why an ingredient-only match is listed ("uses Beer"): quieter than the effect line. */
	.list-row .row-uses { color: var(--gold-ink); }
	.row-uses {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.row-nums {
		display: flex;
		align-items: center;
		flex: none;
	}
	/* Leave room between translated headings such as Crafteable and Beneficio. */
	.col-craftable { width: 90px; text-align: right; }
	.col-used { width: 74px; text-align: right; }
	/* Profit: the compact market price ("12.5K"), "—" when there is none. */
	.col-profit { width: 84px; text-align: right; }
	.row-nums > span { overflow-wrap: anywhere; }
	/* Refresh prices: both labels share one grid cell, so the button keeps its width while it is busy. */
	.price-refresh { display: inline-grid; }
	.price-refresh > span { grid-area: 1 / 1; }
	.price-refresh:disabled { color: var(--ink-faint); cursor: default; }
	.price-refresh:disabled[aria-busy="true"] { cursor: progress; }
	.price-hidden { visibility: hidden; }
	.price-stamp {
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.row-num {
		font: var(--fw-title) var(--fs-figure)/var(--lh-figure) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink);
		flex: none;
	}
	/* A 0 here is a fact about stock, not an alarm: neutral, quieter ink. */
	.num-zero { color: var(--ink-faint); }
	.num-selected { color: var(--selected-ink); font-weight: var(--fw-title); }
	.row-num-faint {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-muted);
		flex: none;
	}
	.list-footer {
		flex: none;
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		padding-top: 10px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}

	/* ── Detail card ── */
	.screen .tag-active, .screen .fchip.on { box-shadow: inset 0 0 0 1px var(--gold-line); }
	.search-field .tag-pill:hover, .fchip:hover { color: var(--ink); }
	.hero .hero-profit {
		white-space: normal;
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
	}
	.hero .hero-profit:not([title], .loss) { color: var(--ink); }
	.hero .hero-profit.loss, .list-row .col-profit.loss { color: var(--rust-ink); }
	.detail-card {
		padding: 17px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
		box-shadow: none;
	}
	.detail-card, .empty-card {
		background: linear-gradient(130deg, var(--gold-wash), transparent 260px), var(--card-bg);
		border-color: var(--gold-line);
	}
	.hero-thumb {
		display: block;
		border: 1px solid var(--thumb-border);
		width: 64px;
		height: 64px;
		flex: none;
		border-radius: 13px;
		background: var(--overlay-chip);
		padding: 4px;
		overflow: hidden;
	}
	.hero {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 12px;
	}
	.hero-text {
		/* The title keeps at least this much; past it the actions wrap below. */
		flex: 1 1 24ch;
		min-width: 12ch;
	}
	.hero-title-row {
		display: flex;
		align-items: flex-start;
		gap: 6px;
	}
	.hero-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		flex: none;
	}
	.hero-title {
		font: var(--fw-title) var(--fs-screen)/var(--lh-screen) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-screen);
		line-height: 1.25;
		color: var(--ink);
		min-width: 0;
		/* Wraps rather than truncating: names disambiguate by their last word. */
		overflow-wrap: anywhere;
	}
	.fav-btn {
		border: none;
		background: transparent;
		font-size: var(--fs-title);
		line-height: 1;
		color: var(--ink-faint);
		cursor: pointer;
		padding: 2px;
		margin-top: 4px;
		flex: none;
	}
	.fav-btn:hover { background: var(--gold-selected); border-radius: 5px; }
	.fav-on { color: var(--amber-ink); }
	.hero-sub {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
		margin-top: 3px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.variants-note { display: flex; align-items: center; gap: 6px; white-space: normal; overflow: visible; }
	.variant-thumb { width: 24px; height: 24px; object-fit: contain; flex: none; }

	.logger {
		margin-top: 12px;
		padding: 10px 12px;
		background: var(--row);
		border-radius: 10px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.logger-fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	.logger-note {
		font-size: var(--fs-meta);
		line-height: 1.4;
		color: var(--rust-deep);
	}
	.logger-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
	}
	.logger-label {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-muted);
	}
	.logger :global(.logger-input) {
		width: 100%;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 8px;
		padding: 5px 8px;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		text-align: center;
		color: var(--ink);
		outline: none;
	}
	.logger :global(.logger-input:focus) { border-color: var(--gold-ink); }

	.section-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 2px 12px;
		margin-top: 13px;
		padding-top: 12px;
		border-top: 1px solid var(--divider);
	}
	.section-meta {
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	/* The one line that states the gap: rust whenever nothing can be crafted. */
	.meta-short { color: var(--rust-deep); }

	.ing-grid {
		display: grid;
		/* Answers to the CARD, not the viewport — the card is what narrows when
		   the scratchpad docks. 240px floor: at the 540px docked grid anything
		   240-266 lays the same two 266px columns, and the first floor that
		   widens the name box would drop the docked card to a single column. */
		/* min(): below 240px of card the single column shrinks with the card
		   instead of overflowing it (minimum window at XL text). */
		grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.ing-row {
		display: flex;
		align-items: center;
		gap: 11px;
		padding: 9px 12px;
		background: var(--row);
		border: 1px solid transparent;
		border-radius: 10px;
		min-width: 0;
		/* The alternatives line takes the row's second line. */
		flex-wrap: wrap;
		row-gap: 6px;
	}
	.ing-row:not(.ing-short):focus-within { border-color: var(--gold-ink); }
	.ing-short {
		background: var(--rust-tint);
		border-color: var(--rust-tint-border);
	}
	/* Thumb + name. With a recipe behind it this is a button: one click,
	   Enter or Space opens that recipe; without one it is plain content. */
	.ing-main {
		/* Basis 0, so a long name never wraps the count onto the alternatives line. */
		flex: 1 1 0;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 11px;
	}
	.ing-link {
		background: transparent;
		border: none;
		padding: 0;
		margin: 0;
		font: inherit;
		color: inherit;
		text-align: left;
		border-radius: 8px;
		cursor: pointer;
	}
	.ing-link:hover .ing-name { color: var(--gold-ink); }
	/* The chevron follows the name, not the count, so it reads as "open". */
	.ing-link .ing-name { flex: 0 1 auto; }
	.ing-chevron {
		flex: none;
		margin-left: -5px;
		margin-right: auto;
		color: var(--ink-faint);
	}
	.ing-link:hover .ing-chevron { color: var(--gold-ink); }
	.ing-thumb {
		display: block;
		border: 1px solid var(--thumb-border);
		width: 38px;
		height: 38px;
		flex: none;
		border-radius: 9px;
		background: var(--overlay-chip);
		padding: 3px;
		overflow: hidden;
	}
	.ing-short .ing-thumb { background: var(--short-icon); }
	.ing-name {
		flex: 1;
		min-width: 0;
		font-size: var(--fs-body);
		/* Wraps instead of truncating: alchemy names disambiguate by their LAST
		   token ("- Power" vs "- Ignore Resistance"), so neither ellipsis nor a
		   line-clamp is acceptable — both cut exactly the part that matters.
		   Two lines cost no row height (36px vs the 40px thumb); three-line
		   names are normal in Alchemy, not an edge case. 500 is the heaviest
		   weight that keeps every cooking name on one docked line (1.2px spare). */
		font-weight: var(--fw-body);
		line-height: 1.3;
		overflow-wrap: break-word;
	}
	.ing-count {
		display: flex;
		align-items: baseline;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink);
		white-space: nowrap;
		flex: none;
	}
	.ing-count :global(.held-input) {
		/* Width comes from the inline style (value-sized, 2-13ch since the idle value carries separators): 4ch drew a
		   four-digit number that still looked valid for stacks like 500000.
		   ch is exact here — IBM Plex Mono + tabular-nums. */
		min-width: 2ch;
		background: transparent;
		border: none;
		/* Editable at rest: the same dashed underline as the s / craft field. */
		border-bottom: 1px dashed var(--divider-strong);
		outline: none;
		text-align: right;
		font: inherit;
		color: var(--ink);
		padding: 0;
	}
	.ing-count :global(.held-input:hover) { border-bottom-color: var(--ink-faint); }
	.ing-count :global(.held-input:focus) { color: var(--ink); }
	.ing-count :global(.held-input:focus-visible),
	.sec-input:focus-visible,
	.q-qty :global(.qty-input:focus-visible) {
		outline: 2px solid var(--gold-ink);
		outline-offset: 2px;
		border-radius: 2px;
	}
	.ing-count :global(.held-short) { color: var(--rust-ink); }
	.needed { font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace; color: var(--ink-faint); margin-left: 3px; }
	.ing-short .needed { color: var(--rust-ink); }

	/* ── Alternatives line (docs/mockups/item-details): text only, no icons ── */
	.ing-alts {
		flex: 1 0 100%;
		margin: 0;
		/* Under the name: thumb 38 + gap 11. */
		padding-left: 49px;
		font-size: var(--fs-meta);
		line-height: 1.55;
		color: var(--ink-muted);
	}
	.alts-lead { color: var(--ink-faint); margin-right: 2px; }
	/* A token moves to the next line whole; it breaks inside only when longer than the line. */
	.alt { display: inline-block; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
	.alt-n {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.alt-need { color: var(--ink-faint); font-weight: var(--fw-meta); margin-left: 3px; }
	.alt-cover { color: var(--ink); font-weight: var(--fw-body); }
	.alt-cover .alts-lead { color: var(--ink-faint); font-weight: var(--fw-meta); }
	.alt-cover .alt-n { font-weight: var(--fw-title); color: var(--live-ink); }
	.alt-check {
		display: inline-block;
		width: 10px;
		height: 10px;
		margin-right: 3px;
		vertical-align: -0.5px;
		color: var(--live-ink);
	}
	.alt-zero, .alt-zero .alt-n { color: var(--ink-faint); }
	.ing-short .alt-short .alt-n { color: var(--rust-ink); }
	.alt-sep { color: var(--ink-faint); margin: 0 1px 0 5px; font-weight: var(--fw-meta); }

	.band {
		display: flex;
		gap: 16px;
		margin-top: 12px;
		padding-top: 12px;
		border-top: 1px solid var(--divider);
	}
	.chip-stack {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin-top: 9px;
	}
	.entity-chip {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 10px 4px 5px;
		background: var(--row);
		border: none;
		border-radius: 999px;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--ink);
		cursor: pointer;
	}
	.entity-chip:hover { background: var(--chip); }
	.chip-thumb {
		border: 1px solid var(--thumb-border);
		width: 38px;
		height: 38px;
		flex: none;
		border-radius: 9px;
		background: var(--overlay-chip);
		padding: 3px;
		overflow: hidden;
	}
	.chip-qty {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-muted);
		flex: none;
	}

	.mastery-col { flex: 1.3 1 0; min-width: 0; }
	.mastery-block { margin-top: 10px; }
	.mastery-line {
		display: flex;
		justify-content: space-between;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--ink-mid);
		margin-bottom: 5px;
	}
	.mastery-value {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-mid);
	}
	.mastery-link {
		background: none; border: none; padding: 0; cursor: pointer;
		color: var(--gold-ink);
		text-decoration: underline; text-underline-offset: 2px;
	}
	.mastery-link:not(.mastery-value) { font: inherit; }
	.mastery-link:hover { color: var(--ink); }
	.mastery-pct {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-muted);
	}
	.mastery-bar {
		height: 8px;
		background: var(--hairline);
		border-radius: 4px;
		overflow: hidden;
	}
	.mastery-fill {
		height: 100%;
		background: var(--gold-ink);
		border-radius: 4px;
	}

	.empty-card {
		padding: 28px 15px;
		border: 1px solid var(--gold-line);
		border-radius: 10px;
		box-shadow: none;
		text-align: center;
	}

	/* ── Queued card ── */
	.queued-card {
		order: 7;
		flex: 1;
		/* Fills the spare height when there is some; in a short window it
		   keeps enough to show its header and a row instead of collapsing to
		   its title (the page scrolls to reach it). */
		min-height: 150px;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding: 13px 16px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
		box-shadow: none;
	}
	.queue-empty {
		margin-top: 10px;
		padding: 6px 10px;
		align-self: flex-start;
		border: 1px dashed var(--divider-strong);
		border-radius: 9px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.queue-rows {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: 9px;
		overflow-y: auto;
		min-height: 0;
	}
	.queue-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 9px 0;
		border-top: 1px solid var(--divider);
	}
	.queue-row:first-child { border-top: none; }
	.queue-row:focus-within { background: var(--gold-wash); }
	.q-thumb {
		border: 1px solid var(--thumb-border);
		width: 36px;
		height: 36px;
		flex: none;
		border-radius: 9px;
		background: var(--overlay-chip);
		padding: 3px;
		overflow: hidden;
	}
	.q-thumb-short { background: var(--short-icon); }
	.q-name {
		flex: 1;
		min-width: 0;
		font-size: var(--fs-body); line-height: var(--lh-body);
		/* Wraps like .ing-name: a long name grows the row instead of being clipped. */
		overflow-wrap: break-word;
	}
	.q-uses {
		display: block;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.q-qty {
		/* Fixed width, NOT value-sized like .held-input: this is a column in an
		   aligned table, and per-row widths would make the queue ragged. Same
		   digit-clipping bug as the ingredient row, opposite correct answer. */
		width: 84px;
		flex: none;
		text-align: right;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-mid);
		display: flex;
		align-items: baseline;
		justify-content: flex-end;
	}
	.q-qty :global(.qty-input) {
		width: 7ch;
		background: transparent;
		border: none;
		outline: none;
		text-align: right;
		font: inherit;
		color: inherit;
		padding: 0;
	}
	.q-qty :global(.qty-input:focus) { color: var(--ink); }
	.q-eta {
		min-width: 60px;
		flex: none;
		text-align: right;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-muted);
		white-space: nowrap;
	}
	.q-eta-next { color: var(--selected-ink); }
	.q-num-short {
		color: var(--rust-deep);
		font-family: 'IBM Plex Sans', sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-title);
	}
	.q-remove {
		flex: none;
		width: 20px;
		height: 20px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--ink-faint);
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		cursor: pointer;
	}
	.q-remove:hover { background: var(--rust-tint); color: var(--rust-ink); }
	.queue-footer {
		margin-top: auto;
		padding-top: 10px;
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		border-top: 1px solid var(--divider);
		flex: none;
	}
	.queue-run {
		border: none;
		background: transparent;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-title);
		color: var(--gold-ink);
		cursor: pointer;
		padding: 0;
	}
	.queue-run:hover { text-decoration: underline; }
	.queue-add {
		border: none;
		background: var(--gold-selected);
		color: var(--selected-ink);
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		padding: 3px 10px;
		border-radius: 999px;
		cursor: pointer;
	}
	.sec-label {
		display: flex;
		align-items: baseline;
		gap: 3px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.sec-input {
		width: 3ch;
		background: transparent;
		border: none;
		border-bottom: 1px dashed var(--divider-strong);
		outline: none;
		text-align: right;
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-muted);
		padding: 0;
	}

	/* ── Furniture (mockup: docs/mockups/furniture): filter row, list summary, Design badge, notes ── */
	.search-field.furn { flex-wrap: wrap; row-gap: 9px; }
	.filter-row {
		flex: 1 1 100%;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 9px 0 0 23px;
		border-top: 1px solid var(--divider);
	}
	/* A chip that is a native select: the select sits over it, invisible, and takes the clicks. */
	.fchip {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 3px 9px 3px 10px;
		background: var(--chip);
		color: var(--ink-muted);
		border-radius: 999px;
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		white-space: nowrap;
		flex: none;
		cursor: pointer;
	}
	.fchip svg { flex: none; }
	.fchip.on { background: var(--gold-selected); color: var(--gold-ink); }
	.fchip:has(.fchip-select:focus-visible) { outline: 2px solid var(--gold-ink); outline-offset: 2px; }
	.fchip-select {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
		appearance: none;
		font: inherit;
	}
	.text-action {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--gold-ink);
		background: none;
		border: none;
		padding: 0;
		white-space: nowrap;
		cursor: pointer;
	}
	.text-action:hover { text-decoration: underline; }
	.list-empty {
		margin-top: 10px;
		padding: 10px 12px;
		border: 1px dashed var(--divider-strong);
		border-radius: 10px;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
	}
	.list-empty p { margin: 0; }
	.list-empty p + p { margin-top: 3px; color: var(--ink-faint); }
	.list-empty .text-action { margin-top: 7px; display: inline-block; }

	/* ── Furniture picture grid: auto-fill, 3 columns at the 384 px minimum window ── */
	.tile-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
		gap: 6px;
		align-content: start;
	}
	.tile {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		padding: 7px 4px 6px;
		min-width: 0;
		background: transparent;
		border: none;
		border-radius: 10px;
		cursor: pointer;
	}
	/* The selected state in the rows bleeds sideways; a tile stays inside its cell. */
	.tile.row-selected { margin: 0; padding: 7px 4px 6px; border-top-color: transparent; }
	/* 64 is the locked crafting box size; the tile ground and 4 px inset as the hero picture. */
	.tile-thumb {
		display: block;
		border: 1px solid var(--thumb-border);
		width: 64px;
		height: 64px;
		flex: none;
		border-radius: 13px;
		background: var(--overlay-chip);
		padding: 4px;
		overflow: hidden;
	}
	.tile.row-selected .tile-thumb { border-color: var(--gold-ink); }
	.tile-name {
		/* No line clamp: a long name runs to three lines or more, never cut. */
		width: 100%;
		min-height: 2.5em;
		font-size: var(--fs-meta);
		line-height: 1.25;
		text-align: center;
		color: var(--ink);
		/* Break between words only; a word wider than the tile is clipped, never split. */
		overflow-wrap: normal;
		word-break: normal;
		hyphens: none;
	}
	/* Each word is its own box so a word wider than the tile ends in an ellipsis. */
	.tile-word {
		display: inline-block;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: top;
	}
	.tile-badge {
		position: absolute;
		top: 4px;
		right: 4px;
		min-width: 18px;
		padding: 0 5px;
		border-radius: 999px;
		background: var(--card-bg);
		border: 1px solid var(--thumb-border);
		font-size: var(--fs-meta);
		line-height: 1.5;
		text-align: center;
	}
	.tile-star {
		position: absolute;
		top: 3px;
		left: 5px;
		font-size: var(--fs-body);
		line-height: 1;
		color: var(--amber-ink);
	}

	/* A neutral chip: it names a kind of item, it is not an action or a warning. */
	.d-badge {
		display: inline-flex;
		align-items: center;
		margin-left: 5px;
		padding: 0 7px;
		border-radius: 999px;
		background: var(--chip);
		border: 1px solid var(--divider-strong);
		color: var(--ink-muted);
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		vertical-align: 1px;
		white-space: nowrap;
	}
	.ing-note {
		flex: 1 0 100%;
		margin: 0;
		/* Under the name: thumb 38 + gap 11. */
		padding-left: 49px;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
	}
	.logger-info {
		margin: 0;
		font-size: var(--fs-meta);
		line-height: 1.4;
		color: var(--ink-muted);
	}

	/* ── Processing (mockup: docs/mockups/processing): list row, Result block, ways, notes ── */
	.summoned.proc .col-craftable { width: 96px; }
	.row-effect .via { color: var(--ink-muted); font-style: normal; }
	.row-effect .more { color: var(--ink-muted); }
	.fchip .dim { font-weight: var(--fw-meta); color: var(--ink-faint); }
	.res-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.res-row {
		display: flex;
		align-items: center;
		gap: 11px;
		padding: 9px 12px;
		background: var(--row);
		border: 1px solid transparent;
		border-radius: 10px;
		min-width: 0;
	}
	/* A byproduct is shown, never counted: no fill, a dashed edge, the count in quieter ink. */
	.res-by { background: transparent; border: 1px dashed var(--divider-strong); }
	.res-qty {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink);
		white-space: nowrap;
		flex: none;
	}
	.res-by .res-qty { color: var(--ink-muted); }
	.res-row .ing-thumb { display: block; }
	.card-note {
		margin-top: 12px;
		padding: 8px 12px;
		background: var(--row);
		border-radius: 10px;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 12px;
	}
	.card-note .text-action, .way-banner .text-action, .gear-hint .text-action, .ways-more .text-action, .list-notice .text-action, .section-meta .text-action {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.way-banner {
		margin: -4px 0 12px;
		padding: 7px 12px;
		background: var(--gold-selected);
		border-radius: 10px;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--selected-ink);
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 4px 12px;
	}
	.ways-summary { margin: 6px 0 0; font-size: var(--fs-meta); line-height: 1.5; color: var(--ink-muted); }
	.ways-list { display: flex; flex-direction: column; gap: 4px; margin-top: 9px; }
	.ways-sub { margin: 10px 0 2px; display: flex; align-items: baseline; justify-content: space-between; }
	.ways-more { margin-top: 8px; }
	.way-row {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 7px 10px 7px 8px;
		border-radius: 10px;
		background: transparent;
		border: 1px solid var(--divider);
		text-align: left;
		cursor: pointer;
	}
	.way-row:hover { background: var(--row); }
	.way-row.is-shown { background: var(--gold-selected); border-color: transparent; box-shadow: inset 3px 0 0 0 var(--gold-ink); }
	/* 36 is the locked way-row size (the same as the queue rows). */
	.way-thumb {
		display: block;
		border: 1px solid var(--thumb-border);
		width: 36px;
		height: 36px;
		flex: none;
		border-radius: 9px;
		background: var(--overlay-chip);
		padding: 3px;
		overflow: hidden;
	}
	.way-text { flex: 1; min-width: 0; }
	.way-name { display: block; font-size: var(--fs-body); font-weight: var(--fw-body); line-height: 1.3; color: var(--ink); overflow-wrap: break-word; }
	.way-name .amt { font: var(--fw-title) 13px 'IBM Plex Mono', monospace; color: var(--ink-mid); }
	.way-sub { display: block; font-size: var(--fs-meta); line-height: 1.4; color: var(--ink-faint); margin-top: 1px; }
	.way-badge { margin-left: 0; margin-right: 6px; }
	.way-side { flex: none; text-align: right; display: flex; flex-direction: column; align-items: flex-end; gap: 1px; }
	.way-yield { font: var(--fw-title) var(--fs-body)/1.3 'IBM Plex Mono', monospace; color: var(--ink); }
	.way-can { font-size: var(--fs-meta); line-height: 1.3; color: var(--ink-faint); white-space: nowrap; }
	.way-can b { font: var(--fw-title) var(--fs-meta) 'IBM Plex Mono', monospace; color: var(--ink); }
	.way-chev { margin: 0; color: var(--ink-faint); }
	.gear-hint {
		margin: 9px 0 0;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 3px 10px;
	}
	.list-notice {
		margin: 8px 0 0;
		padding: 7px 10px;
		border-radius: 9px;
		background: var(--row);
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
		display: flex;
		flex-wrap: wrap;
		gap: 2px 10px;
		align-items: baseline;
	}
	.list-empty .acts { margin-top: 7px; display: flex; flex-wrap: wrap; gap: 6px 16px; }
	.list-empty .acts .text-action { margin-top: 0; }

	/* ── Narrow column (default window at XL text, or the minimum window) ── */
	@container crafting (max-width: 460px) {
		/* Title + stat share one row; the sub-tabs get the full width below,
		   so Planner is never pushed off the edge. */
		.page-head {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
		}
		.screen .page-head { padding: 7px 8px; }
		.head-text { flex: none; }
		/* Safety net only: if the tab row still cannot fit it scrolls inside
		   itself instead of widening the page. */
		.head-tabs { overflow-x: auto; padding: 3px; margin: -3px; }
		/* Keep all six icons together inside the padded header at minimum width. */
		.head-tabs :global(.subtabs-row.fit-tight .subtab) { padding-inline: 4px; }

		/* Filter pills drop under the input, aligned with its text. */
		.search-field { flex-wrap: wrap; row-gap: 8px; }
		.search-filters { flex: 1 1 100%; padding-left: 23px; }

		/* Results: the two number columns stack into one so names keep room. */
		.summoned { padding: 11px 12px; }
		.list-row { gap: 10px; }
		.row-nums {
			flex-direction: column;
			align-items: flex-end;
			gap: 1px;
		}
		.col-craftable,
		.col-used,
		.col-profit { width: auto; }
		.list-row .row-num-faint { font-size: var(--fs-meta); line-height: var(--lh-meta); }

		/* Hero: the action group takes its own row under the title. */
		.hero-actions { flex: 1 1 100%; }
		.hero-text { flex-basis: 12ch; }
		.hero-sub { white-space: normal; }

		/* Used-in chips and the mastery block stack. */
		.band { flex-direction: column; gap: 14px; }
		.mastery-col { flex: none; }

		/* Processing: the can-process count stacks over the used-in count; a way row's yield and count
		   drop under its text, so the inputs keep the width. */
		.summoned.proc .col-craftable { width: auto; }
		.way-row { flex-wrap: wrap; align-items: flex-start; row-gap: 3px; }
		.way-text { flex: 1 1 0; }
		.way-side { order: 4; flex: 1 0 100%; flex-direction: row; align-items: baseline; gap: 10px; padding-left: 46px; }

		/* Queue row: the name gets the full width (it may run to three lines); the
		   quantity and the time sit under it, beside the picture. */
		.queue-row {
			display: grid;
			grid-template-columns: 36px auto minmax(0, 1fr) 20px;
			grid-template-areas: "t n n r" "t q e e";
			align-items: start;
			column-gap: 8px;
			row-gap: 2px;
		}
		.q-thumb { grid-area: t; }
		.q-name { grid-area: n; }
		.q-remove { grid-area: r; }
		.q-qty { grid-area: q; width: auto; text-align: left; }
		.q-qty :global(.qty-input) { text-align: left; }
		.q-eta { grid-area: e; width: auto; text-align: left; }
	}

	@container crafting (max-width: 330px) {
		.detail-card { padding: 13px; }
		.search-field { padding: 8px 10px; }
		.search-filters { padding-left: 0; }
		.ing-row { padding: 8px 10px; gap: 8px; }
		.ing-main { gap: 8px; }
		/* Thumb 38 + the tight gap 8. */
		.ing-alts, .ing-note { padding-left: 46px; }
		/* Sort and Refresh prices keep one line in Spanish with Bold on. */
		.filter-row { padding-left: 0; column-gap: 4px; }
		.filter-row .fchip, .filter-row .tag-pill { padding-inline: 8px; }
		.res-row { padding: 8px 10px; gap: 8px; }
		.queued-card { padding: 12px 12px; }
		.queue-row { column-gap: 8px; }
	}
</style>
