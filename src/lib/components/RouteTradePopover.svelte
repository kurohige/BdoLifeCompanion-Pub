<script lang="ts">
	import { untrack, tick } from "svelte";
	import {
		findItemsByName,
		lookupTradeDefaults,
		tierDefaultSilver,
		addTrade,
		barterItemsStore,
		currentRouteStore,
		routeLogsStore,
	} from "$lib/stores";
	import { startingQty } from "$lib/services/barter-island-search";
	import TierBadge from "$lib/components/ui/TierBadge.svelte";
	import QuantityInput from "$lib/components/ui/QuantityInput.svelte";
	import type { IslandNode, BarterTier, BarterItemDef } from "$lib/models/bartering";
	import { m } from "$lib/paraglide/messages";
	import { formatNumber } from "$lib/utils/format";
	import { toPositiveInt } from "$lib/utils/quantity";
	import { formatQuantity } from "$lib/utils/quantity-format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";

	interface Props {
		node: IslandNode;
		onClose: () => void;
		/** Called after a trade was added (and the popover closed): the caller returns focus to the island search. */
		onAdded?: () => void;
		/** Bumped by the parent to ask for the item field again (the same island was picked while open). */
		focusSeq?: number;
	}

	let { node, onClose, onAdded, focusSeq = 0 }: Props = $props();

	let receiveQuery = $state("");
	let resolvedItem = $state<BarterItemDef | null>(null);
	// Popover is mounted fresh per node click — seed manualTier from the node's tier
	// once, then let the user override it freely.
	let manualTier = $state<BarterTier>(untrack(() => node.tier));
	let qty = $state(1);
	// True once the user typed or stepped the amount in this popover: it is never overwritten then.
	let qtyTouched = $state(false);
	// The box is emptied while the user retypes: stays empty (qty keeps its old value) until a digit
	// arrives, a stepper is used, or focus leaves / Enter commits, when it falls back to 1.
	let qtyBlank = $state(false);
	let qtyEl = $state<HTMLInputElement | null>(null);
	let giveText = $state("");
	let highlightIdx = $state(0);
	let inputEl = $state<HTMLInputElement | null>(null);
	let isSp = $state(false);
	let silverPerUnit = $state(0);

	let suggestions = $derived(
		!resolvedItem && receiveQuery.trim().length > 0
			? findItemsByName(receiveQuery, 8)
			: []
	);

	$effect(() => {
		void focusSeq;
		if (inputEl) inputEl.focus();
	});

	// The amount starts at the last one used for the RECEIVED item's tier (this route, then the
	// newest saved route, else 1) and follows the item or tier until the user sets it themselves.
	let startQty = $derived(
		startingQty(resolvedItem?.tier ?? manualTier, $currentRouteStore?.trades ?? [], $routeLogsStore)
	);
	$effect(() => {
		const q = startQty;
		if (!qtyTouched) qty = q;
	});

	function setQty(delta: number) {
		qtyTouched = true;
		qty = toPositiveInt((qtyBlank ? 0 : qty) + delta);
		qtyBlank = false;
	}

	/** An emptied box counts as 1. */
	function settleQty() {
		if (qtyBlank) qty = 1;
		qtyBlank = false;
		qty = toPositiveInt(qty);
	}

	/** Move to the amount with its text selected, so typing replaces it. */
	async function focusQty() {
		// After the effect that sets the starting amount for a just-picked item has run.
		await tick();
		qtyEl?.focus();
		// The field switches from 12,000 to plain digits on focus; select once that is drawn.
		await tick();
		qtyEl?.select();
	}

	$effect(() => {
		// When the user picks an item, refresh defaults
		if (resolvedItem) {
			const defaults = lookupTradeDefaults(resolvedItem.id, node.region);
			if (defaults) {
				manualTier = defaults.tier;
				silverPerUnit = defaults.silverPerUnit;
				isSp = defaults.sp;
			}
		} else if (!receiveQuery.trim()) {
			silverPerUnit = 0;
			isSp = false;
		} else {
			// Free text — fall back to current manual tier's default silver
			silverPerUnit = tierDefaultSilver(manualTier);
			isSp = false;
		}
	});

	function pickSuggestion(item: BarterItemDef) {
		resolvedItem = item;
		receiveQuery = item.name;
		focusQty();
	}

	function clearItem() {
		resolvedItem = null;
		receiveQuery = "";
		highlightIdx = 0;
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === "Escape") {
			e.preventDefault();
			onClose();
			return;
		}
		if (suggestions.length === 0) return;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			highlightIdx = Math.min(highlightIdx + 1, suggestions.length - 1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			highlightIdx = Math.max(highlightIdx - 1, 0);
		} else if (e.key === "Enter") {
			e.preventDefault();
			pickSuggestion(suggestions[highlightIdx]);
		}
	}

	function onReceiveKeyDown(e: KeyboardEvent) {
		// A held Enter must not run on into the amount and then add the trade.
		if (e.key === "Enter" && e.repeat) {
			e.preventDefault();
			return;
		}
		if (e.key === "Enter" && suggestions.length === 0) {
			// Free text, or an item already picked: on to the amount.
			e.preventDefault();
			if (receiveQuery.trim()) focusQty();
			return;
		}
		onKeyDown(e);
	}

	function onCommitKeyDown(e: KeyboardEvent) {
		if (e.key !== "Enter") return;
		e.preventDefault();
		if (e.repeat) return;
		commit();
	}

	function commit() {
		const name = receiveQuery.trim();
		settleQty();
		if (!name || qty < 1) return;
		addTrade({
			nodeId: node.id,
			receiveName: name,
			receiveTier: resolvedItem?.tier ?? manualTier,
			qty,
			silverPerUnit,
			receiveSp: isSp || undefined,
			giveText: giveText.trim() || undefined,
			receiveItemId: resolvedItem?.id,
		});
		onClose();
		onAdded?.();
	}

	const TIER_OPTS: BarterTier[] = [1, 2, 3, 4, 5, 6, 7];
	const SP_BLOCK_VAR = "var(--tsp-ink)";
</script>

<div
	class="popover paper-card"
	role="dialog"
	aria-label={m.bartering_popover_dialog_label({ name: node.name })}
	style:--tier-color="var(--t{node.tier}-ink)"
>
	<div class="header">
		<div class="title">
			<TierBadge tier={node.tier} size={20} />
			<span class="island-name">{node.name.toUpperCase()}</span>
			<span class="region">{node.region.toUpperCase()}</span>
		</div>
		<button type="button" class="close" onclick={onClose} aria-label={m.bartering_popover_close()}>×</button>
	</div>

	<div class="field">
		<div class="input-wrap">
			<input
				bind:this={inputEl}
				type="text"
				class="text-input"
				placeholder={m.bartering_popover_receive_placeholder()}
				bind:value={receiveQuery}
				oninput={() => {
					resolvedItem = null;
					highlightIdx = 0;
				}}
				onkeydown={onReceiveKeyDown}
				autocomplete="off"
			/>
			{#if resolvedItem}
				<button type="button" class="clear-btn" onclick={clearItem} aria-label={m.bartering_popover_clear()}>×</button>
			{/if}
		</div>

		{#if suggestions.length > 0}
			<div class="suggestions" role="listbox">
				{#each suggestions as item, i (item.id)}
					<button
						type="button"
						class="suggest-row"
						class:active={i === highlightIdx}
						onclick={() => pickSuggestion(item)}
						onmouseenter={() => (highlightIdx = i)}
					>
						<TierBadge tier={item.tier} size={14} />
						<span class="suggest-name">{item.name}</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if !resolvedItem}
		<div class="tier-row">
			{#each TIER_OPTS as t (t)}
				<button
					type="button"
					class="tier-btn"
					class:active={manualTier === t}
					style:--btn-color="var(--t{t}-ink)"
					onclick={() => (manualTier = t)}
				>T{t}</button>
			{/each}
			<button
				type="button"
				class="tier-btn"
				class:active={isSp}
				style:--btn-color={SP_BLOCK_VAR}
				onclick={() => (isSp = !isSp)}
			>SP</button>
		</div>
	{/if}

	<input
		type="text"
		class="text-input"
		placeholder={m.bartering_popover_give_placeholder()}
		bind:value={giveText}
		onkeydown={onCommitKeyDown}
		autocomplete="off"
	/>

	<div class="qty-row">
		<button type="button" class="qty-btn" onclick={() => setQty(-1)} aria-label={m.bartering_routes_qty_less()}>−</button>
		<QuantityInput
			bind:el={qtyEl}
			class="qty-input font-mono"
			style="min-width:calc({formatQuantity(qtyBlank ? "" : qty, getCurrentLocale()).length}ch + 10px);"
			value={qtyBlank ? "" : qty}
			aria-label={m.bartering_popover_qty_label()}
			onkeydown={onCommitKeyDown}
			oninput={(digits) => {
				qtyTouched = true;
				// Whole numbers, at least 1 (a 0 counts as 1); an emptied field stays empty while typing.
				qtyBlank = digits === "";
				if (!qtyBlank) qty = toPositiveInt(digits);
			}}
			onblur={settleQty}
		/>
		<button type="button" class="qty-btn" onclick={() => setQty(1)} aria-label={m.bartering_routes_qty_more()}>+</button>
		<button type="button" class="qty-step" onclick={() => setQty(5)}>+5</button>
		<button type="button" class="qty-step" onclick={() => setQty(10)}>+10</button>
	</div>

	{#if silverPerUnit > 0}
		<div class="silver-preview font-mono">
			{formatNumber(silverPerUnit * qty)} {m.bartering_popover_silver_label()}
			<span class="silver-rate">{m.bartering_popover_silver_per_ea({ silver: formatNumber(silverPerUnit) })}</span>
		</div>
	{/if}

	<button type="button" class="add-btn" disabled={!receiveQuery.trim()} onclick={commit}>
		{m.bartering_popover_add_btn()}
	</button>
</div>

<style>
	.popover {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 7px;
		width: 218px;
		box-shadow: inset 0 0 0 1px var(--tier-color), var(--shadow-float);
		animation: popover-in 120ms ease-out;
	}
	@keyframes popover-in {
		from { opacity: 0; }
	}
	@media (prefers-reduced-motion: reduce) {
		.popover { animation: none; }
	}
	.header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
	}
	.title {
		display: flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
	}
	.island-name {
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-size: 12px;
		letter-spacing: var(--ls-eyebrow);
		color: var(--tier-color);
		font-weight: var(--fw-strong);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.region {
		font-size: 11px;
		letter-spacing: var(--ls-eyebrow);
		color: var(--outline-hud);
		font-weight: var(--fw-title);
	}
	.close {
		background: none;
		border: 0;
		color: var(--outline-hud);
		font-size: 16px;
		line-height: 1;
		cursor: pointer;
		padding: 0 3px;
	}
	.close:hover { color: var(--on-surface); }
	.field {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.input-wrap {
		position: relative;
	}
	.text-input {
		width: 100%;
		padding: 5px 7px;
		background: var(--surface-lowest);
		border: 0;
		color: var(--on-surface);
		font-size: 12px;
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tier-color) 30%, transparent);
	}
	.text-input:focus {
		outline: none;
		box-shadow: inset 0 0 0 1px var(--tier-color);
	}
	.clear-btn {
		position: absolute;
		top: 50%;
		right: 4px;
		transform: translateY(-50%);
		background: none;
		border: 0;
		color: var(--outline-hud);
		font-size: 13px;
		cursor: pointer;
		padding: 0 3px;
	}
	.suggestions {
		display: flex;
		flex-direction: column;
		max-height: 160px;
		overflow-y: auto;
		background: var(--surface-lowest);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tier-color) 25%, transparent);
	}
	.suggest-row {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 4px 6px;
		background: none;
		border: 0;
		text-align: left;
		color: var(--on-surface);
		cursor: pointer;
	}
	.suggest-row.active {
		background: var(--gold-selected);
		box-shadow: inset 2px 0 0 var(--tier-color);
	}
	.suggest-name {
		font-size: var(--fs-meta);
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.tier-row {
		display: flex;
		gap: 2px;
	}
	.tier-btn {
		flex: 1;
		min-width: 0;
		padding: 3px 0;
		background: var(--surface-lowest);
		color: var(--btn-color);
		border: 0;
		font-size: 12px;
		font-weight: var(--fw-strong);
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		letter-spacing: 0;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--btn-color) 30%, transparent);
		cursor: pointer;
	}
	.tier-btn.active {
		background: var(--btn-color);
		color: hsl(var(--primary-foreground));
	}
	.qty-row {
		display: flex;
		flex-wrap: wrap; /* a very large amount pushes +5 / +10 onto a second line */
		align-items: center;
		gap: 3px;
	}
	.qty-btn {
		width: 22px;
		height: 22px;
		background: var(--surface-lowest);
		color: var(--tier-color);
		border: 0;
		font-size: 13px;
		font-weight: var(--fw-strong);
		cursor: pointer;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tier-color) 30%, transparent);
	}
	.qty-row :global(.qty-input) {
		flex: 1;
		min-width: 0;
		height: 22px;
		text-align: center;
		background: var(--surface-lowest);
		color: var(--on-surface);
		border: 0;
		font-size: 12.5px;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tier-color) 30%, transparent);
	}
	.qty-step {
		padding: 3px 6px;
		background: var(--surface-lowest);
		color: var(--tier-color);
		border: 0;
		font-size: 12px;
		font-family: 'IBM Plex Mono', ui-monospace, monospace;
		cursor: pointer;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tier-color) 25%, transparent);
	}
	.silver-preview {
		font-size: 12px;
		color: var(--tertiary);
		text-align: right;
	}
	.silver-rate {
		font-size: 11px;
		color: var(--outline-hud);
		margin-left: 4px;
	}
	.add-btn {
		width: 100%;
		padding: 6px 0;
		background: var(--gold-action);
		color: var(--gold-action-ink);
		border: 0;
		font-family: 'IBM Plex Sans', system-ui, sans-serif;
		font-weight: var(--fw-strong);
		font-size: 12px;
		letter-spacing: var(--ls-eyebrow);
		cursor: pointer;
	}
	.add-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
		box-shadow: none;
	}

	.header { border-bottom: 1px solid var(--gold-line); padding-bottom: 4px; }
	.title { flex-wrap: wrap; row-gap: 0; }
	.island-name { white-space: normal; overflow-wrap: anywhere; }
	.input-wrap .text-input { padding-right: 22px; }
	.text-input:focus-visible { outline: 2px solid var(--gold-ink); outline-offset: 1px; }
	.qty-step:hover, .qty-btn:hover { background: var(--gold-selected); }
	.silver-preview { font-weight: var(--fw-strong); font-variant-numeric: tabular-nums; }
	.add-btn:hover:not(:disabled) { filter: brightness(1.08); }
</style>
