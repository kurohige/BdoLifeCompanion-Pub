<!--
	Keeps an error inside the part of the window it happened in. Since SvelteKit 3
	an error while a component renders (or in an effect) replaces the whole window
	with +error.svelte: no rail, no title bar, no ✕. Every screen, sub-tab, widget
	and side panel sits in one of these, so the rest goes on working.

	shape "page": a card in place of the screen. "mini" and "medium": the whole
	widget, with its window buttons. "window": the scratchpad or the note editor,
	transparent windows that would be left with nothing to see or close. "part": a
	strip or panel, which disappears and says so in a toast.

	resetKey: what the user changes to go elsewhere (the active tab). When it
	changes, a failed guard tries again; a working one is not rebuilt.

	The error itself is in the console: SvelteKit logs it before it gets here.
-->
<script lang="ts">
	import { tick, untrack, type Snippet } from "svelte";
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { showToast } from "$lib/stores/toast";
	import { m } from "$lib/paraglide/messages";
	import Button from "./ui/Button.svelte";
	import WindowControls from "./ui/WindowControls.svelte";

	let { shape = "page", resetKey, onfailure, children }: {
		shape?: "page" | "mini" | "medium" | "window" | "part";
		resetKey?: unknown;
		onfailure?: () => void;
		children: Snippet;
	} = $props();

	let retry: (() => void) | null = null;
	let told = false;

	function onerror(_: unknown, reset: () => void) {
		retry = reset;
		onfailure?.();
		if (shape === "part" && !told) {
			told = true;
			showToast(m.chrome_guard_part(), "error", 10000);
		}
	}

	function again() {
		const reset = retry;
		if (!reset) return;
		retry = null;
		reset();
		// Back to work: a later failure is news again. Still failing is not.
		void tick().then(() => {
			if (!retry) told = false;
		});
	}

	function startDrag(e: MouseEvent) {
		if (shape === "page" || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
		void getCurrentWindow().startDragging();
	}

	$effect(() => {
		void resetKey;
		untrack(again);
	});
</script>

<svelte:boundary {onerror}>
	{@render children()}

	{#snippet failed()}
		{#if shape === "page"}
			<div class="guard guard-page" role="alert">
				<p class="guard-title">{m.chrome_guard_title()}</p>
				<p class="guard-hint">{m.chrome_guard_hint()}</p>
				<div><Button size="sm" onclick={again}>{m.chrome_guard_retry()}</Button></div>
			</div>
		{:else if shape === "window"}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div class="guard guard-window" role="alert" onmousedown={startDrag}>
				<p class="guard-title">{m.chrome_guard_window_title()}</p>
				<p class="guard-hint">{m.chrome_guard_window_hint()}</p>
				<div class="guard-actions">
					<Button size="sm" onclick={again}>{m.chrome_guard_retry()}</Button>
					<Button size="sm" onclick={() => void getCurrentWindow().close()}>{m.chrome_titlebar_close_title()}</Button>
				</div>
			</div>
		{:else if shape !== "part"}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div class="guard guard-{shape}" role="alert" onmousedown={startDrag}>
				<p class="guard-title">{m.chrome_guard_title()}</p>
				<Button size="sm" onclick={again}>{m.chrome_guard_retry()}</Button>
				<WindowControls variant={shape} />
			</div>
		{/if}
	{/snippet}
</svelte:boundary>

<style>
	.guard {
		box-sizing: border-box;
		color: var(--ink);
		font-family: 'IBM Plex Sans', sans-serif;
	}
	.guard p { margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
	.guard-title {
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		font-weight: var(--fw-title);
	}
	.guard-hint {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
		color: var(--ink-mid);
	}
	.guard-page {
		order: 5; /* below the page head on Crafting, whose slots are ordered */
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: calc(100% - 24px);
		max-width: 360px;
		margin: 12px auto;
		padding: 12px 14px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
	}
	.guard-window {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
		overflow: auto;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 14px;
		cursor: move;
		user-select: none;
	}
	.guard-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.guard-mini,
	.guard-medium {
		display: flex;
		align-items: center;
		width: 100%;
		height: 100%;
		overflow: hidden;
		background: var(--overlay-paper);
		box-shadow: var(--shadow-overlay);
		cursor: move;
		user-select: none;
	}
	.guard-mini .guard-title,
	.guard-medium .guard-title { flex: 1; min-width: 0; }
	.guard-mini { gap: 6px; padding: 0 8px 0 12px; border-radius: 8px; }
	.guard-mini .guard-title { font-size: 11px; line-height: 15px; }
	.guard-medium { gap: 10px; padding: 6px 6px 6px 16px; border-radius: 10px; }
</style>
