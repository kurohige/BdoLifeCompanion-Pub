<script lang="ts">
	import { Button, Input, QuantityInput } from "$lib/components/ui";
	import { ensureItemIndex, itemIndexStore } from "$lib/stores/item-info";
	import {
		finalizedExtraOutputs, searchExtraOutputs,
		type OutputDraft, type OutputIdentity, type PrimaryOutput,
	} from "$lib/services/craft-extra-outputs";
	import type { RecordedOutput } from "$lib/models/session-sharing";
	import { m } from "$lib/paraglide/messages";

	let { primary, initialOutputs = [], onchange, disabled = false }: {
		primary: PrimaryOutput;
		initialOutputs?: readonly RecordedOutput[];
		onchange: (outputs: RecordedOutput[] | null) => void;
		disabled?: boolean;
	} = $props();

	const uid = $props.id();
	let rows = $state<OutputDraft[]>([]);
	let initialized = false;
	let search = $state("");
	let searching = $state(false);
	const matches = $derived(
		searching ? searchExtraOutputs($itemIndexStore?.usage.values() ?? [], search, [primary, ...rows]) : [],
	);
	const outputs = $derived(finalizedExtraOutputs(rows, primary));

	// The draft is initialized once per editor. Callers key the component to replace the draft.
	$effect.pre(() => {
		if (initialized) return;
		rows = initialOutputs.map(({ count, ...item }) => ({ ...item, quantity: String(count) }));
		initialized = true;
	});

	$effect(() => onchange(outputs));

	function add(item: OutputIdentity) {
		rows = [...rows, { ...item, quantity: "" }];
		search = "";
		searching = false;
		requestAnimationFrame(() => document.getElementById(`${uid}-extra-${rows.length - 1}`)?.focus());
	}

	function openSearch() {
		searching = true;
		void ensureItemIndex();
		requestAnimationFrame(() => document.getElementById(`${uid}-search`)?.focus());
	}

	function closeSearch() {
		searching = false;
		search = "";
		requestAnimationFrame(() => document.getElementById(`${uid}-add`)?.focus());
	}

	function handleSearchKey(event: KeyboardEvent) {
		if (event.key === "Enter") event.preventDefault();
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeSearch();
		}
	}
</script>

<fieldset class="extra-outputs" {disabled}>
	<legend>{m.craft_extras_title()}</legend>
	{#each rows as row, index (row.itemId)}
		<div class="extra-row">
			<label for="{uid}-extra-{index}">{row.name}</label>
			<QuantityInput
				id="{uid}-extra-{index}"
				strictDigits
				value={row.quantity}
				oninput={(digits) => { row.quantity = digits; }}
				aria-label={m.craft_extras_quantity({ name: row.name })}
			/>
			<Button variant="ghost" size="sm" type="button" aria-label={m.craft_extras_remove_named({ name: row.name })}
				onclick={() => { rows = rows.filter((entry) => entry.itemId !== row.itemId); }}>
				{m.craft_extras_remove()}
			</Button>
		</div>
	{/each}
	{#if outputs === null}
		<p class="extra-note" role="status">{m.craft_extras_invalid()}</p>
	{/if}
	{#if searching}
		<label for="{uid}-search">{m.craft_extras_search()}</label>
		<Input id="{uid}-search" type="search" data-app-search bind:value={search} onkeydown={handleSearchKey} />
		{#if matches.length}
			<ul class="extra-options">
				{#each matches as item (item.itemId)}
					<li><Button variant="ghost" size="sm" type="button" onclick={() => add(item)}>{item.name}</Button></li>
				{/each}
			</ul>
		{:else if search.trim().length >= 2}
			<p class="extra-note" role="status">{m.craft_extras_no_matches()}</p>
		{/if}
		<Button variant="ghost" size="sm" type="button" onclick={closeSearch}>
			{m.crafting_logger_cancel()}
		</Button>
	{:else}
		<Button id="{uid}-add" variant="secondary" size="sm" type="button" onclick={openSearch}>{m.craft_extras_add()}</Button>
	{/if}
</fieldset>

<style>
	.extra-outputs {
		display: grid;
		gap: 6px;
		min-width: 0;
		margin: 0;
		padding: 6px 0;
		border: 0;
	}
	.extra-outputs legend { font-weight: var(--fw-title); }
	.extra-outputs > :global(button) { justify-self: start; }
	.extra-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(4rem, 0.5fr) auto;
		align-items: center;
		gap: 6px;
	}
	.extra-row :global(input) { min-width: 0; width: 100%; }
	.extra-row label { overflow-wrap: anywhere; }
	.extra-note { color: var(--ink-muted); margin: 0; }
	.extra-options {
		max-height: 12rem;
		overflow-y: auto;
		margin: 0;
		padding: 0;
		list-style: none;
	}
</style>
