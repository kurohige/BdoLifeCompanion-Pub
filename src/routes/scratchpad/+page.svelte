<!--
	Detached Scratchpad window (/scratchpad — separate Tauri WebviewWindow).

	Frameless, transparent, always-on-top; the Scratchpad component in
	`detached` mode fills it and drags the OS window by its header dots.
	Notes stay in sync with the main window via the `notes-changed` event
	(both windows share notes.json and merge each other's saves).
-->
<script lang="ts">
	import { onMount, onDestroy } from "svelte";
	import Scratchpad from "$lib/components/Scratchpad.svelte";
	import ErrorGuard from "$lib/components/ErrorGuard.svelte";
	import StartupWait from "$lib/components/StartupWait.svelte";
	import { lateFilesStore } from "$lib/services/disk-wait";
	import { loadNotesData, initNotesSync, flushNotes } from "$lib/stores/notes";
	import { initSettings, settingsStore } from "$lib/stores/settings";
	import { applyFontSettings } from "$lib/services/font-settings";
	import { mountWindowTheme } from "$lib/services/theme";
	import { tickStore } from "$lib/stores/boss-timer";
	import { listenForDataClear } from "$lib/services/data-clear-sync";
	import { listenForExitFlush } from "$lib/services/app-exit";
	import { guardWindowClose } from "$lib/services/window-close";
	import { trackHotkeyStatus } from "$lib/services/hotkey-status";

	let ready = $state(false);
	let unfollowAppearance: (() => void) | null = null;
	let theme: ReturnType<typeof mountWindowTheme> | undefined;
	let tickInterval: ReturnType<typeof setInterval> | null = null;

	onMount(async () => {
		theme = mountWindowTheme();
		// Transparent window: only the pad's own rounded card paints.
		document.body.classList.add("widget-mode");
		document.documentElement.style.background = "transparent";

		// Settings first (resolves + applies the locale), then notes.
		await initSettings();
		if (!theme) return; // closed while settings were loading
		unfollowAppearance = settingsStore.subscribe((s) => {
			applyFontSettings(s.font_family, s.font_bold);
			theme?.setPreference(s.theme);
		});
		// Subscribe first: events are not buffered, a save between the read and
		// the subscription would be missed (see initNotesSync).
		await initNotesSync();
		await loadNotesData();
		await listenForDataClear();
		// The composer's key hint names Ctrl+Alt+N only while it is ours.
		void trackHotkeyStatus();
		ready = true;

		// The main window's boss timer drives tickStore there; this window
		// runs its own 1s heartbeat for reminder chips and "Saved Ns ago".
		tickInterval = setInterval(() => tickStore.set(Date.now()), 1000);

		// App exit: the main window asks, this window flushes and answers
		// before it is destroyed (destroy skips the close guard below).
		await listenForExitFlush();

		// Closing just the pad: write the notes and the settings keys it
		// changed, then go; it stays open when the notes cannot be saved. The
		// bounds of a note editor opened from here are the main window's to
		// save from then on (adoptOpenNoteEditor).
		await guardWindowClose();
	});

	onDestroy(() => {
		// onDestroy also runs server-side during the prerender pass (ssr=true
		// for this route) where no Tauri window exists — bail there.
		if (typeof window === "undefined") return;
		unfollowAppearance?.();
		theme?.dispose();
		theme = undefined;
		if (tickInterval) clearInterval(tickInterval);
		void flushNotes();
	});
</script>

{#if ready}
	<ErrorGuard shape="window"><Scratchpad detached /></ErrorGuard>
{:else if $lateFilesStore.length > 0}
	<StartupWait shape="window" />
{/if}

<style>
	:global(html, body) {
		background: transparent !important;
		overflow: hidden;
	}
</style>
