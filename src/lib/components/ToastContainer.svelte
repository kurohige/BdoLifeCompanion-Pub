<!--
	Toast stack. The message is ink; the tone rides on a small leading icon and
	the border tint (no side stripe, no coloured paragraph). The stack is always
	in the DOM as a polite live region so a toast that appears is announced;
	errors are role="alert" and interrupt.
-->
<script lang="ts">
	import { fly, fade } from "svelte/transition";
	import { toastStore, toastStackHeightStore, dismissToast, pauseToast, resumeToast, runToastAction } from "$lib/stores/toast";
	import { quitWarningStore } from "$lib/services/save-failure";
	import { viewModeStore } from "$lib/stores/view-mode";
	import { m } from "$lib/paraglide/messages";

	// The mini widget is lower than a toast, which would also cover its ✕, the very
	// button this message asks for: MiniMode draws it as a line of its own.
	const toasts = $derived($toastStore.filter((t) => $viewModeStore !== "mini" || t.id !== $quitWarningStore));

	const reduceMotion =
		typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

	// A toast with an action waits while it is hovered or holds focus. Two reasons can hold
	// it at once; the countdown resumes only when both are gone.
	let holds = $state<Record<string, { hover: boolean; focus: boolean }>>({});
	function setHold(id: string, kind: "hover" | "focus", on: boolean) {
		const was = holds[id] ? holds[id].hover || holds[id].focus : false;
		const next = { hover: holds[id]?.hover ?? false, focus: holds[id]?.focus ?? false, [kind]: on };
		holds[id] = next;
		const now = next.hover || next.focus;
		if (now && !was) pauseToast(id);
		else if (!now && was) resumeToast(id);
	}
	let stackHeight = $state(0);
	$effect(() => toastStackHeightStore.set(stackHeight));
	const isHeld = (id: string) => !!holds[id] && (holds[id].hover || holds[id].focus);
</script>

<div class="toast-stack in-{$viewModeStore}" aria-live="polite" bind:offsetHeight={stackHeight}>
	{#each toasts as toast (toast.id)}
		<div
			in:fly={{ x: 24, duration: reduceMotion ? 0 : 200 }}
			out:fade={{ duration: reduceMotion ? 0 : 150 }}
			class="toast tone-{toast.type}"
			role={toast.type === "error" ? "alert" : "status"}
			aria-atomic="true"
			class:held={isHeld(toast.id)}
			class:quit-warning={toast.id === $quitWarningStore}
			onmouseenter={() => toast.action && setHold(toast.id, "hover", true)}
			onmouseleave={() => toast.action && setHold(toast.id, "hover", false)}
			onfocusin={() => toast.action && setHold(toast.id, "focus", true)}
			onfocusout={() => toast.action && setHold(toast.id, "focus", false)}
		>
			<span class="toast-icon" aria-hidden="true">
				{#if toast.type === "success"}
					<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.4 5.8 10 11 4.2" /></svg>
				{:else if toast.type === "error"}
					<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="5.6" /><path d="M7 4.2v3.4" /><path d="M7 9.8v.01" stroke-width="2" /></svg>
				{:else}
					<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="5.6" /><path d="M7 6.4v3.6" /><path d="M7 4.2v.01" stroke-width="2" /></svg>
				{/if}
			</span>
			<span class="toast-message">{toast.message}</span>
			{#if toast.action}
				<button type="button" class="toast-action" onclick={() => runToastAction(toast.id)}>
					{toast.action.label}
				</button>
			{/if}
			<button
				type="button"
				class="toast-close"
				onclick={() => dismissToast(toast.id)}
				aria-label={m.toast_dismiss()}
				title={m.toast_dismiss()}
			>
				<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6" /></svg>
			</button>
			{#if toast.action}
				<span class="toast-bar" aria-hidden="true"><i style:animation-duration="{toast.duration}ms"></i></span>
			{/if}
		</div>
	{/each}
</div>

<style>
	.toast-stack {
		position: fixed;
		right: 16px;
		bottom: 16px;
		z-index: 50;
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: max-content;
		max-width: min(320px, calc(100vw - 32px));
		pointer-events: none;
	}
	/* In the widgets a toast is about as tall as the window. It leaves the window
	   buttons free, or the app could not be closed while one shows. */
	.in-medium {
		right: 44px;
		bottom: 8px;
		max-width: min(320px, calc(100vw - 52px));
	}
	.in-mini {
		right: 108px;
		bottom: 4px;
		max-width: calc(100vw - 112px);
	}

	.toast {
		pointer-events: auto;
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 8px 6px 8px 10px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
		box-shadow: var(--shadow-float);
		color: var(--ink);
	}
	.toast { position: relative; }
	.tone-success { border-color: var(--live-dot); }
	.tone-error { border-color: var(--rust-tint-border); }

	/* It may take the place of the same text: the flash says it is a new warning. */
	.quit-warning { animation: quit-flash 1s ease-out; }
	@keyframes quit-flash { from { background: var(--widget-alert-flash, #e2a590); } }
	@media (prefers-reduced-motion: reduce) { .quit-warning { animation: none; } }

	.toast-icon {
		flex: none;
		display: flex;
		margin-top: 1px;
		color: var(--ink-muted);
	}
	.tone-success .toast-icon { color: var(--teal); }
	.tone-error .toast-icon { color: var(--rust-ink); }

	.toast-message {
		flex: 1;
		min-width: 0;
		font-size: var(--fs-body);
		line-height: 1.4;
		overflow-wrap: anywhere;
	}

	.toast-action {
		flex: none;
		align-self: center;
		min-height: 24px;
		padding: 2px 8px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--teal);
		font: inherit;
		font-size: var(--fs-body);
		font-weight: 700;
		text-decoration: underline;
		cursor: pointer;
	}
	.toast-action:hover { background: var(--chip); }
	.toast-action:focus-visible { outline: 2px solid var(--teal); outline-offset: 1px; }

	/* Remaining time. Paused together with the countdown while held. */
	.toast-bar {
		position: absolute;
		left: 10px;
		right: 10px;
		bottom: 2px;
		height: 3px;
		border-radius: 2px;
		background: var(--track);
		overflow: hidden;
	}
	.toast-bar i {
		display: block;
		height: 100%;
		background: var(--teal);
		transform-origin: left;
		animation: toast-drain linear forwards;
	}
	.held .toast-bar i { animation-play-state: paused; }
	@keyframes toast-drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }
	@media (prefers-reduced-motion: reduce) { .toast-bar i { animation: none; } }

	.toast-close {
		flex: none;
		width: 22px;
		height: 22px;
		margin: -2px 0 -2px 2px;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--ink-faint);
		cursor: pointer;
		transition: background 0.15s, color 0.15s;
	}
	.toast-close:hover {
		background: var(--chip);
		color: var(--ink);
	}
</style>
