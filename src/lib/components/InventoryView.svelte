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

	// Handle import (replace)
	async function handleImportReplace() {
		pendingBulk = null;
		const success = await importInventoryFromCSV(false);
		showToast(success ? m.inventory_toast_imported() : m.inventory_toast_import_cancelled(), success ? "success" : "info");
	}

	// Handle import (merge)
	async function handleImportMerge() {
		const success = await importInventoryFromCSV(true);
		showToast(success ? m.inventory_toast_merged() : m.inventory_toast_import_cancelled(), success ? "success" : "info");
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

	// Filter items based on search
	const filteredItems = $derived(() => {
		const items = Array.from($inventoryStore.entries())
			.map(([itemId, quantity]) => ({ itemId, quantity }))
			.sort((a, b) => a.itemId.localeCompare(b.itemId));

		return filterInventoryRows(items, searchText, getItemDisplayName);
	});

	// Autocomplete suggestions for new item
	const suggestions = $derived(() => {
		if (!showSuggestions) return [];
		return suggestForText(allItems, newItemDisplay, 8);
	});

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

<div class="inventory-root flex flex-col h-full min-h-0 gap-4">
	<!-- Header with controls. The buttons take a second line when they do not fit beside the
	     title: on one fixed line the "..." button was pushed past the right edge. -->
	<div class="flex flex-wrap items-center justify-between gap-2">
		<h2 class="screen-title">{m.inventory_title()}</h2>
		<div class="flex gap-1 items-center justify-end ml-auto">
				<Button variant="primary" size="sm" onclick={() => (showAddForm = !showAddForm)}>
					{showAddForm ? m.inventory_btn_cancel() : m.inventory_btn_add()}
				</Button>
				<span class="import-visible">
					<Button variant="secondary" size="sm" onclick={handleImportMerge} title={m.inventory_btn_import_merge_title()}>
						{m.inventory_btn_import_merge()}
					</Button>
				</span>
				<OverflowMenu items={menuItems} label={m.inventory_menu_more()} />
			</div>
		</div>

		{#if pendingBulk}
			<ConfirmPanel
				message={pendingBulk === "replace" ? m.inventory_replace_confirm() : m.inventory_clear_confirm()}
				confirmLabel={pendingBulk === "replace" ? m.inventory_replace_confirm_btn() : m.inventory_btn_clear()}
				cancelLabel={m.inventory_btn_cancel()}
				onConfirm={pendingBulk === "replace" ? handleImportReplace : handleClearAll}
				onCancel={() => (pendingBulk = null)}
			/>
		{/if}

		<!-- Add Item Form -->
	{#if showAddForm}
		<div class="paper-card rounded-lg p-3 space-y-2 border-l-2 border-l-primary">
			<h3 class="text-fs-title font-bold text-foreground">{m.inventory_add_new_item()}</h3>
			<div class="relative">
				<input
					type="text"
					bind:value={newItemDisplay}
					placeholder={m.inventory_item_name_placeholder()}
					onfocus={() => { showSuggestions = true; newItemId = ""; }}
					oninput={() => { showSuggestions = true; newItemId = ""; }}
					class="w-full bg-input text-foreground border border-border rounded px-2 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
				/>
				{#if suggestions().length > 0}
					<div
						class="absolute z-10 w-full mt-1 paper-dropdown rounded-lg max-h-48 overflow-auto"
					>
						{#each suggestions() as suggestion (suggestion.id)}
							<button
								type="button"
								onmousedown={() => handleSelectSuggestion(suggestion.id, suggestion.name)}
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
	<div>
		<input
			type="text"
			bind:value={searchText}
			data-app-search
			placeholder={m.inventory_search_placeholder()}
			class="inventory-search w-full paper-input text-foreground rounded-lg px-3 py-1.5 text-fs-body focus:outline-hidden focus:ring-2 focus:ring-primary"
		/>
	</div>

	<!-- Inventory Stats -->
	<div class="flex gap-4 text-fs-body">
		<span class="text-muted-foreground">
			{m.inventory_total_items()} <span class="font-bold text-foreground">{$inventoryStore.size}</span>
		</span>
		<span class="text-muted-foreground">
			{m.inventory_showing()} <span class="font-bold text-foreground">{filteredItems().length}</span>
		</span>
	</div>

	<!-- Inventory List -->
	<div class="space-y-2 flex-1 min-h-0 overflow-auto">
		{#if filteredItems().length === 0}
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
			{#each filteredItems() as item (item.itemId)}
				{@const displayName = getItemDisplayName(item.itemId)}
				{@const fruitHint = exchangesForFruitOfNature(displayName)}
				<div
					class="inv-row flex flex-wrap items-center gap-2 p-2 paper-card rounded-lg hover:border-primary transition-colors"
				>
					<!-- Item Image -->
					<button
						type="button"
						class="item-trigger w-8 h-8 border border-muted rounded overflow-hidden bg-secondary shrink-0 flex items-center justify-center {$itemPanelStore?.originKey === inventoryKey(displayName) ? 'is-open' : ''}"
						onclick={(e) => openItemPanel(displayName, e.currentTarget)}
						aria-label={m.item_panel_open({ name: displayName })}
						aria-expanded={$itemPanelStore?.originKey === inventoryKey(displayName) ? "true" : undefined}
					>
						<ItemIcon name={displayName} fallback={getItemImagePath(item.itemId)} />
					</button>

					<!-- Item Name -->
					<div class="inv-name flex-1 min-w-0">
						<p class="font-medium text-fs-body truncate" title={displayName}>{displayName}</p>
					</div>

					<!-- Quantity Input -->
					<QuantityInput
						value={item.quantity}
						oncommit={(digits) => handleUpdateQuantity(item.itemId, digits)}
						fit={[4, 16]}
						class="inv-qty box-content tabular-nums shrink-0 bg-input text-foreground border border-border rounded px-2 py-1 text-fs-body text-center focus:outline-hidden focus:ring-2 focus:ring-primary"
					/>

					<!-- Delete Button -->
					<button
						onclick={() => handleDeleteItem(item.itemId)}
						class="inv-del w-6 h-6 flex items-center justify-center text-destructive hover:bg-destructive hover:text-destructive-foreground rounded transition-colors text-fs-body"
						title={m.inventory_delete_title()}
					>
						✕
					</button>

					{#if fruitHint}
						<!-- Its own line: beside the quantity box it took four at the minimum width. -->
						<p class="inv-hint basis-full text-fs-meta text-muted-foreground">{m.item_hint_fruit_exchange()}</p>
					{/if}
				</div>
			{/each}
		{/if}
	</div>
</div>

<style>
	.inventory-root {
		container-type: inline-size;
	}
	.inventory-search::placeholder {
		color: var(--ink-faint);
	}
	/* Narrow window: the name gets the whole line next to the icon, and the amount
	   box and the delete button sit on a second line under it. Beside the
	   box the name was left 28 to 53 px of the 95 to 147 it needs. */
	@container (max-width: 470px) {
		.inv-name {
			order: 1;
			/* the row minus the icon and its gap: the box cannot fit beside it */
			flex: 1 1 calc(100% - 2.5rem - 2px);
		}
		:global(.inv-qty) {
			order: 2;
			margin-left: 2.5rem; /* 32 px icon + the 8 px gap: under the name */
		}
		.inv-del {
			order: 3;
			margin-left: auto;
		}
		.inv-hint {
			order: 4;
		}
	}
	@container (max-width: 330px) {
		.import-visible {
			display: none;
		}
		/* No room to indent: box and delete button must share the second line. */
		:global(.inv-qty) {
			margin-left: 0;
		}
	}
</style>
