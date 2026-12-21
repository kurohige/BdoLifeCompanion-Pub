<script lang="ts">
	import { tick, type Snippet } from "svelte";
	import { m } from "$lib/paraglide/messages";

	let { children, controls, element = $bindable(), detached = false, popOut, showMap, dockMap }: {
		children: Snippet;
		detached?: boolean;
		popOut?: () => void;
		showMap?: () => void;
		dockMap?: () => void;
		controls: Snippet;
		element?: HTMLDialogElement;
	} = $props();

	let expanded = $state(false);
	let toggleButton: HTMLButtonElement | undefined = $state();
	let popButton: HTMLButtonElement | undefined = $state();
	let wasDetached = false;
	let restoreFocus = false;

	$effect(() => {
		if (detached) {
			if (expanded && element) {
				element.close();
				expanded = false;
				element.show();
			}
			wasDetached = true;
		} else if (wasDetached) {
			wasDetached = false;
			if (restoreFocus) void tick().then(() => popButton?.focus({ preventScroll: true }));
			restoreFocus = false;
		}
	});

	function pop() {
		restoreFocus = true;
		popOut?.();
	}

	function toggle() {
		if (!element) return;
		element.close();
		expanded = !expanded;
		if (expanded) element.showModal();
		else element.show();
		toggleButton?.focus({ preventScroll: true });
	}

	function cancel(event: Event) {
		event.preventDefault();
		if (expanded) toggle();
	}
</script>

<dialog open class:detached bind:this={element} oncancel={cancel} aria-label={m.bartering_map_view_label()}>
	{@render children()}
	<div class="map-toolbar">
		{#if detached}
			<button class="text-button" type="button" onclick={showMap}>{m.map_show()}</button>
			<button class="text-button" type="button" onclick={dockMap}>{m.map_dock()}</button>
		{:else}
			<button
				type="button"
				bind:this={toggleButton}
				onclick={toggle}
				aria-label={expanded ? m.map_restore() : m.map_expand()}
				title={expanded ? m.map_restore() : m.map_expand()}
			>
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
					stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					{#if expanded}
						<path d="M3 9h6V3m12 6h-6V3M3 15h6v6m12-6h-6v6" />
					{:else}
						<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />
					{/if}
				</svg>
			</button>
			{#if popOut}
				<button type="button" bind:this={popButton} onclick={pop}
					aria-label={m.map_pop_out()} title={m.map_pop_out()}>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
						stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="M13 5h6v6m0-6-9 9m7-1v6H5V7h6" />
					</svg>
				</button>
			{/if}
			{@render controls()}
		{/if}
	</div>
</dialog>

<style>
	dialog {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		max-width: none;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		overflow: hidden;
		background: var(--surface-lowest);
		color: var(--on-surface);
		container: map / inline-size;
	}
	dialog.detached {
		position: relative;
		display: flex;
		flex-direction: column;
		height: auto;
	}
	.detached .map-toolbar {
		position: static;
		order: -1;
		padding: 6px 8px;
	}
	dialog:modal {
		position: fixed;
	}
	.map-toolbar {
		position: absolute;
		top: 8px;
		left: 8px;
		z-index: 12;
		display: flex;
		align-items: center;
		gap: 6px;
	}
	button {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: 1px solid var(--outline-variant);
		border-radius: 8px;
		background: var(--surface-lowest);
		cursor: pointer;
	}
	.text-button {
		width: auto;
		padding-inline: 8px;
		white-space: nowrap;
	}
	button:hover {
		background: var(--surface-low);
	}
</style>
