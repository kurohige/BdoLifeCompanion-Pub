<!--
	Shown in the detached scratchpad and the note editor while the window is held
	open because its last change could not be saved (services/window-close.ts).
	It takes its own room under the header and covers nothing: the text stays
	there to edit, select and copy. Renders nothing the rest of the time.
-->
<script lang="ts">
	import { onDestroy } from "svelte";
	import { closeBlockStore, closeBusyStore, requestClose, closeWithoutSaving } from "$lib/services/window-close";
	import { createArmConfirm } from "$lib/utils/arm-confirm";
	import { m } from "$lib/paraglide/messages";

	const message = $derived.by(() => {
		const block = $closeBlockStore;
		if (!block) return "";
		if (block.reason === "slow") return m.notes_unsaved_slow();
		return block.tries > 1 ? m.notes_unsaved_failed_again() : m.notes_unsaved_failed();
	});

	// Losing the change takes two presses; moving away or 3 s cancels the first.
	let armed = $state(false);
	const arm = createArmConfirm((id) => (armed = id !== null));
	onDestroy(() => arm.disarm());

	function saveAndClose() {
		arm.disarm();
		void requestClose();
	}
	function discardPress() {
		if (arm.press("discard")) void closeWithoutSaving();
	}
</script>

{#if $closeBlockStore}
	<div class="unsaved">
		<p class="unsaved-text" role="alert">{message}</p>
		<!-- Fixed cells: the buttons do not move when a label changes, so the
		     second press always lands on the button the first one armed. -->
		<div class="unsaved-actions">
			<button type="button" class="unsaved-btn unsaved-save" onclick={saveAndClose} disabled={$closeBusyStore}>
				{$closeBusyStore ? m.notes_unsaved_saving() : m.notes_unsaved_save_close()}
			</button>
			<button
				type="button"
				class="unsaved-btn unsaved-discard"
				class:unsaved-armed={armed}
				onclick={discardPress}
				onblur={() => arm.disarm()}
			>
				{armed ? m.notes_unsaved_discard_armed() : m.notes_unsaved_discard()}
			</button>
		</div>
	</div>
{/if}

<style>
	.unsaved {
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 13px;
		background: var(--rust-tint);
		border-bottom: 1px solid var(--rust-tint-border);
	}
	.unsaved-text {
		margin: 0;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--rust-deep);
		overflow-wrap: anywhere;
	}
	.unsaved-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 6px;
	}
	.unsaved-btn {
		min-width: 0;
		min-height: 30px;
		padding: 4px 8px;
		border: 1px solid transparent;
		border-radius: 8px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		cursor: pointer;
	}
	.unsaved-btn:focus-visible {
		outline: 2px solid var(--teal);
		outline-offset: 1px;
	}
	.unsaved-save {
		background: var(--teal);
		color: #fff;
	}
	.unsaved-save:disabled { cursor: default; }
	.unsaved-discard {
		background: var(--card-bg);
		border-color: var(--rust-tint-border);
		color: var(--rust-ink);
	}
	.unsaved-armed {
		background: var(--rust);
		border-color: var(--rust);
		color: #fff;
	}

	/* A pad shrunk to its smallest is about 190 px high: the buttons must stay
	   inside the window, so the message gives up lines there. */
	@media (max-height: 260px) {
		.unsaved { gap: 5px; padding: 6px 10px; }
		.unsaved-text {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			overflow: hidden;
		}
	}
</style>
