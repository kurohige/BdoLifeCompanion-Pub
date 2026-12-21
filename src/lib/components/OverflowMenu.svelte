<script lang="ts">
	// Small "more actions" menu: a button that opens a list of actions.
	// Keyboard: Enter/Space/ArrowDown opens, arrows move, Escape closes and
	// returns focus to the button, a click outside closes.
	export interface OverflowItem {
		label: string;
		onclick: () => void;
		title?: string;
		danger?: boolean;
		disabled?: boolean;
		/** Only listed when the container is tight (<= 330px); wide layouts show the action as a button instead. */
		tightOnly?: boolean;
	}

	interface Props {
		items: OverflowItem[];
		label: string;
	}

	let { items, label }: Props = $props();

	let open = $state(false);
	let root: HTMLDivElement | undefined = $state();
	let trigger: HTMLButtonElement | undefined = $state();
	let menuEl: HTMLDivElement | undefined = $state();

	function focusables(): HTMLButtonElement[] {
		if (!menuEl) return [];
		return Array.from(menuEl.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).filter(
			(b) => b.offsetParent !== null,
		);
	}

	async function openMenu(focusFirst: boolean) {
		open = true;
		if (focusFirst) {
			await Promise.resolve();
			queueMicrotask(() => focusables()[0]?.focus());
		}
	}

	function close(returnFocus: boolean) {
		open = false;
		if (returnFocus) trigger?.focus();
	}

	function onTriggerKey(e: KeyboardEvent) {
		// A pointer click leaves focus on the trigger, outside the menu's key handler.
		if (open && e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			close(true);
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			openMenu(true);
		}
	}

	function onMenuKey(e: KeyboardEvent) {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			close(true);
			return;
		}
		const list = focusables();
		const i = list.indexOf(document.activeElement as HTMLButtonElement);
		if (e.key === "ArrowDown") {
			e.preventDefault();
			list[(i + 1) % list.length]?.focus();
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			list[(i - 1 + list.length) % list.length]?.focus();
		} else if (e.key === "Home") {
			e.preventDefault();
			list[0]?.focus();
		} else if (e.key === "End") {
			e.preventDefault();
			list[list.length - 1]?.focus();
		} else if (e.key === "Tab") {
			close(false);
		}
	}

	function onWindowPointer(e: PointerEvent) {
		if (open && root && !root.contains(e.target as Node)) open = false;
	}

	function pick(item: OverflowItem) {
		close(true);
		item.onclick();
	}
</script>

<svelte:window onpointerdown={onWindowPointer} />

<div class="overflow-root" bind:this={root}>
	<button
		bind:this={trigger}
		type="button"
		class="overflow-trigger"
		aria-haspopup="menu"
		aria-expanded={open}
		aria-label={label}
		title={label}
		onclick={(event) => (open ? close(false) : openMenu(event.detail === 0))}
		onkeydown={onTriggerKey}
	>
		<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
			<circle cx="3" cy="8" r="1.4" />
			<circle cx="8" cy="8" r="1.4" />
			<circle cx="13" cy="8" r="1.4" />
		</svg>
	</button>
	{#if open}
		<!-- svelte-ignore a11y_interactive_supports_focus -->
		<div class="overflow-menu paper-dropdown" role="menu" bind:this={menuEl} onkeydown={onMenuKey}>
			{#each items as item (item.label)}
				<button
					type="button"
					role="menuitem"
					class="overflow-item"
					class:danger={item.danger}
					class:tight-only={item.tightOnly}
					title={item.title}
					disabled={item.disabled}
					onclick={() => pick(item)}
				>
					{item.label}
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.overflow-root {
		position: relative;
		display: inline-block;
	}
	.overflow-trigger {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 28px;
		min-width: 28px;
		padding: 0 6px;
		border-radius: 6px;
		border: 1px solid hsl(var(--border));
		background: transparent;
		color: var(--ink-muted, hsl(var(--foreground)));
		cursor: pointer;
	}
	.overflow-trigger:hover,
	.overflow-trigger[aria-expanded="true"] {
		background: hsl(var(--secondary));
		color: hsl(var(--foreground));
	}
	.overflow-trigger:focus-visible,
	.overflow-item:focus-visible {
		outline: 2px solid hsl(var(--primary));
		outline-offset: 1px;
	}
	.overflow-menu {
		position: absolute;
		right: 0;
		top: calc(100% + 4px);
		z-index: 30;
		min-width: 11rem;
		max-width: 16rem;
		padding: 4px;
		border-radius: 8px;
		display: flex;
		flex-direction: column;
	}
	.overflow-item {
		text-align: left;
		padding: 6px 10px;
		border-radius: 5px;
		font-size: var(--fs-body); line-height: var(--lh-body);
		background: transparent;
		color: hsl(var(--foreground));
		cursor: pointer;
		white-space: normal;
	}
	.overflow-item:hover:not(:disabled),
	.overflow-item:focus-visible {
		background: hsl(var(--secondary));
	}
	.overflow-item.danger {
		color: hsl(var(--destructive));
	}
	.overflow-item:disabled {
		cursor: not-allowed;
		color: var(--ink-muted, hsl(var(--foreground)));
	}
	.overflow-item.tight-only {
		display: none;
	}
	@container (max-width: 330px) {
		.overflow-item.tight-only {
			display: block;
		}
	}
</style>
