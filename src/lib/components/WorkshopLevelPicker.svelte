<!--
	A house's workshop level (My workshops panel, docs/mockups/workshops artboards 4-5): "—" (not mine) then
	1 … maxLevel, on the SubTabs segmented look. A radiogroup: one tab stop, the arrow keys move and pick,
	Home / End jump to the ends. Each pick saves at once (the parent's onPick); there is no Save button.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";

	let {
		label,
		maxLevel,
		value,
		onPick,
	}: {
		/** The group's accessible name (the house). */
		label: string;
		maxLevel: number;
		/** The level that counts (already capped at maxLevel), or null for "not mine". */
		value: number | null;
		onPick: (level: number | null) => void;
	} = $props();

	// Segment values in order: null ("—"), then 1..maxLevel.
	const options = $derived<(number | null)[]>([null, ...Array.from({ length: Math.max(0, maxLevel) }, (_, i) => i + 1)]);
	const selectedIndex = $derived(Math.max(0, options.indexOf(value)));

	let groupEl: HTMLDivElement | null = $state(null);

	function pickAt(index: number) {
		const i = Math.max(0, Math.min(index, options.length - 1));
		const next = options[i];
		if (next !== value) onPick(next);
		const el = groupEl?.querySelectorAll<HTMLButtonElement>("[role=radio]")[i];
		el?.focus();
	}

	function handleKeydown(e: KeyboardEvent) {
		let target: number | null = null;
		if (e.key === "ArrowRight" || e.key === "ArrowDown") target = (selectedIndex + 1) % options.length;
		else if (e.key === "ArrowLeft" || e.key === "ArrowUp") target = (selectedIndex - 1 + options.length) % options.length;
		else if (e.key === "Home") target = 0;
		else if (e.key === "End") target = options.length - 1;
		if (target === null) return;
		e.preventDefault();
		pickAt(target);
	}
</script>

<div class="lvl" role="radiogroup" aria-label={label} tabindex="-1" bind:this={groupEl} onkeydown={handleKeydown}>
	{#each options as option, i (option ?? "none")}
		{@const checked = i === selectedIndex}
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			tabindex={checked ? 0 : -1}
			class="seg {checked ? 'seg-on' : ''}"
			aria-label={option === null ? m.my_workshops_level_none() : m.my_workshops_level({ level: option })}
			title={option === null ? m.my_workshops_level_none() : m.my_workshops_level({ level: option })}
			onclick={() => pickAt(i)}
		>{option === null ? "—" : option}</button>
	{/each}
</div>

<style>
	/* The SubTabs segmented look: a track, the picked segment on the white card ground with teal text. */
	.lvl {
		display: inline-flex;
		flex: none;
		gap: 2px;
		padding: 3px;
		background: var(--track);
		border-radius: 10px;
	}
	.lvl:focus { outline: none; }
	/* Never narrower than its segments: 28 px each (26 px in the tight column). */
	.seg {
		flex: none;
		width: 28px;
		padding: 3px 0;
		text-align: center;
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--ink-muted);
		background: transparent;
		border: none;
		border-radius: 7px;
		cursor: pointer;
		transition: color 0.15s, background 0.15s;
	}
	.seg:hover { background: var(--gold-wash); color: var(--ink); }
	.seg-on,
	.seg-on:hover {
		color: var(--gold-ink);
		box-shadow: inset 0 0 0 1px var(--gold-ink);
		background: var(--card-bg);
		font-weight: var(--fw-title);
	}
	/* The ring sits inside the segment: the track around it is only 3 px. */
	.seg:focus-visible { outline-offset: -2px !important; }
	@container crafting (max-width: 330px) {
		.seg { width: 26px; }
	}
</style>
