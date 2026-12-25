<script lang="ts">
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { appVersionStore } from "$lib/stores";
	import { notesStore } from "$lib/stores/notes";
	import { settingsStore, setScratchpadOpen } from "$lib/stores/settings";
	import { focusScratchpadWindow } from "$lib/services/scratchpad-window";
	import { newNoteHotkeyStore } from "$lib/services/hotkey-status";
	import { appSearchOpenStore } from "$lib/stores/ui-state";
	import { tickStore } from "$lib/stores/boss-timer";
	import { isOverdue } from "$lib/utils/note-format";
	import WindowControls from "./ui/WindowControls.svelte";
	import { m } from "$lib/paraglide/messages";

	/** The app still loads. No pad button then: it would change the pad's settings before they are read. */
	let { starting = false }: { starting?: boolean } = $props();

	const appWindow = getCurrentWindow();

	async function startDrag(e: MouseEvent) {
		if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
			await appWindow.startDragging();
		}
	}

	// Orange dot only while a reminder is actually due (spec 5b), on a note of any type.
	const reminderDue = $derived($notesStore.some((n) => isOverdue(n, $tickStore)));
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_no_redundant_roles -- explicit role="banner" required for the mousedown handler (a11y_no_static_element_interactions) -->
<header
	role="banner"
	onmousedown={startDrag}
	class="titlebar"
>
	<!-- Logo + Title + Version -->
	<div class="flex items-center gap-2.5 min-w-0 overflow-hidden">
		<img src="/logo.png" alt="" class="w-[18px] h-[18px] flex-none object-contain pointer-events-none" />
		<span class="titlebar-name pointer-events-none">Life Companion</span>
		<span class="titlebar-version pointer-events-none">{$appVersionStore}</span>
	</div>

	<!-- flex-none: in a narrow window the title is cut, never the ✕. -->
	<div class="flex items-center gap-3 flex-none pointer-events-auto">
		{#if !starting}
			<button
				type="button"
				class="search-btn"
				onclick={() => appSearchOpenStore.set(true)}
				title={m.app_search_open()}
				aria-label={m.app_search_label()}
				aria-keyshortcuts="Control+K"
				aria-haspopup="dialog"
			>
				<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.8" /><path d="M10.4 10.4 14.5 14.5" /></svg>
			</button>
			<button
				type="button"
				class="pad-pill {$settingsStore.scratchpad_detached ? 'pad-pill-detached' : ''}"
				onclick={() => {
					if ($settingsStore.scratchpad_detached) {
						void focusScratchpadWindow();
					} else {
						setScratchpadOpen(!$settingsStore.scratchpad_open);
					}
				}}
				title={$newNoteHotkeyStore ? m.scratchpad_pill_title_global() : m.scratchpad_pill_title()}
				aria-pressed={$settingsStore.scratchpad_open}
			>
				<span class="pill-glyph" aria-hidden="true"><span class="glyph-line l1"></span><span class="glyph-line l2"></span></span>
				{#if $settingsStore.scratchpad_detached}
					<span class="pill-detach-glyph" aria-hidden="true"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="5.5" y="1.5" width="9" height="9" rx="1"/><path d="M3.5 5.5h-1v9h9v-1"/></svg></span>
				{/if}
				<span class="pill-count">{$notesStore.length}</span>
				{#if reminderDue}
					<span class="pill-dot" aria-hidden="true"></span>
				{/if}
				{#if $settingsStore.scratchpad_detached && $newNoteHotkeyStore}
					<!-- B5: detached, the pill is the only trace of the pad in this
					     window, so it names the key that reaches the pad from the
					     game. Only while this session holds the key. -->
					<span class="pill-kbd" aria-hidden="true">{m.scratchpad_hotkey_global()}</span>
				{/if}
			</button>
		{/if}
		<WindowControls variant="titlebar" />
	</div>
</header>

<style>
	.titlebar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		height: 40px;
		flex: none;
		padding: 0 16px;
		background: var(--card-bg);
		border-bottom: 1px solid var(--card-border);
		user-select: none;
		cursor: move;
		z-index: 50;
	}
	/* Short or narrow window: the chrome gives its space back (F64). The
	   28 px window controls still fit. */
	@media (max-height: 600px), (max-width: 520px) {
		.titlebar {
			height: 36px;
			padding: 0 6px 0 12px;
		}
	}

	.titlebar-name {
		font-family: 'IBM Plex Sans', sans-serif;
		font-size: var(--fs-body); line-height: var(--lh-body);
		font-weight: var(--fw-title);
		letter-spacing: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--ink);
	}

	.titlebar-version {
		font-family: 'IBM Plex Mono', ui-monospace, monospace;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--eyebrow-ink);
	}

	/* Both do not fit beside the buttons: the name stays longest. */
	@media (max-width: 340px) {
		.titlebar-version { display: none; }
	}

	.search-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 24px;
		border-radius: 999px;
		background: var(--teal-tint);
		color: var(--teal);
		cursor: pointer;
	}
	.search-btn:hover { background: #e2ba7433; }

	/* ── Scratchpad pill ── */
	.pad-pill {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 3px 9px 3px 7px;
		background: var(--teal-tint);
		border: none;
		border-radius: 999px;
		cursor: pointer;
	}
	.pad-pill:hover { filter: brightness(0.97); }
	/* Detached (13b): the pad lives in its own window, so the pill is the only
	   trace in the main window — outline treatment + ⧉ says "it's elsewhere".
	   Padding drops 1px to absorb the border so both states are equal height.
	   There is deliberately no third state: focusScratchpadWindow() recovers a
	   missing window, so the user can never have no pad at all. */
	.pad-pill-detached {
		background: transparent;
		border: 1px solid var(--note-button-border, #9cc4bf);
		padding: 2px 8px 2px 6px;
	}
	.pill-detach-glyph {
		font-size: var(--fs-meta);
		line-height: 1;
		color: var(--teal);
		display: inline-flex;
	}
	.pill-glyph {
		position: relative;
		display: block;
		width: 12px;
		height: 13px;
		border: 1.5px solid var(--teal);
		border-radius: 2px 2px 3px 3px;
	}
	.glyph-line {
		position: absolute;
		left: 1.5px;
		width: 6px;
		height: 1.5px;
		background: var(--teal);
	}
	.l1 { top: 2px; }
	.l2 { top: 5.5px; }
	.pill-count {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--teal);
	}
	.pill-dot {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--orange);
	}
	.pill-kbd {
		padding-left: 6px;
		border-left: 1px solid var(--note-button-border, #9cc4bf);
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--teal-tint-ink);
		white-space: nowrap;
	}
	/* Narrow window: the hint gives its width back to the title (the tooltip
	   still names the key). Same breakpoint as the titlebar's own. */
	@media (max-width: 520px) {
		.pill-kbd { display: none; }
	}
</style>
