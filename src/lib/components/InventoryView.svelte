<script lang="ts">
	import {
		inventoryStore,
		setInventoryQuantity,
		addHeldStock,
		itemKeysStore,
		clearInventory,
		catalogsStore,
		exportInventoryToCSV,
		importInventoryFromCSV,
		showToast,
	} from "$lib/stores";
	import { m } from "$lib/paraglide/messages";
	import { itemPanelStore, openItemPanel, ensureItemIndex } from "$lib/stores/item-info";
	import { inventoryKey, itemDisplayName } from "$lib/services/inventory-keys";
	import { exchangesForFruitOfNature } from "$lib/services/item-hints";
	import { collectInventoryItems, filterInventoryRows, suggestForText } from "$lib/services/inventory-suggest";
	import { Button, QuantityInput, ConfirmPanel } from "$lib/components/ui";
	import { formatQuantity } from "$lib/utils/quantity-format";
	import { unreadableInventoryRowsText } from "$lib/utils/count-labels";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import ItemIcon from "$lib/components/ItemIcon.svelte";
	import OverflowMenu, { type OverflowItem } from "$lib/components/OverflowMenu.svelte";

	let searchText = $state("");
	let newItemId = $state("");
	let newItemDisplay = $state("");
	let newItemQtyText = $state("1");
	const newItemQuantity = $derived(Number(newItemQtyText || 0));
	let showAddForm = $state(false);
	let showSuggestions = $state(false);

	// Handle export
	async function handleExport() {
		const success = await exportInventoryToCSV();
		showToast(success ? m.inventory_toast_exported() : m.inventory_toast_export_cancelled(), success ? "success" : "info");
	}

	// Bulk actions ask first in an in-app panel. Replace asks BEFORE the file picker opens, so
	// Cancel never has a chosen file to apply or to drop.
	let pendingBulk = $state<"replace" | "clear" | null>(null);
	let importReport = $state<Awaited<ReturnType<typeof importInventoryFromCSV>>>(null);

	async function handleImportReplace() {
		pendingBulk = null;
		await handleImport(false);
	}

	async function handleImportMerge() {
		await handleImport(true);
	}

	async function handleImport(merge: boolean) {
		const result = await importInventoryFromCSV(merge);
		if (!result) {
			showToast(m.inventory_toast_import_cancelled(), "info");
			return;
		}
		const hasIssues = result.unreadableRows.length > 0 || result.caseClashRows.length > 0;
		importReport = hasIssues ? result : null;
		if (!hasIssues) showToast(merge ? m.inventory_toast_merged() : m.inventory_toast_imported(), "success");
	}

	const menuItems = $derived<OverflowItem[]>([
		{ label: m.inventory_btn_import_merge(), title: m.inventory_btn_import_merge_title(), onclick: handleImportMerge, tightOnly: true },
		{ label: m.inventory_btn_export(), title: m.inventory_btn_export_title(), onclick: handleExport },
		{ label: m.inventory_btn_import_replace(), title: m.inventory_btn_import_replace_title(), onclick: () => (pendingBulk = "replace") },
		{ label: m.inventory_btn_clear(), onclick: () => (pendingBulk = "clear"), danger: true },
	]);

	// Get all items from all catalogs for autocomplete
	// Built once per catalog change, not per key press.
	const allItems = $derived(collectInventoryItems($catalogsStore.values()));

	// Typing in the filter should not rebuild and sort the stock list.
	const sortedItems = $derived(
		Array.from($inventoryStore, ([itemId, quantity]) => ({ itemId, quantity }))
			.sort((a, b) => a.itemId.localeCompare(b.itemId)),
	);
	const filteredItems = $derived(filterInventoryRows(sortedItems, searchText, getItemDisplayName));

	const suggestions = $derived(showSuggestions ? suggestForText(allItems, newItemDisplay, 8) : []);

	function handleAddItem() {
		const idToAdd = newItemId.trim() || newItemDisplay.trim();
		// Adds to the stock held; the item's own row sets an exact amount.
		if (addHeldStock(idToAdd, newItemQuantity)) {
			newItemId = "";
			newItemDisplay = "";
			newItemQtyText = "1";
			showSuggestions = false;
			showAddForm = false;
		}
	}

	function handleUpdateQuantity(itemId: string, newValue: string) {
		const quantity = parseInt(newValue, 10);
		if (!isNaN(quantity)) {
			setInventoryQuantity(itemId, quantity);
		}
	}

	function handleDeleteItem(itemId: string) {
		setInventoryQuantity(itemId, 0);
	}

	function handleSelectSuggestion(itemId: string, itemName: string) {
		newItemId = itemId;
		newItemDisplay = itemName;
		showSuggestions = false;
	}

	function handleClearAll() {
		pendingBulk = null;
		clearInventory();
	}

	// Get display name for an item. Cached until the catalogs change: the search reads every row's name.
	const displayNames = $derived.by(() => {
		void $catalogsStore;
		void $itemKeysStore;
		return new Map<string, string>();
	});
	function getItemDisplayName(itemId: string): string {
		let name = displayNames.get(itemId);
		if (name === undefined) {
			name = itemDisplayName(itemId, $itemKeysStore, $catalogsStore.values());
			displayNames.set(itemId, name);
		}
		return name;
	}

	// The pictures come from the item index, like the item panel's: a recipe's own picture, then the
	// ingredients', gathering, grinding and hunting. The catalogs' items alone are only the ingredients.
	$effect(() => {
		void $catalogsStore;
		void ensureItemIndex();
	});
	/** The catalogs' picture, shown until the index is ready. */
	function getItemImagePath(itemId: string): string | undefined {
		for (const catalog of $catalogsStore.values()) {
			const image = catalog.itemFor(itemId).image;
			if (image) return image;
		}
		return undefined;
	}
</script>

<div class="inventory-root flex flex-col h-full min-h-0 gap-3 overflow-y-auto">
	<!-- Header with controls. The buttons take a second line when they do not fit beside the
	     title: on one fixed line the "..." button was pushed past the right edge. -->
	<header class="inv-header gold-header flex flex-wrap items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<img src="/icons/inventory.png" alt="" class="inv-emblem w-9 h-9" />
			<div>
				<h2 class="screen-title">{m.inventory_title()}</h2>
				<div class="gold-subtitle text-fs-meta">
					{m.inventory_total_items()} {$inventoryStore.size}
				</div>
			</div>
		</div>
		<div class="flex flex-wrap gap-1 items-center justify-end ml-auto">
				<Button variant="primary" size="sm" aria-expanded={showAddForm} onclick={() => (showAddForm = !showAddForm)}>
					{showAddForm ? m.inventory_btn_cancel() : m.inventory_btn_add()}
				</Button>
				<span class="import-visible">
					<Button variant="secondary" size="sm" onclick={handleImportMerge} title={m.inventory_btn_import_merge_title()}>
						{m.inventory_btn_import_merge()}
					</Button>
				</span>
				<OverflowMenu items={menuItems} label={m.inventory_menu_more()} />
			</div>
	</header>

		{#if pendingBulk}
			<ConfirmPanel
				message={pendingBulk === "replace" ? m.inventory_replace_confirm() : m.inventory_clear_confirm()}
				confirmLabel={pendingBulk === "replace" ? m.inventory_replace_confirm_btn() : m.inventory_btn_clear()}
				cancelLabel={m.inventory_btn_cancel()}
				onConfirm={pendingBulk === "replace" ? handleImportReplace : handleClearAll}
				onCancel={() => (pendingBulk = null)}
			/>
		{/if}

	{#if importReport}
		<div class="paper-card rounded-lg p-3 flex items-start justify-between gap-2">
			<div role="status" class="min-w-0 wrap-break-word">
				{#if !importReport.applied}<p>{m.inventory_import_no_usable_rows()}</p>{/if}
				{#if importReport.unreadableRows.length}
					<p>{unreadableInventoryRowsText(importReport.unreadableRows)}</p>
				{/if}
				{#if importReport.caseClashRows.length}
					<p>{m.inventory_import_case_clashes({ lines: importReport.caseClashRows.join(", ") })}</p>
				{/if}
			</div>
			<Button variant="secondary" size="sm" onclick={() => (importReport = null)}>{m.toast_dismiss()}</Button>
		</div>
	{/if}

	<!-- Add Item Form -->
	{#if showAddForm}
		<div class="paper-card rounded-lg p-3 space-y-2 border-l-2 border-l-primary">
			<h3 class="text-fs-title font-bold text-foreground">{m.inventory_add_new_item()}</h3>
			<div
				class="relative"
				onfocusout={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node | null)) showSuggestions = false;
				}}
			>
				<input
					type="text"
					bind:value={newItemDisplay}
					aria-label={m.inventory_item_name_placeholder()}
					placeholder={m.inventory_item_name_placeholder()}
					onfocus={() => { showSuggestions = true; }}
					oninput={() => { showSuggestions = true; newItemId = ""; }}
					onkeydown={(event) => { if (event.key === "Escape") showSuggestions = false; }}
					class="w-full bg-input text-foreground border border-border rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
				/>
				{#if suggestions.length > 0}
					<div
						class="absolute z-10 w-full mt-1 paper-dropdown rounded-lg max-h-48 overflow-auto"
					>
						{#each suggestions as suggestion (suggestion.id)}
							<button
								type="button"
								onclick={() => handleSelectSuggestion(suggestion.id, suggestion.name)}
								class="w-full text-left px-2 py-1.5 text-fs-body hover:bg-secondary transition-colors"
							>
								{suggestion.name}
							</button>
						{/each}
					</div>
				{/if}
			</div>
			<div class="flex flex-wrap gap-2 items-center">
				<label for="new-item-quantity" class="text-fs-meta text-muted-foreground">{m.inventory_quantity_label()}</label>
				<QuantityInput
					id="new-item-quantity"
					value={newItemQtyText}
					oninput={(digits) => (newItemQtyText = digits)}
					style="width:max(5rem, calc({formatQuantity(newItemQtyText, getCurrentLocale()).length + 2}ch + 32px));"
					class="max-w-full min-w-0 bg-input text-foreground border border-border rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
				/>
				<Button
					variant="primary"
					size="sm"
					onclick={handleAddItem}
					disabled={(!newItemId.trim() && !newItemDisplay.trim()) || newItemQuantity <= 0}
				>
					{m.inventory_form_add()}
				</Button>
			</div>
		</div>
	{/if}

	<!-- Search -->
	<div class="inv-search-wrap relative">
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
			<circle cx="10" cy="10" r="7" />
			<path d="m15 15 6 6" />
		</svg>
		<input
			type="text"
			bind:value={searchText}
			data-app-search
			aria-label={m.inventory_search_placeholder()}
			placeholder={m.inventory_search_placeholder()}
			class="inventory-search w-full paper-input text-foreground rounded-lg px-3 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
		/>
	</div>

	<!-- Inventory List -->
	<div class="inv-list flex-1 overflow-auto">
		{#if filteredItems.length === 0}
			<div class="text-center py-6 text-muted-foreground text-fs-meta">
				{#if $inventoryStore.size === 0}
					<img src="/icons/inventory.png" alt={m.inventory_alt_image()} class="h-11 w-auto mx-auto mb-1 opacity-90" />
					<p>{m.inventory_empty_no_items()}</p>
					<p class="mt-1">{m.inventory_empty_no_items_subtitle()}</p>
				{:else}
					<p>{m.inventory_empty_no_match()}</p>
				{/if}
			</div>
		{:else}
			{#each filteredItems as item (item.itemId)}
				{@const displayName = getItemDisplayName(item.itemId)}
				{@const fruitHint = exchangesForFruitOfNature(displayName)}
				<div
					class="inv-row gold-row flex flex-wrap items-center gap-x-2 gap-y-1"
				>
					<!-- Item Image -->
					<button
						type="button"
						class="item-trigger gold-frame w-8 h-8 border rounded overflow-hidden shrink-0 flex items-center justify-center {$itemPanelStore?.originKey === inventoryKey(displayName) ? 'is-open' : ''}"
						onclick={(e) => openItemPanel(displayName, e.currentTarget)}
						aria-label={m.item_panel_open({ name: displayName })}
						aria-expanded={$itemPanelStore?.originKey === inventoryKey(displayName) ? "true" : undefined}
					>
						<ItemIcon name={displayName} fallback={getItemImagePath(item.itemId)} />
					</button>

					<!-- Item Name -->
					<div class="inv-name flex-1 min-w-0">
						<p class="font-semibold text-fs-body" title={displayName}>{displayName}</p>
					</div>

					<!-- Quantity Input -->
					<div class="inv-actions flex items-center gap-2 ml-auto min-w-0">
						<QuantityInput
							aria-label={`${m.inventory_quantity_label()} ${displayName}`}
							value={item.quantity}
							oncommit={(digits) => handleUpdateQuantity(item.itemId, digits)}
							fit={[4, 16]}
							class="inv-qty box-content tabular-nums shrink-0 text-foreground border rounded px-2 py-1 text-fs-body text-right font-semibold"
						/>

						<!-- Delete Button -->
						<button
							onclick={() => handleDeleteItem(item.itemId)}
							class="inv-del w-6 h-6 flex items-center justify-center text-muted-foreground hover:text-destructive rounded transition-colors"
							aria-label={`${m.inventory_delete_title()} ${displayName}`}
							title={m.inventory_delete_title()}
						>
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
								<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
							</svg>
						</button>
					</div>

					{#if fruitHint}
						<!-- Its own line: beside the quantity box it took four at the minimum width. -->
						<p class="inv-hint basis-full text-fs-meta text-muted-foreground">{m.item_hint_fruit_exchange()}</p>
					{/if}
				</div>
			{/each}
		{/if}
	</div>
	<div class="inv-footer text-fs-meta" role="status">{m.inventory_showing()} {filteredItems.length}</div>
</div>

<style>
	.inventory-root {
		container-type: inline-size;
	}
	.inv-search-wrap svg {
		position: absolute;
		top: calc(50% - 8px);
		left: 10px;
		color: var(--gold-ink);
		pointer-events: none;
	}
	.inventory-search {
		padding-left: 34px;
	}
	.inventory-search::placeholder {
		color: var(--ink-faint);
	}
	/* Keep at least one row reachable when an expanded form fills a short window. */
	.inv-list {
		min-height: 5rem;
		padding: 0 4px;
	}
	.inv-name {
		flex-basis: 10ch;
		overflow-wrap: anywhere;
	}
	.inv-actions {
		max-width: 100%;
	}
	.inv-row :global(.inv-qty) {
		max-width: calc(100% - 52px);
		background: transparent;
		border-color: transparent;
	}
	.inv-row:hover :global(.inv-qty),
	.inv-row :global(.inv-qty:focus) {
		background: hsl(var(--input));
		border-color: var(--gold-ink);
	}
	.inv-footer {
		color: var(--ink-muted);
		border-top: 1px solid hsl(var(--border));
		padding-top: 6px;
	}
	/* Keep the amount and delete action together. They wrap as a unit when
	   a large amount would leave less than ten characters for the name. */
	@container (max-width: 470px) {
		.inventory-root .inv-header {
			padding: 8px;
		}
		.inv-emblem {
			display: none;
		}
		.inventory-root .inv-row {
			padding-block: 6px;
		}
	}
	@container (max-width: 330px) {
		.import-visible {
			display: none;
		}
	}
</style>
