<script lang="ts">
	import ItemDetailButton from "./ItemDetailButton.svelte";
	import QuantityInput from "./ui/QuantityInput.svelte";
	import { openItemPanel } from "$lib/stores/item-info";

	import {
		barterItemsStore,
		barterInventoryStore,
		updateBarterItemQuantity,
		setCrowCoins,
		getItemsByTier,
	} from "$lib/stores";
	import { formatSilverShort } from "$lib/constants/chart-theme";
	import { formatNumber } from "$lib/utils/format";
	import { TIER_COLORS, type BarterTier, type BarterItemDef, type BarterItemsData, type LandGoodsData } from "$lib/models/bartering";
	import { m } from "$lib/paraglide/messages";
	import { itemsText } from "$lib/utils/count-labels";

	async function loadLandGoods(): Promise<LandGoodsData> {
		const response = await fetch("/data/bartering/land-goods.json");
		if (!response.ok) throw new Error(String(response.status));
		return response.json();
	}
	let landGoods = $state<Promise<LandGoodsData>>();
	function goodsNote(item: BarterItemDef, data: BarterItemsData) {
		const props = data.tierProperties[String(item.tier)];
		const silver = item.greatOcean ? data.t5GreatOceanNpcSellPrice : props.npcSellPrice;
		const values = { tier: item.tier, weight: formatNumber(props.weight) };
		return silver > 0
			? m.bartering_goods_detail({ ...values, silver: formatNumber(silver) })
			: m.bartering_goods_no_sale(values);
	}

	// label is a thunk so it re-translates when locale changes
	const TIERS = ([7, 6, 5, 4, 3, 2, 1] as const).map((tier) => ({
		tier,
		label: () => m.bartering_inv_tier_label({ tier }),
		...TIER_COLORS[tier],
	}));

	let collapsed = $state<Record<number, boolean>>({ 1: true, 2: true, 3: false, 4: false, 5: false, 6: false, 7: false });
	let crowCoinsInput = $state(String($barterInventoryStore.crowCoins || 0));

	// Reactive — reads $barterInventoryStore and $barterItemsStore directly
	let inventoryValue = $derived.by(() => {
		const inv = $barterInventoryStore;
		const data = $barterItemsStore;
		if (!data) return { total: 0, byTier: {} as Record<number, number> };
		const byTier: Record<number, number> = {};
		let total = 0;
		for (const item of data.items) {
			const qty = inv.items[item.id] ?? 0;
			if (qty <= 0) continue;
			const price = item.greatOcean ? data.t5GreatOceanNpcSellPrice : data.tierProperties[String(item.tier)].npcSellPrice;
			const value = qty * price;
			byTier[item.tier] = (byTier[item.tier] ?? 0) + value;
			total += value;
		}
		return { total, byTier };
	});

	let itemCounts = $derived.by(() => {
		const inv = $barterInventoryStore;
		const data = $barterItemsStore;
		if (!data) return {} as Record<number, number>;
		const counts: Record<number, number> = {};
		for (const item of data.items) {
			counts[item.tier] = (counts[item.tier] ?? 0) + (inv.items[item.id] ?? 0);
		}
		return counts;
	});

	function handleCrowCoinsChange() {
		const val = parseInt(crowCoinsInput || "0", 10);
		if (!isNaN(val)) setCrowCoins(val);
	}

	function handleQuantityChange(itemId: string, value: string) {
		const qty = parseInt(value || "0", 10);
		updateBarterItemQuantity(itemId, isNaN(qty) ? 0 : qty);
	}

	function incrementItem(itemId: string) {
		const current = $barterInventoryStore.items[itemId] ?? 0;
		updateBarterItemQuantity(itemId, current + 1);
	}

	function decrementItem(itemId: string) {
		const current = $barterInventoryStore.items[itemId] ?? 0;
		if (current > 0) updateBarterItemQuantity(itemId, current - 1);
	}

	function toggleTier(tier: number) {
		collapsed = { ...collapsed, [tier]: !collapsed[tier] };
	}
</script>

<div class="space-y-2">
	<!-- Header: Crow Coins + Total Value -->
	<div class="stock-summary paper-card p-3 flex flex-wrap items-center justify-between gap-2">
		<div class="min-w-0">
			<div>
				<label for="crow-coins-input" class="text-fs-meta text-muted-foreground">{m.bartering_inv_crow_coins()}</label>
				<QuantityInput
					id="crow-coins-input"
					value={crowCoinsInput}
					oninput={(digits) => (crowCoinsInput = digits)}
					oncommit={handleCrowCoinsChange}
					fit={[8, 14]}
					class="paper-input box-content text-fs-body font-mono px-2 py-1 min-w-0 max-w-full"
				/>
			</div>
		</div>
		<div class="stock-value text-right ml-auto">
			<p class="text-fs-meta text-muted-foreground">{m.bartering_inv_total_value()}</p>
			<p class="text-fs-body font-mono font-bold text-foreground">{formatSilverShort(inventoryValue.total)}</p>
		</div>
	</div>

	<details class="paper-card overflow-hidden" ontoggle={(e) => { if (e.currentTarget.open) landGoods ??= loadLandGoods(); }}>
		<summary class="px-3 py-2 text-fs-body font-headline font-bold cursor-pointer">{m.bartering_land_goods()}</summary>
		{#if landGoods}
			{#await landGoods}
				<p class="px-3 py-2 text-fs-meta" role="status">{m.chrome_loading()}</p>
			{:then data}
				{#each data.items as good (good.id)}
					{@const note = m.bartering_land_amounts({ one: formatNumber(good.amountPer1), ten: formatNumber(good.amountPer10) })}
					<button
						type="button"
						class="stock-row w-full flex flex-wrap items-center justify-between gap-x-3 px-3 py-1.5 text-left"
						aria-label={m.item_panel_open({ name: good.name })}
						onclick={(e) => openItemPanel(good.currentName ?? good.name, e.currentTarget, {
							detail: { note: good.currentName ? `${good.name} · ${note}` : note },
						})}
					>
						<span class="text-fs-body text-foreground">{good.name}</span>
						<span class="text-fs-meta text-muted-foreground">{note}</span>
					</button>
				{/each}
			{:catch}
				<button type="button" class="paper-input px-3 py-2" onclick={() => landGoods = loadLandGoods()}>{m.chrome_guard_retry()}</button>
			{/await}
		{/if}
	</details>

	<!-- Tier Sections -->
	{#if $barterItemsStore}
		{#each TIERS as { tier, label, color, border }}
			{@const items = getItemsByTier(tier)}
			{@const tierValue = inventoryValue.byTier[tier] ?? 0}
			{@const tierCount = itemCounts[tier] ?? 0}
			<div class="paper-card overflow-hidden">
				<!-- Tier Header (clickable to collapse) -->
				<button
					onclick={() => toggleTier(tier)}
					aria-expanded={!collapsed[tier]}
					class="tier-head w-full px-3 py-2 flex flex-wrap gap-y-1 items-center justify-between hover:bg-white/[0.02] transition-colors cursor-pointer"
				>
					<div class="flex items-center gap-2">
						<span class="text-fs-body {collapsed[tier] ? 'rotate-0' : 'rotate-90'} transition-transform inline-block">&#9654;</span>
						<span class="text-fs-body font-headline font-bold {color}">{label()}</span>
						<span class="text-fs-meta text-muted-foreground">{itemsText(tierCount)}</span>
					</div>
					<div class="flex gap-3 ml-auto text-fs-body">
						{#if tierValue > 0}
							<span class="text-foreground font-mono">{formatSilverShort(tierValue)}</span>
						{/if}
					</div>
				</button>

				<!-- Items List -->
				{#if !collapsed[tier]}
					<div class="border-t">
						{#each items as item (item.id)}
							{@const qty = $barterInventoryStore.items[item.id] ?? 0}
							<div class="stock-row flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 border-l-2 {border} hover:bg-white/[0.02] transition-colors">
								<ItemDetailButton name={item.name} image={item.image} note={goodsNote(item, $barterItemsStore)} />
								<span class="text-fs-body text-foreground flex-1 min-w-[9rem]">{item.name}</span>
								<div class="flex items-center gap-2 ml-auto max-w-full">
									<button
										aria-label={m.bartering_routes_qty_less() + " · " + item.name}
										onclick={() => decrementItem(item.id)}
										class="w-5 h-5 flex items-center justify-center text-fs-meta text-muted-foreground hover:text-foreground paper-input rounded"
									>-</button>
									<QuantityInput
										aria-label={item.name}
										value={qty}
										oncommit={(digits) => handleQuantityChange(item.id, digits)}
										fit={[4, 14]}
										class="paper-input box-content text-fs-body font-mono px-1 py-0.5 text-center min-w-0 shrink"
									/>
									<button
										aria-label={m.bartering_routes_qty_more() + " · " + item.name}
										onclick={() => incrementItem(item.id)}
										class="w-5 h-5 flex items-center justify-center text-fs-meta text-muted-foreground hover:text-foreground paper-input rounded"
									>+</button>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	{:else}
		<div class="text-center py-6">
			<p class="text-fs-meta text-muted-foreground">{m.bartering_inv_loading()}</p>
		</div>
	{/if}
</div>

<style>
	.stock-summary { background: linear-gradient(110deg, var(--gold-wash), transparent), var(--card-bg); }
	.stock-summary label { display: block; }
	.stock-value p:last-child { color: var(--gold-ink); font-size: var(--fs-title); }
	.tier-head[aria-expanded="true"] { background: var(--gold-wash); }
	.tier-head:hover, .stock-row:is(:hover, :focus-within) { background: var(--gold-selected); }
	.tier-head:focus-visible { outline-offset: -3px; }
	.stock-row { overflow-wrap: anywhere; }
	.stock-row + .stock-row { border-top: 1px solid var(--divider); }
</style>
