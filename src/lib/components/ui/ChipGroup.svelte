<script lang="ts">
	// Chip group for picking ONE range or filter value ("track = a screen, chip = a filter").
	// Views stay on SubTabs. Radiogroup semantics: one tab stop (the checked chip), arrow keys
	// move and select, Home/End jump. Look matches the Crafting filter chips (.tag-pill / .fchip):
	// round, --chip ground, teal tint when on. Chips wrap onto a second line instead of squeezing.
	// look="track" draws the same group as the segmented control of SubTabs (Dashboard, 2026-12-16).
	interface ChipItem {
		id: string;
		label: string;
		title?: string;
	}

	let {
		items,
		value,
		onSelect,
		label,
		look = "chips",
	}: {
		items: ChipItem[];
		value: string;
		onSelect: (id: string) => void;
		/** Accessible name of the group (e.g. "Range"). */
		label: string;
		look?: "chips" | "track";
	} = $props();

	let rootEl = $state<HTMLDivElement | null>(null);

	function onKey(e: KeyboardEvent, index: number) {
		let next = -1;
		if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % items.length;
		else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = items.length - 1;
		if (next < 0) return;
		e.preventDefault();
		onSelect(items[next].id);
		queueMicrotask(() => rootEl?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus());
	}
</script>

<div class="chip-group" class:track={look === "track"} role="radiogroup" aria-label={label} bind:this={rootEl}>
	{#each items as item, i (item.id)}
		{@const on = item.id === value}
		<button
			type="button"
			role="radio"
			aria-checked={on}
			tabindex={on ? 0 : -1}
			title={item.title ?? item.label}
			class="chip {on ? 'chip-on' : ''}"
			onclick={() => onSelect(item.id)}
			onkeydown={(e) => onKey(e, i)}
		>{item.label}</button>
	{/each}
</div>

<style>
	.chip-group {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		min-width: 0;
	}
	.chip {
		flex: none;
		padding: 3px 10px;
		background: var(--chip);
		color: var(--ink-muted);
		border: none;
		border-radius: 999px;
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) "IBM Plex Sans", sans-serif;
		white-space: nowrap;
		cursor: pointer;
	}
	.chip:hover {
		color: var(--ink);
	}
	.chip-on,
	.chip-on:hover {
		background: var(--teal-tint);
		color: var(--teal);
	}
	.track {
		display: inline-flex;
		gap: 4px;
		max-width: 100%;
		padding: 3px;
		background: var(--track);
		border-radius: 10px;
	}
	.track .chip {
		padding: 5px 11px;
		background: transparent;
		border-radius: 7px;
		font-weight: var(--fw-body);
	}
	.track .chip-on,
	.track .chip-on:hover {
		background: var(--card-bg);
		font-weight: var(--fw-title);
	}
	/* The ring sits inside the segment: the track around it is only 3 px. */
	.track .chip:focus-visible {
		outline-offset: -2px !important;
	}
</style>
