<script lang="ts">
	import type { Recipe, RecipeCategory } from "$lib/models";
	import type { PlannerNode, CraftingStep, PlannedSubstitute } from "$lib/models/planner";
	import {
		allRecipesStore,
		recipeIndexStore,
		plannerPlansStore,
		activePlanIdStore,
		activePlanStore,
		inventoryAwareStore,
		includeProcessingStore,
		plannerViewStore,
		plannerExpandedNodesStore,
		plannerRecipeSearchStore,
		plannerTreeStore,
		shoppingListStore,
		craftingStepsStore,
		navigateToRecipeStore,
		createPlan,
		deletePlan,
		setActivePlan,
		setGoalQuantity,
		toggleStep,
		setExpandedSet,
		toggleExpanded,
		catalogsStore,
		type PlannerView,
	} from "$lib/stores";
	import { inventoryStore, setInventoryQuantity } from "$lib/stores/inventory";
	import { getHeldQuantity, inventoryKey } from "$lib/services/inventory-keys";
	import { findRecipeById, sameNameDifferences } from "$lib/services/recipe-index";
	import { holdOrder } from "$lib/services/held-order";
	import { goalListKey, goalListTyped, rankGoalRecipes, type GoalListState } from "$lib/services/goal-search";
	import { itemPanelStore, openItemPanel, ensureItemIndex } from "$lib/stores/item-info";
	import ItemIcon from "./ItemIcon.svelte";
	import { Button, SubTabs, QuantityInput } from "$lib/components/ui";
	import { createArmConfirm } from "$lib/utils/arm-confirm";
	import { formatQuantity, formatSignedQuantity } from "$lib/utils/quantity-format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { m } from "$lib/paraglide/messages";
	import { processingMethodLabel } from "$lib/utils/processing-labels";
	import { categoryIconPath } from "$lib/utils/category-icon";

	// The icons resolve through the item index (gathering, grinding, hunting too).
	$effect(() => {
		void $catalogsStore;
		void ensureItemIndex();
	});

	// Display names (capitalised), never the raw category id.
	function categoryName(cat: string): string {
		if (cat === "cooking") return m.log_filter_cooking();
		if (cat === "alchemy") return m.log_filter_alchemy();
		if (cat === "furniture") return m.log_filter_furniture();
		if (cat === "processing") return m.log_filter_processing();
		return m.log_filter_draughts();
	}

	/** "3 crafts" / "1 craft": the processing actions to run (whole actions, rounded up). */
	function craftCount(n: number): string {
		return n === 1 ? m.crafting_planner_craft_count_one() : m.crafting_planner_craft_count({ count: formatQuantity(n, getCurrentLocale()) });
	}

	/** "Heating · 30 crafts": the method under a processing row, with the actions to run. */
	function methodLine(method: string | undefined, crafts: number | undefined): string {
		return [processingMethodLabel(method), crafts !== undefined ? craftCount(crafts) : ""].filter(Boolean).join(" · ");
	}

	const categoryIcon = categoryIconPath;

	// ── Local UI State (truly per-render — not worth persisting across tabs) ──
	let showRecipeDropdown = $state(false);
	let creatingPlan = $state(false);
	let recipeHighlightIndex = $state(0);
	let recipeDropdownEl: HTMLDivElement | null = $state(null);

	// ── Derived expansion set for the active plan ──
	const expandedNodes = $derived(
		new Set($plannerExpandedNodesStore[$activePlanIdStore ?? ""] ?? []),
	);

	// ── Recipe search filter (min 2 chars) ──
	const goalNameCache = $derived.by(() => {
		void $catalogsStore;
		return new Map<string, string>();
	});
	function goalNameOf(category: string, itemId: string): string {
		const key = `${category}\u0000${itemId}`;
		let name = goalNameCache.get(key);
		if (name === undefined) {
			name = $catalogsStore.get(category)?.itemFor(itemId)?.name ?? itemId;
			goalNameCache.set(key, name);
		}
		return name;
	}
	// Same rule as Crafting search (name, tag, effect, ingredient, alternative), ranked because the
	// list is cut at 15. Names are resolved per category and cached until the catalogs change.
	const filteredGoalRecipes = $derived(
		$plannerRecipeSearchStore.trim().length >= 2
			? rankGoalRecipes($allRecipesStore, $plannerRecipeSearchStore, goalNameOf, 15)
			: [],
	);
	const goalListVisible = $derived(showRecipeDropdown && filteredGoalRecipes.length > 0);

	// Two recipes for one item have one name: the row says which ingredient each one uses.
	const sameName = $derived(sameNameDifferences($allRecipesStore.filter((r) => r.category !== "furniture").map((r) => r.recipe)));

	// Keep the keyboard highlight in bounds + scroll into view
	$effect(() => {
		const len = filteredGoalRecipes.length;
		if (recipeHighlightIndex >= len) recipeHighlightIndex = 0;
	});

	$effect(() => {
		const idx = recipeHighlightIndex;
		const dropdown = recipeDropdownEl;
		if (!goalListVisible || !dropdown) return;
		const frame = requestAnimationFrame(() => {
			const el = dropdown.querySelector(`[data-idx="${idx}"]`);
			el?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	});

	// Rows take the highlight on mousemove, not mouseenter: a list that changes under a resting mouse fires
	// mouseenter, and Enter would then pick the row under the mouse.
	function setGoalList(s: GoalListState) {
		showRecipeDropdown = s.open;
		recipeHighlightIndex = s.index;
	}

	function handleGoalSearchKeyDown(e: KeyboardEvent) {
		const hit = goalListKey({ open: showRecipeDropdown, index: recipeHighlightIndex }, e.key, filteredGoalRecipes.length, e);
		if (!hit) return;
		e.preventDefault();
		setGoalList(hit.state);
		const match = hit.pick === undefined ? undefined : filteredGoalRecipes[hit.pick];
		if (match) handleSelectGoal(match.recipe, match.category);
	}

	// ── Tree flattening for rendering ──
	interface TreeRow {
		node: PlannerNode;
		depth: number;
	}

	const treeRows = $derived.by(() => {
		const tree = $plannerTreeStore;
		if (!tree) return [];
		const rows: TreeRow[] = [];
		function flatten(node: PlannerNode, depth: number) {
			rows.push({ node, depth });
			if (node.children.length > 0 && expandedNodes.has(node.id)) {
				for (const child of node.children) flatten(child, depth + 1);
			}
		}
		flatten(tree, 0);
		return rows;
	});

	// ── Step grouping by depth ──
	interface StepGroup {
		label: string;
		/** null for the final group, which is labelled "Final", not by category */
		category: string | null;
		steps: CraftingStep[];
		/** the key: a group that vanishes while typing must not hand its DOM to the next one */
		depth: number;
	}

	const groupedSteps = $derived.by(() => {
		const steps = $craftingStepsStore;
		if (steps.length === 0) return [];

		const groups: StepGroup[] = [];
		let currentDepth = -1;

		for (const step of steps) {
			if (step.depth !== currentDepth) {
				currentDepth = step.depth;
				groups.push({ label: "", category: null, steps: [step], depth: step.depth });
			} else {
				groups[groups.length - 1].steps.push(step);
			}
		}

		for (let i = 0; i < groups.length; i++) {
			const cat = groups[i].steps[0].category;
			const n = i + 1;
			if (i === groups.length - 1 && groups.length > 1) {
				groups[i].label = m.crafting_planner_step_final({ n });
				continue;
			}
			groups[i].category = cat;
			if (cat === "cooking") {
				groups[i].label = m.crafting_planner_step_cooking({ n });
			} else if (cat === "alchemy") {
				groups[i].label = m.crafting_planner_step_alchemy({ n });
			} else if (cat === "furniture") {
				groups[i].label = m.crafting_planner_step_furniture({ n });
			} else if (cat === "processing") {
				groups[i].label = m.crafting_planner_step_processing({ n });
			} else {
				groups[i].label = m.crafting_planner_step_draughts({ n });
			}
		}

		return groups;
	});

	// ── Progress ──
	const progress = $derived.by(() => {
		const steps = $craftingStepsStore;
		const done = steps.filter((s) => s.completed).length;
		const total = steps.length;
		return {
			done,
			total,
			pct: total > 0 ? Math.round((done / total) * 100) : 0,
		};
	});

	// ── Shopping list stats ──
	const shoppingStats = $derived.by(() => {
		const items = $shoppingListStore;
		const fulfilled = items.filter((i) => i.deficit === 0).length;
		return { total: items.length, fulfilled };
	});

	// ── Handlers ──
	function handleSelectGoal(recipe: Recipe, category: RecipeCategory) {
		createPlan(recipe.id, recipe.name, category, 1);
		plannerRecipeSearchStore.set("");
		showRecipeDropdown = false;
		creatingPlan = false;
	}

	function handleNewPlan() {
		creatingPlan = true;
		plannerRecipeSearchStore.set("");
	}

	function handleCancelNew() {
		creatingPlan = false;
		plannerRecipeSearchStore.set("");
		showRecipeDropdown = false;
	}

	// ── Delete: inline arm-to-confirm (same behaviour as Loot Logs) ──
	// First click arms ("Delete plan?"); a second click within 3 s deletes.
	// Disarms on timeout, on blur, or when the active plan changes.
	let confirmingDeleteId = $state<string | null>(null);
	const deleteArm = createArmConfirm((id) => (confirmingDeleteId = id));

	function disarmDelete() {
		deleteArm.disarm();
	}

	function handleDelete() {
		const plan = $activePlanStore;
		if (!plan) return;
		if (deleteArm.press(plan.id)) deletePlan(plan.id);
	}

	$effect(() => {
		// Switching plans (or leaving the planner) never leaves a delete armed.
		if (confirmingDeleteId !== null && confirmingDeleteId !== $activePlanIdStore) disarmDelete();
	});
	$effect(() => () => disarmDelete());

	function toggleNodeExpand(nodeId: string) {
		toggleExpanded($activePlanIdStore, nodeId);
	}

	function expandAll() {
		const tree = $plannerTreeStore;
		if (!tree) return;
		const ids = new Set<string>();
		function collect(node: PlannerNode) {
			if (node.isRecipe && node.children.length > 0) ids.add(node.id);
			for (const child of node.children) collect(child);
		}
		collect(tree);
		setExpandedSet($activePlanIdStore, ids);
	}

	function collapseAll() {
		setExpandedSet($activePlanIdStore, new Set());
	}

	function handleJumpToCraft(step: CraftingStep) {
		// The index holds processing recipes under their own ids too (the Processing tab opens them).
		const entry = findRecipeById(step.recipeId, $recipeIndexStore, $catalogsStore);
		if (entry) {
			navigateToRecipeStore.set({
				recipe: entry.recipe,
				category: entry.category,
			});
		}
	}

	// `item` is the row's stockName: the box writes to the stock it shows.
	function updateHaveQty(item: string, value: string) {
		const qty = parseInt(value, 10);
		if (!isNaN(qty) && qty >= 0) setInventoryQuantity(item, qty);
	}
	/** A key press in a Have box: an emptied box waits (it is 0 only once the box is left), so a half-typed edit never zeroes the stock. */
	function typedHave(item: string, digits: string) {
		if (digits !== "") updateHaveQty(item, digits);
	}
	/** The box was left: empty means 0. */
	function committedHave(item: string, digits: string) {
		updateHaveQty(item, digits || "0");
	}

	// The shopping list sorts by what is missing: a typed digit would move the row and drop the focus,
	// so its order is held from the moment a Have box takes the focus until the focus leaves the list.
	let heldShopOrder = $state<string[] | null>(null);
	const shopItems = $derived(holdOrder($shoppingListStore, heldShopOrder, (i) => i.itemId));
	function isHaveBox(el: EventTarget | null): boolean {
		return el instanceof HTMLElement && el.dataset.haveBox === "shop";
	}
	function holdShopOrder(e: FocusEvent) {
		if (isHaveBox(e.target) && heldShopOrder === null) heldShopOrder = $shoppingListStore.map((i) => i.itemId);
	}
	function releaseShopOrder(e: FocusEvent) {
		// Anything inside the list keeps the order as it was seen: Tab passes the next row's name button
		// before it reaches that row's Have box.
		if (e.relatedTarget instanceof Node && (e.currentTarget as HTMLElement).contains(e.relatedTarget)) return;
		heldShopOrder = null;
	}

	/** Width of a quantity box for a formatted number: never below the old fixed width. */
	function qtyBoxWidth(value: number, minPx: number): string {
		const len = formatQuantity(value, getCurrentLocale()).length;
		return `max(${minPx}px, calc(${len}ch + 14px))`;
	}

	/** Have column width shared by header and rows, so the columns stay aligned. */
	const treeHaveWidth = $derived(
		qtyBoxWidth(Math.max(0, ...treeRows.map((r) => Number(r.node.inventoryQuantity) || 0)), 48),
	);
	const shopHaveWidth = $derived(
		qtyBoxWidth(Math.max(0, ...$shoppingListStore.map((i) => Number(i.inventoryQuantity) || 0)), 56),
	);

	const fq = (n: number | string) => formatQuantity(n, getCurrentLocale());
	const fs = (n: number) => formatSignedQuantity(n, getCurrentLocale());

	/** Shared width for a read-only number column, from its longest formatted value. */
	function numColWidth(texts: string[]): string {
		// Digits count a full ch; separators and the minus sign are narrow.
		const len = Math.max(0, ...texts.map((t) => t.replace(/\D/g, "").length + (t.replace(/\d/g, "").length) * 0.4));
		return `max(44px, calc(${len.toFixed(1)}ch + 4px))`;
	}
	const treeNeedWidth = $derived(numColWidth(treeRows.map((r) => fq(r.node.quantityNeeded))));
	const treeDeficitWidth = $derived(numColWidth(treeRows.map((r) => fs(-r.node.deficit))));
	const shopNeedWidth = $derived(numColWidth($shoppingListStore.map((i) => fq(i.quantityNeeded))));
	const shopDeficitWidth = $derived(numColWidth($shoppingListStore.map((i) => fs(-i.deficit))));

	function statusColor(deficit: number, needed: number): string {
		if (needed === 0) return "text-muted-foreground";
		if (deficit === 0) return "text-[color:var(--live-ink)]";
		if (deficit < needed) return "text-[color:var(--amber-ink)]";
		return "text-[color:var(--rust-ink)]";
	}

	const viewTabs = $derived([
		{ id: "tree", label: m.crafting_planner_view_tree() },
		{ id: "shopping", label: m.crafting_planner_view_shopping() },
		{ id: "steps", label: m.crafting_planner_view_steps() },
	]);
</script>

{#snippet fromStock(items: PlannedSubstitute[] | undefined)}
	{#if items?.length}
		<span class="plan-substitutes text-fs-meta">
			{m.crafting_planner_substitutes({ items: items.map((item) => item.name + " ×" + fq(item.quantity)).join(" · ") })}
		</span>
	{/if}
{/snippet}

<div class="planner flex flex-col h-full min-h-0 gap-2">
	<!-- ═══ Plan Selector Row ═══ -->
	<div class="plan-bar">
		{#if $plannerPlansStore.length > 0 && !creatingPlan}
			<select
				value={$activePlanIdStore ?? ""}
				onchange={(e) => setActivePlan(e.currentTarget.value || null)}
				aria-label={m.crafting_planner_select_plan()}
				class="plan-select bg-input text-foreground border border-border rounded px-2 py-1 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
			>
				<option value="">{m.crafting_planner_select_plan()}</option>
				{#each $plannerPlansStore as plan (plan.id)}
					<option value={plan.id}>
						{fq(plan.goalQuantity)}× {plan.goalRecipeName} · {categoryName(plan.goalCategory)}
					</option>
				{/each}
			</select>
		{/if}

		{#if creatingPlan}
			<Button variant="secondary" size="sm" onclick={handleCancelNew}>
				{m.crafting_planner_cancel()}
			</Button>
		{:else}
			<Button variant="primary" size="sm" class="whitespace-nowrap" onclick={handleNewPlan}>
				{m.crafting_planner_new_plan()}
			</Button>
		{/if}

		{#if $activePlanStore && !creatingPlan}
			{@const armed = confirmingDeleteId === $activePlanStore.id}
			<Button
				variant="danger"
				size="sm"
				class="whitespace-nowrap {armed ? 'delete-armed' : ''}"
				onclick={handleDelete}
				onblur={disarmDelete}
				title={m.crafting_planner_delete()}
				aria-label={armed ? m.crafting_planner_delete_confirm() : m.crafting_planner_delete()}
			>
				{#if armed}
					{m.crafting_planner_delete_confirm()}
				{:else}
					<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
						<path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
					</svg>
				{/if}
			</Button>
		{/if}
	</div>

	<!-- ═══ New Plan: Recipe Search ═══ -->
	{#if creatingPlan}
		<div class="relative" onfocusout={(e) => {
			if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) showRecipeDropdown = false;
		}}>
			<label for="goal-search" class="text-fs-meta font-bold text-muted-foreground">
				{m.crafting_planner_search_label()}
			</label>
			<input
				id="goal-search"
				type="text"
				bind:value={$plannerRecipeSearchStore}
				onfocus={() => (showRecipeDropdown = true)}
				oninput={() => setGoalList(goalListTyped())}
				onkeydown={handleGoalSearchKeyDown}
				data-app-search
				placeholder={m.crafting_planner_search_placeholder()}
				role="combobox"
				aria-expanded={goalListVisible}
				aria-autocomplete="list"
				aria-controls={goalListVisible ? "goal-search-listbox" : undefined}
				aria-activedescendant={goalListVisible ? `goal-match-${recipeHighlightIndex}` : undefined}
				class="w-full bg-input text-foreground border border-border rounded px-2 py-1 text-fs-body focus:outline-hidden focus:ring-1 focus:ring-primary"
			/>

			{#if goalListVisible}
				<div
					bind:this={recipeDropdownEl}
					id="goal-search-listbox"
					role="listbox"
					tabindex="-1"
					class="absolute z-50 w-full mt-1 paper-dropdown rounded max-h-[200px] overflow-auto"
				>
					{#each filteredGoalRecipes as { recipe, category, via }, i (recipe.id)}
						{@const uses = via ?? sameName.get(recipe.id) ?? null}
						<button
							type="button"
							id="goal-match-{i}"
							role="option"
							tabindex="-1"
							aria-selected={i === recipeHighlightIndex}
							data-idx={i}
							onmousedown={(e) => { if (e.button === 0) e.preventDefault(); }}
							onclick={() => handleSelectGoal(recipe, category)}
							onmousemove={() => (recipeHighlightIndex = i)}
							class="w-full flex items-center gap-2 px-2 py-1.5 text-left transition-colors border-b border-border last:border-b-0 {i === recipeHighlightIndex ? 'bg-primary/20 text-foreground' : 'hover:bg-secondary'}"
						>
							<div
								class="w-7 h-7 border border-muted rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center"
							>
								<ItemIcon name={recipe.name} fallback={recipe.image} />
							</div>
							<span class="flex-1 min-w-0 flex flex-col">
								<span class="text-fs-body truncate">{recipe.name}</span>
								{#if uses !== null}
									<span class="goal-uses truncate">{m.crafting_match_uses({ name: uses })}</span>
								{/if}
							</span>
							<span class="cat-label text-fs-meta text-muted-foreground">
								<img src={categoryIcon(category)} alt="" class="cat-icon" />
								<span class="cat-name">{categoryName(category)}</span>
							</span>
						</button>
					{/each}
				</div>
			{/if}

			{#if $plannerRecipeSearchStore.trim().length >= 2 && filteredGoalRecipes.length === 0}
				<p class="text-fs-meta text-muted-foreground mt-1">{m.crafting_planner_no_results()}</p>
			{/if}
		</div>
	{/if}

	<!-- ═══ Active Plan Content ═══ -->
	{#if $activePlanStore && !creatingPlan}
		{@const plan = $activePlanStore}

		<!-- Goal Info Row -->
		<div class="goal-row paper-card rounded">
			<button
				type="button"
				class="item-trigger gold-frame w-8 h-8 border border-primary rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center {$itemPanelStore?.originKey === inventoryKey(plan.goalRecipeName) ? 'is-open' : ''}"
				onclick={(e) => openItemPanel(plan.goalRecipeName, e.currentTarget)}
				aria-label={m.item_panel_open({ name: plan.goalRecipeName })}
				aria-expanded={$itemPanelStore?.originKey === inventoryKey(plan.goalRecipeName) ? "true" : undefined}
			>
				<ItemIcon name={plan.goalRecipeName} fallback={$plannerTreeStore?.image} />
			</button>

			<div class="goal-text">
				<p class="goal-name text-fs-body font-bold text-foreground">
					{plan.goalRecipeName}
				</p>
				<p class="cat-label text-fs-meta text-muted-foreground">
					<img src={categoryIcon(plan.goalCategory)} alt="" class="cat-icon" />
					<span class="cat-name">{categoryName(plan.goalCategory)}</span>
				</p>
			</div>

			<div class="goal-controls">
			<!-- Quantity Input -->
			<div class="flex items-center gap-1">
				<label for="plan-goal-qty" class="text-fs-meta text-muted-foreground">{m.crafting_planner_qty()}</label>
				<QuantityInput
					id="plan-goal-qty"
					value={plan.goalQuantity}
					oninput={(digits) => {
						const val = parseInt(digits, 10);
						if (!isNaN(val) && val >= 1) setGoalQuantity(val);
					}}
					style="width:{qtyBoxWidth(plan.goalQuantity, 40)};"
					class="bg-input text-foreground border border-border rounded px-1 py-0.5 text-fs-body text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
				/>
			</div>

			<!-- Inventory Toggle -->
			<button
				onclick={() => inventoryAwareStore.update((v) => !v)}
				aria-pressed={$inventoryAwareStore}
				class="px-1.5 py-0.5 text-fs-body rounded border transition-colors whitespace-nowrap {$inventoryAwareStore
					? 'border-primary text-primary bg-primary/10'
					: 'border-border text-muted-foreground bg-secondary'}"
				title={$inventoryAwareStore
					? m.crafting_planner_inv_aware_on()
					: m.crafting_planner_inv_aware_off()}
			>
				{$inventoryAwareStore ? m.crafting_planner_still_needed() : m.crafting_planner_total()}
			</button>

			<!-- Include processing: processed materials break down into raw ones (on by default) -->
			<button
				type="button"
				onclick={() => includeProcessingStore.update((v) => !v)}
				aria-pressed={$includeProcessingStore}
				class="px-1.5 py-0.5 text-fs-body rounded border transition-colors whitespace-nowrap {$includeProcessingStore
					? 'border-primary text-primary bg-primary/10'
					: 'border-border text-muted-foreground bg-secondary'}"
				title={$includeProcessingStore
					? m.crafting_planner_include_processing_on()
					: m.crafting_planner_include_processing_off()}
			>
				{m.crafting_planner_include_processing()}
			</button>
			</div>
		</div>

		<!-- View switch: the shared segmented control, not three primary buttons -->
		<div class="view-bar" role="group" aria-label={m.crafting_planner_views_label()}>
			<SubTabs
				tabs={viewTabs}
				active={$plannerViewStore}
				onSelect={(id) => plannerViewStore.set(id as PlannerView)}
			/>
		</div>

		<!-- ═══ Tree View ═══ -->
		{#if $plannerViewStore === "tree"}
			{#if $plannerTreeStore}
				<!-- Expand/Collapse Controls -->
				<div class="section-bar">
					<p class="text-fs-meta font-bold text-muted-foreground min-w-0">
						{m.crafting_planner_tree_header({ qty: fq(plan.goalQuantity), name: plan.goalRecipeName })}
					</p>
					<div class="flex gap-1.5 flex-none">
						<Button variant="ghost" size="sm" onclick={expandAll}>
							{m.crafting_planner_expand_all()}
						</Button>
						<Button variant="ghost" size="sm" onclick={collapseAll}>
							{m.crafting_planner_collapse_all()}
						</Button>
					</div>
				</div>

				<!-- Column Headers -->
				<div class="list-cols flex items-center text-fs-meta text-muted-foreground px-1">
					<span class="flex-1 min-w-0 truncate">{m.crafting_planner_col_recipe()}</span>
					<span class="col-num text-right" style="min-width:{treeNeedWidth};">{m.crafting_planner_col_need()}</span>
					<span class="col-num text-center" style="min-width:{treeHaveWidth};">{m.crafting_planner_col_have()}</span>
					<span class="col-num text-right" style="min-width:{treeDeficitWidth};">{m.crafting_planner_col_deficit()}</span>
				</div>

				<!-- Tree Rows -->
				<div class="plan-scroll space-y-0 flex-1 min-h-[200px] overflow-auto">
					{#each treeRows as { node, depth }, i (i)}
						<div
							class="tree-row flex items-center gap-1 py-0.5 px-1 hover:bg-secondary/50 rounded transition-colors"
							style="--depth: {depth}"
						>
							<!-- Expand/Collapse chevron (drawn, rotates when open) -->
							{#if node.isRecipe && node.children.length > 0}
								{@const open = expandedNodes.has(node.id)}
								<button
									type="button"
									onclick={() => toggleNodeExpand(node.id)}
									class="tree-toggle {open ? 'tree-open' : ''}"
									aria-expanded={open}
									aria-label={open ? m.crafting_planner_collapse_row({ name: node.name }) : m.crafting_planner_expand_row({ name: node.name })}
								>
									<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<path d="M1 1l4 4-4 4" />
									</svg>
								</button>
							{:else}
								<span class="tree-toggle-spacer" aria-hidden="true"></span>
							{/if}

							<!-- Image -->
							<button
								type="button"
								class="item-trigger gold-frame w-6 h-6 border border-muted rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center {$itemPanelStore?.originKey === inventoryKey(node.name) ? 'is-open' : ''}"
								onclick={(e) => openItemPanel(node.name, e.currentTarget)}
								aria-label={m.item_panel_open({ name: node.name })}
								aria-expanded={$itemPanelStore?.originKey === inventoryKey(node.name) ? "true" : undefined}
							>
								<ItemIcon name={node.name} fallback={node.image} />
							</button>

							<!-- Name -->
							<span
								title={node.name}
								class="tree-name flex-1 min-w-0 text-fs-body {node.isRecipe
									? 'font-medium'
									: 'text-muted-foreground'}"
							>
								{node.name}
								{#if node.quantityPerCraft > 1 && depth > 0}
									<span class="text-fs-meta text-muted-foreground">
										×{fq(node.quantityPerCraft)}
									</span>
								{/if}
								{@render fromStock(node.substitutes)}
								{#if node.method}
									<span class="tree-method text-fs-meta text-muted-foreground">{methodLine(node.method, node.crafts)}</span>
								{/if}
							</span>

							<!-- Stats (own line under the name in a narrow window) -->
							<div class="tree-nums">
							<span class="col-num text-right text-fs-meta text-muted-foreground" style="min-width:{treeNeedWidth};">
								{fq(node.quantityNeeded)}
							</span>
							<!-- svelte-ignore a11y_click_events_have_key_events -->
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<span class="col-num" style="min-width:{treeHaveWidth};" onclick={(e) => e.stopPropagation()}>
								<QuantityInput
									value={node.inventoryQuantity}
									aria-label="{m.crafting_planner_col_have()}: {node.name}"
									oninput={(digits) => typedHave(node.stockName, digits)}
									oncommit={(digits) => committedHave(node.stockName, digits)}
									class="w-full bg-input text-foreground border border-border rounded px-1 py-0 text-fs-body text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner"
								/>
							</span>
							<span
								style="min-width:{treeDeficitWidth};"
								class="col-num text-right text-fs-body font-bold {statusColor(
									node.deficit,
									node.quantityNeeded,
								)}"
							>
								{#if node.quantityNeeded === 0}
									—
								{:else if node.deficit === 0}
									✓
								{:else}
									{fs(-node.deficit)}
								{/if}
							</span>
							</div>
						</div>
					{/each}
				</div>
			{:else}
				<div class="text-center py-4 text-muted-foreground">
					<p class="text-fs-body">{m.crafting_planner_could_not_resolve({ name: plan.goalRecipeName })}</p>
				</div>
			{/if}

		<!-- ═══ Shopping List View ═══ -->
		{:else if $plannerViewStore === "shopping"}
			<div class="section-bar">
				<p class="text-fs-meta font-bold text-muted-foreground min-w-0">
					{m.crafting_planner_shopping_header({ qty: fq(plan.goalQuantity), name: plan.goalRecipeName })}
				</p>
				<p class="text-fs-meta text-muted-foreground">
					{m.crafting_planner_ready({ fulfilled: fq(shoppingStats.fulfilled), total: fq(shoppingStats.total) })}
				</p>
			</div>

			<!-- Column Headers -->
			<div class="list-cols flex items-center text-fs-meta text-muted-foreground px-1">
				<span class="flex-1 min-w-0 truncate">{m.crafting_planner_col_material()}</span>
				<span class="col-num text-right" style="min-width:{shopNeedWidth};">{m.crafting_planner_col_need()}</span>
				<span class="col-num-wide text-center" style="width:{shopHaveWidth};">{m.crafting_planner_col_have()}</span>
				<span class="col-num text-right" style="min-width:{shopDeficitWidth};">{m.crafting_planner_col_deficit()}</span>
			</div>

			<!-- Shopping Items -->
			<div class="plan-scroll space-y-0 flex-1 min-h-[200px] overflow-auto" onfocusin={holdShopOrder} onfocusout={releaseShopOrder} role="presentation">
				{#each shopItems as item (item.itemId)}
					{@const fulfilled = item.deficit === 0}
					<div
						class="shop-row flex items-center gap-1 py-0.5 px-1 rounded transition-colors {fulfilled
							? ''
							: 'hover:bg-secondary/50'}"
					>
						<!-- Image -->
						<button
							type="button"
							class="item-trigger gold-frame w-7 h-7 border border-muted rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center {$itemPanelStore?.originKey === inventoryKey(item.name) ? 'is-open' : ''}"
							onclick={(e) => openItemPanel(item.name, e.currentTarget)}
							aria-label={m.item_panel_open({ name: item.name })}
							aria-expanded={$itemPanelStore?.originKey === inventoryKey(item.name) ? "true" : undefined}
						>
							<ItemIcon name={item.name} fallback={item.image} />
						</button>

						<!-- Name -->
						<span title={item.name} class="shop-name flex-1 min-w-0 text-fs-body truncate">
							<span class={fulfilled ? "line-through text-muted-foreground" : ""}>{item.name}</span>
							{@render fromStock(item.substitutes)}
						</span>

						<div class="shop-nums">
						<!-- Need -->
						<span class="col-num text-right text-fs-meta text-muted-foreground" style="min-width:{shopNeedWidth};">
							{fq(item.quantityNeeded)}
						</span>

						<!-- Have (editable) -->
						<QuantityInput
							value={item.inventoryQuantity}
							aria-label="{m.crafting_planner_col_have()}: {item.name}"
							oninput={(digits) => typedHave(item.stockName, digits)}
							oncommit={(digits) => committedHave(item.stockName, digits)}
							data-have-box="shop"
							style="width:{shopHaveWidth};flex:none;"
							class="bg-input text-foreground border rounded px-1 py-0.5 text-fs-body text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner {fulfilled
								? 'border-[color:var(--live-dot)]'
								: 'border-border'}"
						/>

						<!-- Deficit -->
						<span
							style="min-width:{shopDeficitWidth};"
							class="col-num text-right text-fs-body font-bold {statusColor(
								item.deficit,
								item.quantityNeeded,
							)}"
						>
							{#if item.deficit === 0}
								✓
							{:else}
								{fs(-item.deficit)}
							{/if}
						</span>
						</div>
					</div>
				{/each}

				{#if $shoppingListStore.length === 0}
					<p class="text-center text-fs-meta text-muted-foreground py-4">
						{m.crafting_planner_no_materials()}
					</p>
				{/if}
			</div>

		<!-- ═══ Steps View ═══ -->
		{:else if $plannerViewStore === "steps"}
			<div class="section-bar">
				<p class="text-fs-meta font-bold text-muted-foreground min-w-0">
					{m.crafting_planner_steps_header({ qty: fq(plan.goalQuantity), name: plan.goalRecipeName })}
				</p>
				<p class="text-fs-meta text-muted-foreground">
					{m.crafting_planner_done({ done: fq(progress.done), total: fq(progress.total) })}
				</p>
			</div>

			<!-- Progress Bar -->
			{#if progress.total > 0}
				<div class="w-full h-1.5 bg-secondary rounded-full overflow-hidden">
					<div
						class="plan-progress h-full rounded-full transition-all duration-300 motion-reduce:transition-none"
						style="width: {progress.pct}%"
					></div>
				</div>
			{/if}

			<!-- Step Groups -->
			<div class="plan-scroll space-y-2 flex-1 min-h-[200px] overflow-auto">
				{#each groupedSteps as group (group.depth)}
					<!-- Group Header -->
					<div class="border-b border-border pb-0.5">
						<p class="cat-label text-fs-body font-bold text-foreground">
							{#if group.category && group.category !== "processing"}<img src={categoryIcon(group.category)} alt="" class="cat-icon" />{/if}
							<span>{group.label}</span>
						</p>
					</div>

					<!-- Steps in Group -->
					{#each group.steps as step (step.recipeId)}
						{@const isCompleted = step.completed}
						<div
							class="step-row flex items-start gap-1.5 py-1 px-1 rounded transition-colors {isCompleted
								? ''
								: 'hover:bg-secondary/50'}"
						>
							<!-- Checkbox -->
							<input
								type="checkbox"
								checked={isCompleted}
								onchange={() => toggleStep(step.recipeId)}
								aria-label={m.crafting_planner_craft_step({ qty: fq(step.quantity), name: step.recipeName })}
								class="w-3.5 h-3.5 mt-0.5 shrink-0 accent-primary cursor-pointer"
							/>

							<!-- Step Content -->
							<div class="flex-1 min-w-0">
								<div class="flex items-center gap-1">
									<!-- Recipe Image -->
									<div
										class="w-7 h-7 border border-muted rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center"
									>
										<ItemIcon name={step.recipeName} fallback={step.image} />
									</div>

									<!-- Recipe Name + Qty -->
									<span
										class="step-title text-fs-body font-medium truncate {isCompleted
											? 'line-through text-muted-foreground'
											: ''}"
									>
										{m.crafting_planner_craft_step({ qty: fq(step.quantity), name: step.recipeName })}
									</span>
								</div>

								{#if step.method}
									<span class="step-method text-fs-meta text-muted-foreground block pl-6">{methodLine(step.method, step.crafts)}</span>
								{/if}

								<!-- Ingredients with inline Have inputs -->
								<div class="mt-0.5 pl-6 space-y-0.5">
									{#each step.ingredients as ing, ingIndex (`${ingIndex}:${ing.itemId}`)}
										{@const invQty = getHeldQuantity(ing.stockName, $inventoryStore)}
										<div class="step-ing flex items-center gap-1 text-fs-meta text-muted-foreground">
											<span class="step-ing-name truncate" title={ing.name}>
												{ing.name} ×{fq(ing.amount)}
												{@render fromStock(ing.substitutes)}
											</span>
											<span class="text-fs-body ml-auto shrink-0">{m.crafting_planner_have_inline()}</span>
											<QuantityInput
												value={invQty}
												aria-label="{m.crafting_planner_col_have()}: {ing.name}"
												oninput={(digits) => typedHave(ing.stockName, digits)}
												oncommit={(digits) => committedHave(ing.stockName, digits)}
												style="width:{qtyBoxWidth(invQty, 40)};"
												class="bg-input text-foreground border border-border rounded px-1 py-0 text-fs-body text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner shrink-0"
											/>
										</div>
									{/each}
								</div>
							</div>

							<!-- Jump to Craft -->
							<button
								type="button"
								onclick={() => handleJumpToCraft(step)}
								class="step-jump"
								title={m.crafting_planner_jump()}
								aria-label={m.crafting_planner_jump()}
							>
								<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
									<path d="M1 1l4 4-4 4" />
								</svg>
							</button>
						</div>
					{/each}
				{/each}

				{#if $craftingStepsStore.length === 0}
					<p class="text-center text-fs-meta text-muted-foreground py-4">
						{m.crafting_planner_no_steps()}
					</p>
				{/if}
			</div>
		{/if}

	<!-- ═══ No Plan / Empty State ═══ -->
	{:else if !creatingPlan}
		<div class="text-center py-8 text-muted-foreground space-y-2">
			<p class="text-fs-body">{m.crafting_planner_empty_title()}</p>
			<p class="text-fs-body">
				{m.crafting_planner_empty_subtitle()}
			</p>
			<Button variant="primary" size="sm" onclick={handleNewPlan}>
				{m.crafting_planner_create_first()}
			</Button>
		</div>
	{/if}
</div>

<style>
	/* Narrow rules answer the planner's own width (shared breakpoints across
	   views: <=460 narrow, <=330 tight). */
	.planner {
		container: planner / inline-size;
		font-variant-numeric: tabular-nums;
	}
	.planner .goal-row {
		background: linear-gradient(110deg, var(--gold-wash), transparent 85%), var(--card-bg);
		border-color: var(--gold-line);
		box-shadow: none;
	}
	.goal-name { overflow-wrap: anywhere; }
	.goal-controls button[aria-pressed="true"] {
		background: var(--gold-selected);
		border-color: var(--gold-ink);
		color: var(--gold-ink);
	}
	.goal-controls button:hover { border-color: var(--gold-ink); }
	.plan-progress { background: var(--gold-ink); }
	.section-bar > p:first-child, .plan-scroll .cat-label, .planner .goal-uses { color: var(--gold-ink); }
	.plan-scroll :is(.tree-row, .shop-row, .step-row) {
		border-bottom: 1px solid var(--hairline);
		padding-block: 4px;
	}
	.plan-scroll :is(.tree-row, .shop-row, .step-row):is(:focus-within, :hover) {
		background: var(--gold-wash);
	}
	.plan-scroll :global(input[data-quantity-input]) {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
	.plan-scroll input[type="checkbox"] {
		accent-color: var(--gold-ink);
	}

	.plan-bar {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.plan-select {
		border-radius: 7px;
		border-color: var(--gold-line);
		flex: 1;
		min-width: 0;
	}
	.plan-bar :global(.delete-armed) {
		background: var(--rust-tint);
	}

	/* Goal row: name block keeps room; quantity + view toggle wrap below it. */
	.goal-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		padding: 6px;
	}
	.goal-text {
		flex: 1 1 12ch;
		min-width: 12ch;
	}
	.goal-controls {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: none;
		flex-wrap: wrap;
		justify-content: flex-end;
		margin-left: auto;
	}

	/* "uses X": the quiet line Crafting search shows when an ingredient made the match. */
	.goal-uses {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-faint);
	}

	/* Painted category icon beside its display name (planner sizes: 24). */
	.cat-label {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
	}
	.cat-icon {
		width: 24px;
		height: 24px;
		object-fit: contain;
		flex: none;
	}
	.cat-name { white-space: nowrap; }

	.view-bar { display: flex; }

	.section-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 2px 8px;
	}

	/* Number columns (Need / Have / Deficit). */
	.col-num { width: 48px; flex: none; }
	.col-num-wide { width: 56px; flex: none; }

	/* The scroll lists keep their right-hand inputs and marks off the
	   scrollbar; the column header row mirrors the same inset. */
	.plan-scroll { padding-right: 8px; }
	.list-cols { padding-right: 18px; }

	.tree-row { padding-left: calc(var(--depth) * 16px + 4px); }
	.tree-toggle {
		width: 16px;
		height: 18px;
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: transparent;
		border: none;
		border-radius: 4px;
		color: var(--ink-muted);
		cursor: pointer;
	}
	.tree-toggle:hover { color: var(--ink); }
	.tree-toggle svg { transition: transform 0.15s ease-out; }
	.tree-open svg { transform: rotate(90deg); }
	.tree-toggle-spacer { width: 16px; flex: none; }

	.step-jump {
		flex: none;
		width: 22px;
		height: 22px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: transparent;
		border: none;
		border-radius: 6px;
		color: var(--gold-ink);
		cursor: pointer;
	}
	.step-jump:hover { background: var(--gold-selected); }

	@media (prefers-reduced-motion: reduce) {
		.tree-toggle svg { transition: none; }
	}

	/* Tree rows: the name keeps one truncated line when wide. */
	.tree-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.plan-substitutes {
		display: block;
		color: var(--gold-ink);
		white-space: normal;
		overflow-wrap: anywhere;
		line-height: 1.3;
	}
	.tree-method { display: block; line-height: 1.2; }
	.tree-nums { display: contents; }

	@container planner (max-width: 460px) {
		/* Narrow: name on its own line (wrapping, never cut), numbers beneath it,
		   right-aligned so they stay under the Need / Have / Deficit headers. */
		.tree-row { flex-wrap: wrap; align-items: flex-start; }
		.tree-name { white-space: normal; overflow: visible; overflow-wrap: anywhere; padding-top: 2px; }
		.tree-nums {
			display: flex;
			align-items: center;
			justify-content: flex-end;
			gap: 4px;
			flex: 1 1 100%;
		}
		.goal-controls { flex: 1 1 100%; justify-content: flex-end; }
	}

	/* Shopping rows: numbers sit in a wrapper that dissolves when wide. */
	.shop-nums { display: contents; }

	@container planner (max-width: 460px) {
		/* Narrow: icon + name on the first line (wrapping, never cut), numbers beneath,
		   right-aligned under the Need / Have / Deficit headers. */
		.shop-row { flex-wrap: wrap; align-items: flex-start; }
		.shop-name { white-space: normal; overflow: visible; overflow-wrap: anywhere; padding-top: 3px; }
		.step-title { white-space: normal; overflow: visible; overflow-wrap: anywhere; }
		.step-ing { flex-wrap: wrap; }
		.step-ing-name { flex: 1 1 100%; white-space: normal; overflow: visible; overflow-wrap: anywhere; }
		.shop-nums {
			display: flex;
			align-items: center;
			justify-content: flex-end;
			gap: 4px;
			flex: 1 1 100%;
		}
	}

	@container planner (max-width: 330px) {
		/* The plan picker keeps its full width; New plan / Delete go under it. */
		.plan-bar { flex-wrap: wrap; row-gap: 6px; }
		.plan-select { flex: 1 1 100%; }
		.col-num { width: 38px; }
		.col-num-wide { width: 46px; }
		.tree-row { padding-left: calc(var(--depth) * 10px + 2px); }
		.plan-scroll { padding-right: 6px; }
		.list-cols { padding-right: 16px; }
	}
</style>
