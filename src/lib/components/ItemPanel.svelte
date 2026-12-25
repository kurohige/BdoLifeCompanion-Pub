<!--
	Item panel (docs/ITEM_DATA_DESIGN.md, "Phase B mockup: approved decisions").

	A modal sheet over the screen column when the main column is narrower than 720 px,
	a 340 px drawer beside the screen when it is wider. Opened from an item's icon
	(`openItemPanel`); closes on Esc, on its close button and on a tab change
	(+page.svelte). Phase B shows only what the app's own data knows: used in,
	can be replaced by, drops at, fished at, and how to obtain. Game text arrives in Phase C.

	Section order is a plain sequence in the markup below ("Crafted at" for furniture,
	W2, goes right after "How to obtain").
-->
<script lang="ts">
	import { tick } from "svelte";
	import ItemIcon from "./ItemIcon.svelte";
	import { m } from "$lib/paraglide/messages";
	import { inventoryStore, catalogsStore } from "$lib/stores";
	import { settingsStore } from "$lib/stores/settings";
	import {
		itemPanelStore,
		itemIndexStore,
		itemDataStore,
		ensureItemData,
		closeItemPanel,
		openItemFromPanel,
		panelBack,
		openRecipeFromPanel,
		openSpotFromPanel,
		openFishFromPanel,
	} from "$lib/stores/item-info";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { gameTextFor, itemMeta } from "$lib/services/item-text";
	import { getHeldQuantity } from "$lib/services/inventory-keys";
	import { ingredientGroupsFor, isDesignItem, isPermitItem, obtainFor, replacementGroupsFor, replacementRowsFor, showDropsFor, usageFor } from "$lib/services/item-usage";
	import { exchangesForFruitOfNature } from "$lib/services/item-hints";
	import { craftedAtRows } from "$lib/services/furniture-filter";
	import { cpText, cpTitle, workshopPlace, workshopTypeFull } from "./furniture-labels";
	import { fishingDataStore, loadFishingData } from "$lib/stores/fishing";
	import { fishZoneRows } from "$lib/services/fishing-zones";
	import { zoneRowChance, zoneRowDetail, zonesText } from "./fishing/fishing-labels";
	import { processingMethodLabel, yieldText } from "$lib/utils/processing-labels";

	let { wide }: { wide: boolean } = $props();

	const COLLAPSED_ROWS = 5;
	// "How to obtain" can list hundreds of processing recipes (Melted Iron Shard has over two hundred):
	// the primary and two more show, the rest sit behind "Show all".
	const PROCESSING_ROWS = 3;

	let expanded = $state(false);
	let processingExpanded = $state(false);
	let closeBtn: HTMLButtonElement | null = $state(null);
	let panelEl: HTMLElement | null = $state(null);
	let bodyEl: HTMLDivElement | null = $state(null);

	const panel = $derived($itemPanelStore);
	const index = $derived($itemIndexStore);
	const usage = $derived(panel ? usageFor(index, panel.name) : null);
	const group = $derived(panel ? (index?.groups.get(panel.key) ?? null) : null);
	const title = $derived(usage?.name ?? "");
	const backName = $derived(panel?.back ? usageFor(index, panel.back.name).name : "");
	const detail = $derived(panel && !panel.back ? panel.detail : undefined);
	const detailId = $derived(panel && detail ? index?.gameIds.get(panel.key) : undefined);
	const hasGameId = $derived(!!panel && !!index && index.ids.has(panel.key));
	// Game text for this item in the current language; null when the language has no text file or no entry.
	const gameText = $derived.by(() => {
		if (!panel || !index || $itemDataStore.locale !== getCurrentLocale()) return null;
		return gameTextFor($itemDataStore.text, index.gameIds.get(panel.key));
	});
	// The meta line (type, weight, tradeable) comes from the facts, only in the language they were loaded for.
	const metaParts = $derived.by(() => {
		if (!panel || !index || $itemDataStore.locale !== getCurrentLocale()) return [];
		const id = index.gameIds.get(panel.key);
		const meta = itemMeta(id === undefined ? null : $itemDataStore.facts[String(id)], getCurrentLocale());
		const parts: string[] = [];
		if (meta.type) parts.push(meta.type);
		if (meta.weight) parts.push(m.item_panel_weight({ weight: meta.weight }));
		if (meta.tradeable !== undefined) parts.push(meta.tradeable ? m.item_panel_tradeable() : m.item_panel_not_tradeable());
		return parts;
	});
	const effectLines = $derived([...(gameText?.effect ?? []), ...(gameText?.notes ?? [])]);
	const obtain = $derived(usage ? obtainFor(usage, gameText?.obtain) : null);
	const ingredientGroupRows = $derived(ingredientGroupsFor(index, usage?.madeBy ?? usage?.processedBy[0]));
	const replacementRows = $derived(usage ? replacementRowsFor(usage.replaceableBy) : []);
	const replacementGroups = $derived(usage ? replacementGroupsFor(index, usage) : []);
	// "Fished at": the fish's zones, best first. Empty when the item is no fish or there is no fishing data.
	const fishId = $derived(panel ? index?.gameIds.get(panel.key) : undefined);
	const fishRows = $derived(
		$fishingDataStore && fishId !== undefined && $fishingDataStore.fishById.has(fishId)
			? fishZoneRows($fishingDataStore.byFish.get(fishId), $fishingDataStore.zones.zones)
			: [],
	);
	// A fish that drops nowhere needs no "not a drop" line under its zones.
	const showDrops = $derived(usage ? showDropsFor(usage) && (usage.dropsAt.length > 0 || fishRows.length === 0) : false);
	const isDesign = $derived(panel ? isDesignItem(index, panel.name) : false);
	const isPermit = $derived(panel ? isPermitItem(index, panel.name) : false);
	// Match the furniture card's requirements and ownership ordering.
	const craftedRows = $derived.by(() => {
		if (!obtain || obtain.kind !== "recipe" || obtain.category !== "furniture") return [];
		const catalog = $catalogsStore.get("furniture");
		const recipe = catalog?.recipes.find((r) => r.id === obtain.recipe.recipeId);
		return catalog && recipe ? craftedAtRows(recipe, catalog.workshops, undefined, $settingsStore.my_workshops ?? {}) : [];
	});
	const usedInRows = $derived(usage ? (expanded ? usage.usedIn : usage.usedIn.slice(0, COLLAPSED_ROWS)) : []);
	const processedRows = $derived(usage ? (processingExpanded ? usage.processedBy : usage.processedBy.slice(0, PROCESSING_ROWS)) : []);

	// A new item starts at the top, collapsed.
	$effect(() => {
		void panel?.key;
		expanded = false;
		processingExpanded = false;
		if (bodyEl) bodyEl.scrollTop = 0;
	});

	// The game text loads on first open, and again when the language changes.
	$effect(() => {
		if (panel) void ensureItemData(getCurrentLocale());
	});

	// So do the fishing files (once a session; nothing happens without a map folder).
	$effect(() => {
		if (hasGameId) void loadFishingData();
	});

	// Opening moves focus to the first control, the close button.
	let wasOpen = false;
	$effect(() => {
		if (panel && !wasOpen) {
			wasOpen = true;
			void tick().then(() => closeBtn?.focus());
		} else if (!panel) {
			wasOpen = false;
		}
	});

	function categoryName(category: string): string {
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
	function usedInTitle(count: number): string {
		return count === 1 ? m.item_panel_used_in_one() : m.item_panel_used_in({ count });
	}
	function inRecipes(count: number): string {
		return count === 1 ? m.item_panel_in_recipes_one() : m.item_panel_in_recipes({ count });
	}
	function held(name: string): number {
		return getHeldQuantity(name, $inventoryStore);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (!panel) return;
		if (e.key === "Escape" && !e.defaultPrevented) {
			e.preventDefault();
			closeItemPanel();
			return;
		}
		// The sheet is modal: Tab stays inside it. The drawer is not; the screen beside it works.
		if (e.key === "Tab" && !wide && panelEl) {
			const focusable = [
				...panelEl.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input, select, [tabindex]:not([tabindex='-1'])"),
			];
			if (focusable.length === 0) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			const active = document.activeElement as HTMLElement | null;
			if (!active || !panelEl.contains(active)) {
				e.preventDefault();
				first.focus();
			} else if (e.shiftKey && active === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && active === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if panel && usage}
	<aside
		bind:this={panelEl}
		class="ip {wide ? 'ip--drawer' : 'ip--sheet'}"
		role={wide ? "complementary" : "dialog"}
		aria-modal={wide ? undefined : "true"}
		aria-labelledby="item-panel-title"
	>
		<header class="ip-head">
			<span class="ip-icon gold-frame"><ItemIcon name={title} fallback={detail?.image} /></span>
			<div class="ip-titles">
				{#if panel.back}
					<button type="button" class="ip-back" onclick={panelBack} aria-label={m.item_panel_back({ name: backName })}>
						<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 1 1 5l4 4" /></svg>
						{backName}
					</button>
				{/if}
				<h2 class="ip-title" id="item-panel-title">{title}</h2>
				{#if detailId}<p class="ip-meta font-mono">ID {detailId}</p>{/if}
				{#if group}
					<p class="ip-meta">{m.item_panel_group_kind()}</p>
				{:else if isDesign}
					<p class="ip-meta">{m.item_panel_kind_design()}</p>
				{:else if metaParts.length > 0}
					<p class="ip-meta">{metaParts.join(" · ")}</p>
				{/if}
			</div>
			<button
				type="button"
				class="ip-close"
				bind:this={closeBtn}
				onclick={() => closeItemPanel()}
				aria-label={m.item_panel_close()}
				title={m.item_panel_close()}
			>
				<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" /></svg>
			</button>
		</header>

		<div class="ip-body" bind:this={bodyEl}>
			{#if detail?.note}<p class="ip-desc">{detail.note}</p>{/if}
			<!-- Description from the game's text; the dashed box when the item has none (or the
			     language has no text file yet). A group is not an item and has none. -->
			{#if !group}
				{#if gameText?.description}
					<p class="ip-desc">{gameText.description}</p>
				{:else}
					<p class="ip-empty">{hasGameId || !index ? m.item_panel_no_description() : m.item_panel_unresolved()}</p>
				{/if}
			{/if}

			{#if effectLines.length > 0}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_effect()}</h3>
					{#each effectLines as line, i (i)}
						<p class="ip-text ip-lines">{line}</p>
					{/each}
				</section>
			{:else if exchangesForFruitOfNature(title)}
				<!-- The English game text says this itself; here for a language without a text file. -->
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_effect()}</h3>
					<p class="ip-text">{m.item_hint_fruit_exchange()}.</p>
				</section>
			{/if}

			{#if group}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_group_members()}<span class="ip-label-meta">{m.item_panel_have()}</span></h3>
					<div class="ip-rows">
						{#each group.members as member (member.key)}
							{@const qty = held(member.name)}
							<button type="button" class="ip-row" onclick={() => openItemFromPanel(member.name)}>
								<span class="ip-thumb"><ItemIcon name={member.name} /></span>
								<span class="ip-row-text"><span class="ip-row-name">{member.name}</span></span>
								<span class="ip-row-held {qty === 0 ? 'zero' : ''}">{qty.toLocaleString()}</span>
							</button>
						{/each}
					</div>
				</section>
			{/if}

			{#if isPermit}
				<!-- The same key as the ingredient row's note, so the two never disagree. -->
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_obtain()}</h3>
					<p class="ip-text">{m.furniture_permit_source()}.</p>
				</section>
			{:else if obtain || gameText?.obtain || usage.processedBy.length > 0}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_obtain()}</h3>
					{#if obtain}
						<p class="ip-text">
							{obtain.kind === "recipe"
								? m.item_panel_obtain_recipe({ category: categoryName(obtain.category) })
								: m.item_panel_obtain_gathered()}
						</p>
						{#if obtain.kind === "recipe" && obtain.recipe.recipeId !== panel.hideRecipeId}
							{@const target = obtain.recipe}
							<button type="button" class="ip-link" onclick={() => openRecipeFromPanel(target)}>
								{m.item_panel_open_recipe()}
								<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
							</button>
						{/if}
					{/if}
					{#if gameText?.obtain}
						<p class="ip-text ip-lines">{gameText.obtain}</p>
					{/if}
					{#if usage.processedBy.length > 0}
						<!-- Each way opens in the Processing tab (owner, 2026-12-14). -->
						<div class="ip-rows">
							{#each processedRows as p (p.recipeId)}
								<button type="button" class="ip-row" onclick={() => openRecipeFromPanel(p)} title={m.item_panel_open_recipe()}>
									<span class="ip-row-text">
										<span class="ip-row-name">{m.item_panel_obtain_processing({ method: processingMethodLabel(p.method) })}</span>
										<span class="ip-row-sub">{m.item_panel_obtain_from({ inputs: p.inputs.map((i) => `${i.name} ×${i.amount}`).join(", ") })}</span>
									</span>
									<span class="ip-row-qty">×{yieldText(p.outputAmount, p.outputAmountMax)}</span>
									<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
								</button>
							{/each}
						</div>
						{#if usage.processedBy.length > PROCESSING_ROWS}
							<button type="button" class="ip-more" aria-expanded={processingExpanded} onclick={() => (processingExpanded = !processingExpanded)}>
								{processingExpanded ? m.item_panel_show_fewer() : m.item_panel_show_all({ count: usage.processedBy.length })}
							</button>
						{/if}
					{/if}
				</section>
			{:else if isDesign}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_obtain()}</h3>
					<p class="ip-empty">{m.item_panel_obtain_design_pending()}</p>
				</section>
			{/if}

			{#if fishId !== undefined && fishRows.length > 0}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_fished_at()}<span class="ip-label-meta">{zonesText(fishRows.length)}</span></h3>
					<div class="ip-rows">
						{#each fishRows.slice(0, COLLAPSED_ROWS) as row (row.zone)}
							<button type="button" class="ip-row" onclick={() => openFishFromPanel(fishId, row.zone)} title={m.item_panel_fished_open()}>
								<span class="ip-row-text">
									<span class="ip-row-name">{row.name}</span>
									<span class="ip-row-sub">{[zoneRowDetail(row), zoneRowChance(row)].filter(Boolean).join(" · ")}</span>
								</span>
								<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
							</button>
						{/each}
					</div>
					{#if fishRows.length > 1}
						<button type="button" class="ip-link" onclick={() => openFishFromPanel(fishId, null)}>
							{m.item_panel_fished_all({ count: fishRows.length })}
							<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
						</button>
					{/if}
				</section>
			{/if}

			{#if craftedRows.length > 0}
				<section class="ip-sec">
					<h3 class="ip-label">{m.furniture_crafted_at()}<span class="ip-label-meta">{craftedRows.length === 1 ? m.furniture_workshop_count_one() : m.furniture_workshop_count({ count: craftedRows.length })}</span></h3>
					<div class="ip-rows">
						{#each craftedRows as row, i (`${i}:${row.workshop.id}`)}
							<div class="ip-row ip-row-static" class:ip-row-yours={row.reach === "yours"} class:ip-row-low={row.reach === "low"}>
								<span class="ip-row-text">
									<span class="ip-row-name">{row.workshop.house}</span>
									<span class="ip-row-sub">{workshopPlace(row.workshop)} · {workshopTypeFull(row.workshop)}</span>
									{#if row.owned !== null && row.reach === "yours"}
										<span class="ip-row-sub ip-owned">{m.furniture_ca_yours({ level: row.owned })}</span>
									{:else if row.owned !== null && row.reach === "low"}
										<span class="ip-row-sub ip-owned">{m.furniture_ca_yours_low({ owned: row.owned, level: row.level })}</span>
									{/if}
								</span>
								<span class="ip-row-lvl">{m.furniture_level_of({ level: row.level, max: row.workshop.maxLevel })}<small title={cpTitle(row.workshop)}>{cpText(row.workshop)}</small></span>
							</div>
						{/each}
					</div>
				</section>
			{/if}

			{#if ingredientGroupRows.length > 0}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_ingredient_groups()}</h3>
					{#each ingredientGroupRows as slot, i (i)}
						<h4 class="ip-group-title">
							<button type="button" class="ip-link" onclick={() => openItemFromPanel(slot.group.label)}>
								{slot.group.label} ×{slot.amount}
							</button>
						</h4>
						{#if slot.choices.length > 0}
							{#if slot.choices[0].amount === undefined}
								<p class="ip-none">{m.item_panel_group_suggestions()}</p>
							{/if}
							<ul class="ip-rows ip-group-choices">
								{#each slot.choices as choice, j (j)}
									<li>
										<button type="button" class="ip-row" onclick={() => openItemFromPanel(choice.name)}>
											<span class="ip-thumb"><ItemIcon name={choice.name} /></span>
											<span class="ip-row-text"><span class="ip-row-name">{choice.name}</span></span>
											{#if choice.amount !== undefined}
												<span class="ip-row-qty">×{choice.amount}</span>
											{/if}
											<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
										</button>
									</li>
								{/each}
							</ul>
						{/if}
					{/each}
				</section>
			{/if}

			<section class="ip-sec">
				<h3 class="ip-label">{usedInTitle(usage.usedIn.length)}</h3>
				{#if usage.usedIn.length === 0}
					<p class="ip-none">{m.item_panel_used_in_none()}</p>
				{:else}
					<div class="ip-rows">
						{#each usedInRows as entry (entry.recipeId)}
							<!-- A processing recipe opens in the Processing tab, its method named under the category. -->
							<button type="button" class="ip-row" onclick={() => openRecipeFromPanel(entry)}>
								<span class="ip-thumb">
									{#if entry.category === "processing"}
										<ItemIcon name={entry.name} />
									{:else if entry.image}
										<img src="/{entry.image}" alt="" onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
									{/if}
								</span>
								<span class="ip-row-text">
									<span class="ip-row-name">{entry.name}</span>
									<span class="ip-row-sub">{[categoryName(entry.category), entry.category === "processing" ? processingMethodLabel(entry.method) : "", entry.asAlternativeFor ? m.item_panel_used_as({ name: entry.asAlternativeFor }) : ""].filter(Boolean).join(" · ")}</span>
								</span>
								<span class="ip-row-qty">×{entry.amount}</span>
								<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
							</button>
						{/each}
					</div>
					{#if usage.usedIn.length > COLLAPSED_ROWS}
						<button type="button" class="ip-more" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
							{expanded ? m.item_panel_show_fewer() : m.item_panel_show_all({ count: usage.usedIn.length })}
						</button>
					{/if}
				{/if}
			</section>

			{#if !group}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_replaced_by()}</h3>
					{#if replacementRows.length === 0 && replacementGroups.length === 0}
						<p class="ip-none">{m.item_panel_replaced_none()}</p>
					{/if}
					{#if replacementRows.length > 0}
						<div class="ip-rows">
							{#each replacementRows as rep (rep.key)}
								<button type="button" class="ip-row" onclick={() => openItemFromPanel(rep.name)}>
									<span class="ip-thumb"><ItemIcon name={rep.name} /></span>
									<span class="ip-row-text">
										<span class="ip-row-name">{rep.name}</span>
										{#each rep.ratios as ratio (ratio.amount + ":" + ratio.per)}
											<span class="ip-row-sub">{ratio.amount === ratio.per ? m.item_panel_ratio_same() : m.item_panel_ratio({ amount: ratio.amount, per: ratio.per })} · {inRecipes(ratio.recipes)}</span>
										{/each}
									</span>
									<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
								</button>
							{/each}
						</div>
					{/if}
					{#each replacementGroups as g (g.key)}
						<p class="ip-none">{m.item_panel_replaced_group({ group: g.label })}</p>
						<button type="button" class="ip-link" onclick={() => openItemFromPanel(g.label)}>
							{m.item_panel_open_group({ group: g.label })}
							<svg width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
						</button>
					{/each}
				</section>
			{/if}

			{#if showDrops}
				<section class="ip-sec">
					<h3 class="ip-label">{m.item_panel_drops_at()}</h3>
					{#if usage.dropsAt.length === 0}
						<p class="ip-none">{m.item_panel_drops_none()}</p>
					{:else}
						<div class="ip-rows">
							{#each usage.dropsAt as drop (drop.kind + ":" + drop.spotId)}
								<button type="button" class="ip-row" onclick={() => openSpotFromPanel(drop.kind, drop.spotId)}>
									<span class="ip-thumb cover">
										{#if drop.image}
											<img src="/{drop.image}" alt="" onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
										{/if}
									</span>
									<span class="ip-row-text">
										<span class="ip-row-name">{drop.name}</span>
										<span class="ip-row-sub">{drop.kind === "hunting" ? m.item_panel_spot_hunting() : m.item_panel_spot_grinding()}</span>
									</span>
									<svg class="ip-chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
								</button>
							{/each}
						</div>
					{/if}
				</section>
			{/if}
		</div>
	</aside>
{/if}

<style>
	/* Values from docs/mockups/item-details/ITEM_DETAILS_MOCKUP.html. Icon sizes are
	   locked constants: header 32 (3 px inset), rows 28 (2 px inset). */
	.ip {
		display: flex;
		flex-direction: column;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 16px;
		overflow: hidden;
		min-height: 0;
		color: var(--ink);
		text-align: left;
	}
	.ip--drawer {
		width: 340px;
		flex: none;
		margin-left: 12px;
		box-shadow: var(--card-shadow);
	}
	.ip--sheet {
		position: absolute;
		inset: 0;
		z-index: 20;
		box-shadow: var(--shadow-float);
	}
	.ip-head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 14px 12px 12px 16px;
		border-bottom: 1px solid var(--divider);
		flex: none;
	}
	.ip--sheet .ip-head { padding: 12px 10px 11px 14px; }
	.ip-icon {
		width: 32px;
		height: 32px;
		flex: none;
		border: 1px solid var(--thumb-border);
		background: var(--overlay-chip);
		border-radius: 8px;
		padding: 3px;
		overflow: hidden;
		margin-top: 1px;
	}
	.ip-titles { flex: 1; min-width: 0; }
	.ip-back {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--teal);
		margin: 0 0 4px;
		padding: 0;
		border: none;
		background: none;
		cursor: pointer;
		border-radius: 4px;
	}
	.ip-title {
		font: var(--fw-title) var(--fs-title)/1.3 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-screen);
		color: var(--ink);
		margin: 0;
		overflow-wrap: anywhere;
	}
	.ip-meta {
		font-size: var(--fs-meta);
		line-height: 1.4;
		color: var(--ink-muted);
		margin: 2px 0 0;
	}
	.ip-close {
		width: 28px;
		height: 28px;
		flex: none;
		display: grid;
		place-items: center;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--ink-muted);
		cursor: pointer;
		margin-top: -1px;
	}
	.ip-close:hover { background: var(--chip); color: var(--ink); }
	.ip-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 12px 16px 16px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.ip--sheet .ip-body { padding: 11px 14px 14px; }
	.ip-body::-webkit-scrollbar { width: 6px; }
	.ip-body::-webkit-scrollbar-track { background: var(--hairline); border-radius: 3px; }
	.ip-body::-webkit-scrollbar-thumb { background: var(--divider-strong); border-radius: 3px; }
	.ip-sec { min-width: 0; }
	.ip-label {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
		margin: 0;
	}
	.ip-label-meta { font-weight: var(--fw-meta); font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--ink-faint); }
	.ip-text {
		font-size: var(--fs-body);
		line-height: 1.5;
		color: var(--ink-mid);
		margin: 5px 0 0;
	}
	/* A text that lists its ingredients holds one per line (obtain, notes): keep the line breaks. */
	.ip-lines { white-space: pre-line; overflow-wrap: anywhere; }
	/* The game's description: plain body text, line breaks kept. */
	.ip-desc {
		font-size: var(--fs-body);
		line-height: 1.5;
		color: var(--ink-mid);
		margin: 0;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}
	/* Missing data: the app's dashed empty box. */
	.ip-empty {
		padding: 6px 10px;
		border: 1px dashed var(--divider-strong);
		border-radius: 9px;
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-faint);
		margin: 0;
	}
	/* A plain fact ("nothing replaces it"): a muted sentence. */
	.ip-none {
		font-size: var(--fs-meta);
		line-height: 1.45;
		color: var(--ink-muted);
		margin: 5px 0 0;
	}
	.ip-link {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--teal);
		background: none;
		border: none;
		padding: 2px 0;
		margin-top: 4px;
		cursor: pointer;
		border-radius: 4px;
	}
	.ip-rows {
		display: flex;
		flex-direction: column;
		gap: 1px;
		margin-top: 6px;
	}
	.ip-row {
		display: flex;
		align-items: center;
		gap: 10px;
		width: calc(100% + 16px);
		padding: 6px 8px;
		margin: 0 -8px;
		border: none;
		border-radius: 10px;
		background: transparent;
		text-align: left;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}
	.ip-row:hover { background: var(--row); }
	.ip-thumb {
		width: 28px;
		height: 28px;
		flex: none;
		border: 1px solid var(--thumb-border);
		background: var(--overlay-chip);
		border-radius: 7px;
		padding: 2px;
		overflow: hidden;
	}
	.ip-thumb img {
		width: 100%;
		height: 100%;
		object-fit: contain;
		display: block;
	}
	.ip-thumb.cover { padding: 0; }
	.ip-thumb.cover img { object-fit: cover; }
	.ip-row-text { flex: 1; min-width: 0; }
	.ip-row-name {
		display: block;
		font-size: var(--fs-body);
		line-height: 1.3;
		color: var(--ink);
		overflow-wrap: break-word;
	}
	.ip-row-sub {
		display: block;
		font-size: var(--fs-meta);
		line-height: 1.35;
		color: var(--ink-faint);
		margin-top: 1px;
	}
	.ip-row-qty {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-muted);
		flex: none;
		white-space: nowrap;
	}
	.ip-row-held {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink);
		flex: none;
	}
	.ip-row-held.zero { color: var(--ink-faint); font-weight: var(--fw-body); }
	/* "Crafted at" rows: information, not buttons. */
	.ip-row-static { align-items: flex-start; cursor: default; }
	.ip-row-static:hover { background: transparent; }
	.ip-row-yours, .ip-row-yours:hover { background: var(--gold-selected); }
	.ip-row-low, .ip-row-low:hover { background: var(--rust-tint); }
	.ip-row-yours .ip-owned { color: var(--gold-ink); }
	.ip-row-low .ip-owned { color: var(--rust-ink); }
	.ip-group-title { margin: 8px 0 0; font: inherit; }
	.ip-group-choices { padding-left: 0; list-style: none; }
	.ip-row-lvl {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		flex: none;
		white-space: nowrap;
		text-align: right;
	}
	.ip-row-lvl small {
		display: block;
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-faint);
		margin-top: 2px;
	}
	.ip-chev { flex: none; color: var(--ink-faint); }
	.ip-more {
		align-self: flex-start;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--teal);
		background: none;
		border: none;
		padding: 4px 0 0;
		cursor: pointer;
		border-radius: 4px;
	}
</style>
