<!--
	Note editor window (/note — separate Tauri WebviewWindow).

	Frameless, transparent, always-on-top. Holds one note; which one comes from
	`note_editing_id` in settings, with the launch `?id=` as a cold-start
	fallback for the gap before settings load.

	initNotesSync() is mandatory here (rule 6.4): without it the editor never
	sees edits made in the list window.
-->
<script lang="ts">
	import { onMount, onDestroy } from "svelte";
	import NoteEditor from "$lib/components/NoteEditor.svelte";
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

	let ready = $state(false);
	let fallbackId = $state<string | null>(null);
	let unfollowAppearance: (() => void) | null = null;
	let theme: ReturnType<typeof mountWindowTheme> | undefined;
	let tickInterval: ReturnType<typeof setInterval> | null = null;

	onMount(async () => {
		theme = mountWindowTheme();
		// Transparent window: only the editor's own rounded card paints.
		document.body.classList.add("widget-mode");
		document.documentElement.style.background = "transparent";

		// Read the launch id before anything async, so the first render after
		// settings load already has a note to show.
		fallbackId = new URLSearchParams(window.location.search).get("id");

		// Settings first (resolves + applies the locale, and carries
		// note_editing_id), then notes.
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
		ready = true;

		// The main window's boss timer drives tickStore there; this window runs
		// its own 1s heartbeat for the due chip and the "edited/saved" stamps.
		tickInterval = setInterval(() => tickStore.set(Date.now()), 1000);

		// App exit: the main window asks, this window flushes (field drafts
		// first, then notes and settings) and answers before it is destroyed
		// (destroy skips the close guard below).
		await listenForExitFlush();

		// 4.16 — flush before the window goes, so a keystroke inside the last
		// 700ms of debounce is not lost. When that fails the window stays open.
		await guardWindowClose();
	});

	onDestroy(() => {
		// onDestroy also runs during the prerender pass, where no Tauri window
		// exists — bail there.
		if (typeof window === "undefined") return;
		unfollowAppearance?.();
		theme?.dispose();
		theme = undefined;
		if (tickInterval) clearInterval(tickInterval);
		void flushNotes();
	});
</script>

{#if ready}
	<ErrorGuard shape="window"><NoteEditor {fallbackId} /></ErrorGuard>
{:else if $lateFilesStore.length > 0}
	<StartupWait shape="window" />
{/if}

<style>
	:global(html, body) {
		background: transparent !important;
		overflow: hidden;
	}
</style>
