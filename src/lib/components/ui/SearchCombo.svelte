<!--
	A search box with a list of matches under it. The screen gives the rows and draws them; this
	owns the rest: when the list is open, the highlight, the keys (arrows, Home/End, Enter, Escape),
	keeping the highlighted row in view, and the combobox roles.

	Per-screen looks go in as custom properties: --combo-list-height, --combo-row-pad,
	--combo-row-gap, --combo-divider and --combo-focus-offset (negative where the screen clips its edge).
-->
<script lang="ts" generics="T">
	import type { Snippet } from "svelte";
	import { goalListKey, goalListTyped } from "$lib/services/goal-search";

	interface Props {
		/** Id of the input. The list is `<id>-listbox`, its rows `<id>-row-<n>`. */
		id: string;
		value: string;
		rows: readonly T[];
		keyOf: (item: T) => string | number;
		onPick: (item: T) => void;
		row: Snippet<[T]>;
		placeholder: string;
		/** Leave out when the screen has its own `<label for={id}>`. */
		label?: string;
		/** Shown when nothing matches. Without it an empty list stays hidden. */
		emptyText?: string;
		/** The list needs at least this much text. */
		minChars?: number;
		/** Text of the current pick. The list does not open again on that same text. */
		picked?: string | null;
		/** Adds the clear button. The text is already empty when this runs. */
		onClear?: () => void;
		clearLabel?: string;
	}

	let {
		id,
		value = $bindable(),
		rows,
		keyOf,
		onPick,
		row,
		placeholder,
		label,
		emptyText,
		minChars = 0,
		picked = null,
		onClear,
		clearLabel,
	}: Props = $props();

	let open = $state(false);
	let index = $state(0);
	let inputEl = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLDivElement | null>(null);

	const active = $derived(Math.min(index, Math.max(rows.length - 1, 0)));
	const visible = $derived(open && value.trim().length >= minChars && (rows.length > 0 || !!emptyText));
	const clearable = $derived(!!onClear && (value !== "" || picked !== null));

	$effect(() => {
		const at = active;
		if (!visible || !listEl) return;
		const frame = requestAnimationFrame(() => {
			listEl?.querySelector(`[data-idx="${at}"]`)?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	});

	/** Back to the box, on the first row. */
	export function focus() {
		index = 0;
		inputEl?.focus();
	}

	function openList() {
		open = picked === null || value !== picked;
	}

	function pick(item: T) {
		open = false;
		index = 0;
		onPick(item);
	}

	function clear() {
		value = "";
		onClear?.();
		focus();
	}

	function onKeyDown(e: KeyboardEvent) {
		// A held Enter picks once, not again on whatever the list shows next.
		if (e.key === "Enter" && e.repeat) return e.preventDefault();
		if (e.key === "Escape" && visible && !e.isComposing) {
			// Closes the list only, not also the panel or box behind it.
			e.preventDefault();
			e.stopPropagation();
			open = false;
			return;
		}
		const hit = goalListKey({ open, index: active }, e.key, rows.length, e);
		if (!hit) return;
		e.preventDefault();
		open = hit.state.open;
		index = hit.state.index;
		if (hit.pick !== undefined) pick(rows[hit.pick]);
	}
</script>

<div class="combo">
	<input
		{id}
		bind:this={inputEl}
		bind:value
		type="text"
		class:has-clear={clearable}
		onfocus={openList}
		onclick={openList}
		oninput={() => ({ open, index } = goalListTyped())}
		onblur={() => (open = false)}
		onkeydown={onKeyDown}
		data-app-search
		autocomplete="off"
		{placeholder}
		aria-label={label}
		role="combobox"
		aria-expanded={visible && rows.length > 0}
		aria-autocomplete="list"
		aria-controls={visible ? `${id}-listbox` : undefined}
		aria-activedescendant={visible && rows.length > 0 ? `${id}-row-${active}` : undefined}
	/>
	{#if clearable}
		<button type="button" class="clear" onclick={clear} aria-label={clearLabel}>
			<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
				<path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
			</svg>
		</button>
	{/if}
	{#if visible}
		<!-- A press in the list, its scrollbar included, leaves the focus in the box: losing it closes the list. -->
		<div bind:this={listEl} id="{id}-listbox" role="listbox" tabindex="-1" class="list paper-dropdown" onmousedown={(e) => e.preventDefault()}>
			{#each rows as item, i (keyOf(item))}
				<!-- mousemove, not mouseenter: a list that changes under a resting mouse must not move the highlight. -->
				<button
					id="{id}-row-{i}"
					type="button"
					role="option"
					tabindex="-1"
					aria-selected={i === active}
					data-idx={i}
					class="opt"
					class:active={i === active}
					onclick={() => pick(item)}
					onmousemove={() => (index = i)}
				>
					{@render row(item)}
				</button>
			{:else}
				<div class="none">{emptyText}</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.combo {
		position: relative;
		flex: none;
		z-index: 30;
	}
	input {
		width: 100%;
		padding: 4px 8px;
		background: hsl(var(--input));
		color: hsl(var(--foreground));
		border: 1px solid var(--gold-line);
		border-radius: 4px;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	input.has-clear { padding-right: 30px; }
	input:focus-visible {
		outline: 2px solid var(--gold-ink);
		outline-offset: var(--combo-focus-offset, 1px);
	}
	.clear {
		position: absolute;
		top: 50%;
		right: 4px;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--ink-muted);
		cursor: pointer;
	}
	.clear:hover { background: var(--surface-container); color: var(--on-surface); }
	.clear:focus-visible { outline: 2px solid hsl(var(--primary)); }
	.list {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		margin-top: 2px;
		max-height: var(--combo-list-height, 240px);
		overflow-y: auto;
		border-color: var(--gold-line);
	}
	.opt {
		display: flex;
		align-items: center;
		gap: var(--combo-row-gap, 6px);
		width: 100%;
		min-width: 0;
		padding: var(--combo-row-pad, 4px) 8px;
		background: none;
		border: 0;
		text-align: left;
		color: var(--on-surface);
		cursor: pointer;
		font-size: var(--fs-body);
		line-height: var(--lh-body);
	}
	.opt + .opt { border-top: var(--combo-divider, 0); }
	.opt.active {
		background: var(--gold-selected);
		box-shadow: inset 3px 0 var(--gold-ink);
	}
	.none {
		padding: 6px 8px;
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
</style>
