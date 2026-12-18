<script lang="ts">
	// In-app confirmation for a bulk or irreversible action (same look as the Clear All Data
	// panel in Settings). Names what will be lost, Cancel is the safe default. Escape cancels,
	// focus moves to Cancel on open and returns to whatever had it (the trigger) on close.
	import { onMount } from "svelte";
	import Button from "./Button.svelte";

	let {
		message,
		confirmLabel,
		cancelLabel,
		onConfirm,
		onCancel,
	}: {
		message: string;
		confirmLabel: string;
		cancelLabel: string;
		onConfirm: () => void;
		onCancel: () => void;
	} = $props();

	let panel = $state<HTMLDivElement | null>(null);
	const textId = `confirm-panel-${Math.random().toString(36).slice(2, 8)}`;

	onMount(() => {
		const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		panel?.querySelector("button")?.focus();
		return () => {
			if (trigger?.isConnected) trigger.focus();
		};
	});

	function onKey(e: KeyboardEvent) {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			onCancel();
		}
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="paper-card rounded p-2 border border-destructive space-y-1.5" role="alertdialog" aria-labelledby={textId} tabindex="-1" onkeydown={onKey} bind:this={panel}>
	<p id={textId} class="text-fs-body text-foreground whitespace-pre-line">{message}</p>
	<div class="flex gap-2 justify-end flex-wrap">
		<Button variant="ghost" size="sm" onclick={onCancel}>{cancelLabel}</Button>
		<Button variant="danger" size="sm" onclick={onConfirm}>{confirmLabel}</Button>
	</div>
</div>
