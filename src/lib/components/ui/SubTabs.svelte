<script lang="ts">
	// Unified sub-tab row used across Crafting (icon + text), Grinding and
	// Bartering (text only). Segmented control: the active item takes the white
	// card ground and teal label. One style, everywhere — replaces the three
	// divergent pill styles.
	//
	// When the row does not fit its container it stays fully reachable with no
	// horizontal scrollbar:
	//   - every tab has an icon: inactive tabs collapse to their icon (the text
	//     stays in title + aria-label; icon sizes do not change), the active tab
	//     keeps its label;
	//   - any tab without an icon: the row wraps onto a second line.
	// If even the collapsed row is too wide, it wraps as well.
	//
	// The icons variant has one more step before it wraps (owner, 2026-12-14): full -> icons -> tight
	// (5 px side padding, 2 px gap; the 30 px icon is unchanged) -> wrap.
	import { flushSync } from "svelte";

	interface SubTabItem {
		id: string;
		label?: string;
		icon?: string;
		title?: string;
	}

	let {
		tabs,
		active,
		onSelect,
		variant = "default",
	}: {
		tabs: SubTabItem[];
		active: string;
		onSelect: (id: string) => void;
		// "icons": inactive tabs are always icon-only (30 px icon), the active tab
		// shows its label with a short expand; when the row would overflow, the
		// active label is hidden too (all icon-only). Wraps only if even the
		// icons do not fit. Everything else keeps the default behaviour.
		variant?: "default" | "icons";
	} = $props();
	const iconsVariant = $derived(variant === "icons");

	let rootEl = $state<HTMLDivElement | null>(null);
	let rowEl = $state<HTMLDivElement | null>(null);
	// "measuring" renders every label on one line so the natural width can be
	// read; it never reaches the screen (both flips happen before paint).
	let fit = $state<"full" | "measuring" | "icons" | "tight">("full");

	const canCollapse = $derived(!iconsVariant && tabs.length > 1 && tabs.every((t) => !!t.icon && !!t.label));

	// icons variant: the widths a row of N tabs needs. The icon-only widths come from the layout's own
	// numbers (30 px icon, side padding and gap per step, 3 px track padding), never from the DOM, so the
	// answer does not depend on the step the row is in now (no flip-flop between steps), and measuring
	// never touches the DOM state (the 150 ms expand is never cut short).
	const ICON = 30;
	const TRACK = 3;
	const STEP = { icons: { pad: 9, gap: 4 }, tight: { pad: 5, gap: 2 } } as const;
	function iconsWidth(count: number, step: keyof typeof STEP): number {
		const s = STEP[step];
		return TRACK * 2 + count * (ICON + s.pad * 2) + Math.max(0, count - 1) * s.gap;
	}
	// The width with the active label shown: icons-only plus that label's text (read from the DOM, where
	// it sits collapsed even while the label is closed) plus its 7 px margin.
	function neededWidthWithLabel(): number {
		if (!rowEl) return 0;
		const count = rowEl.querySelectorAll(":scope > .subtab").length;
		const inner = rowEl.querySelector<HTMLElement>(":scope > .subtab-active .subtab-label-inner");
		return iconsWidth(count, "icons") + (inner ? inner.scrollWidth + 7 : 0);
	}

	function measure() {
		if (!rootEl || !rowEl) return;
		if (iconsVariant) {
			// The root is often content-sized (a flex item), so its current width is
			// no answer. Give the row the width it wants, let the layout resolve what
			// the root really gets, then put the row back (no paint in between).
			const needed = neededWidthWithLabel();
			rowEl.style.width = `${Math.ceil(needed)}px`;
			const room = rootEl.clientWidth;
			rowEl.style.width = "";
			const count = rowEl.querySelectorAll(":scope > .subtab").length;
			const next = needed <= room + 1 ? "full" : iconsWidth(count, "icons") <= room + 1 ? "icons" : "tight";
			if (fit !== next) fit = next;
			return;
		}
		if (!canCollapse) {
			if (fit !== "full") fit = "full";
			return;
		}
		flushSync(() => {
			fit = "measuring";
		});
		const overflows = rowEl.scrollWidth > rootEl.clientWidth + 1;
		flushSync(() => {
			fit = overflows ? "icons" : "full";
		});
	}

	// Re-measure when the space changes (window resize, zoom, a sibling
	// reflowing) — observed on the parent, whose width our own mode switch
	// cannot change, so the observer never loops.
	$effect(() => {
		const parent = rootEl?.parentElement;
		if (!parent) return;
		const ro = new ResizeObserver(() => measure());
		ro.observe(parent);
		return () => ro.disconnect();
	});

	// …and when the content changes: a new active tab carries a different
	// label width, a locale switch changes every label. flushSync may not run
	// inside an effect, so the measure goes to a microtask (still before paint).
	$effect(() => {
		void active;
		void tabs.map((t) => `${t.label}${t.icon}`).join("|");
		queueMicrotask(measure);
	});
</script>

<div class="subtabs-fit" bind:this={rootEl}>
	<div class="subtabs-row fit-{fit}" class:variant-icons={iconsVariant} role="tablist" bind:this={rowEl}>
		{#each tabs as tab (tab.id)}
			{@const isActive = active === tab.id}
			<button
				type="button"
				role="tab"
				aria-selected={isActive}
				aria-label={tab.title ?? tab.label ?? tab.id}
				onclick={() => onSelect(tab.id)}
				title={tab.title ?? tab.label ?? tab.id}
				class="subtab {isActive ? 'subtab-active' : ''} {(fit === 'icons' || fit === 'tight') && !isActive ? 'subtab-icon-only' : ''}"
			>
				{#if tab.icon}<img src={tab.icon} alt="" class="subtab-icon" />{/if}
				{#if iconsVariant}
					{#if tab.label}<span class="subtab-label" class:open={isActive && fit !== "icons" && fit !== "tight"}><span class="subtab-label-inner">{tab.label}</span></span>{/if}
				{:else if tab.label && !(fit === "icons" && !isActive)}<span>{tab.label}</span>{/if}
			</button>
		{/each}
	</div>
</div>

<style>
	/* The root may shrink inside a flex parent (min-width: 0) and never grows
	   past its container, so its width is the room the row actually has. */
	.subtabs-fit {
		min-width: 0;
		max-width: 100%;
	}

	/* Segmented control — items on an #efece5 track, active item white with
	   teal text (spec: track padding 3 / radius 10, segments 5px 11px / 11px). */
	.subtabs-row {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: stretch;
		gap: 4px;
		max-width: 100%;
		box-sizing: border-box;
		padding: 3px;
		background: var(--track);
		border-radius: 10px;
	}
	.subtabs-row.fit-measuring {
		flex-wrap: nowrap;
		max-width: none;
	}
	/* flex: none on segments and icons: they never squeeze (icon sizes are
	   locked); the row collapses or wraps instead. */
	.subtab {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 5px 11px;
		font-family: "IBM Plex Sans", sans-serif;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		font-weight: var(--fw-body);
		white-space: nowrap;
		color: var(--ink-muted);
		background: transparent;
		border: none;
		border-radius: 7px;
		cursor: pointer;
		transition: color 0.15s, background 0.15s;
	}
	.subtab-icon-only {
		padding: 5px 9px;
	}
	.subtab:hover {
		color: var(--ink);
	}
	.subtab:hover.subtab-icon-only {
		background: var(--chip);
	}
	.subtab-active {
		color: var(--teal);
		background: var(--card-bg);
		font-weight: var(--fw-title);
	}
	.subtab-active:hover {
		color: var(--teal);
	}
	/* The ring sits inside the segment: the track around it is only 3 px. */
	.subtab:focus-visible {
		outline-offset: -2px !important;
	}
	/* Full-strength in every state: the active segment is already marked by the
	   white ground + teal label, so icons don't need a dimmed resting state. */
	.subtab-icon {
		flex: none;
		height: 19px;
		width: auto;
		object-fit: contain;
	}

	/* ── variant="icons": 30 px icons, the active tab's label expands ── */
	.variant-icons .subtab {
		gap: 0;
		padding: 3px 9px;
	}
	.variant-icons .subtab-icon {
		height: 30px;
		width: 30px;
	}
	/* The tight step: used only when the icons at the shipped spacing would wrap. */
	.variant-icons.fit-tight {
		gap: 2px;
	}
	.variant-icons.fit-tight .subtab {
		padding: 3px 5px;
	}
	/* grid 0fr -> 1fr animates the label's width without measuring it */
	.subtab-label {
		display: grid;
		grid-template-columns: 0fr;
		opacity: 0;
		transition: grid-template-columns 150ms ease, opacity 150ms ease, margin-left 150ms ease;
	}
	.subtab-label.open {
		grid-template-columns: 1fr;
		opacity: 1;
		margin-left: 7px;
	}
	.subtab-label-inner {
		overflow: hidden;
		min-width: 0;
	}
	@media (prefers-reduced-motion: reduce) {
		.subtab-label {
			transition: none;
		}
	}
</style>
