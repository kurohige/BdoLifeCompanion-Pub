<!--
	The last resort: an error in the main window that no ErrorGuard held, which
	SvelteKit answers by taking the whole window away. There is no system title bar,
	so this page has to bring the way out. Closing goes the usual way: everything
	pending is saved first. The page took its part of that with it, so this one
	puts it back, for a close and for Windows ending the session. Only a window
	move or resize of the last moment before the error is lost.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { closeApp } from "$lib/services/window-mode";
	import { exitTask, setShutdownTask } from "$lib/services/app-exit";
	import { listenForSessionEnd } from "$lib/services/session-end";
	import { saveScratchpadBoundsNow } from "$lib/services/scratchpad-window";
	import { saveNoteEditorBoundsNow } from "$lib/services/note-window";
	import { m } from "$lib/paraglide/messages";
	import Button from "$lib/components/ui/Button.svelte";

	const isMain = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && getCurrentWindow().label === "main";

	onMount(() => {
		if (!isMain) return;
		setShutdownTask(exitTask);
		const sessionEnd = listenForSessionEnd(() => Promise.all([saveScratchpadBoundsNow(), saveNoteEditorBoundsNow()]));
		// Without a handler a close from the taskbar would skip the saving.
		const listening = getCurrentWindow().onCloseRequested(async (event) => {
			event.preventDefault();
			await closeApp();
		});
		return () => {
			setShutdownTask(null);
			for (const l of [listening, sessionEnd]) void l.then((stop) => stop());
		};
	});

	function startDrag(e: MouseEvent) {
		if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
		void getCurrentWindow().startDragging();
	}

	function close() {
		void (isMain ? closeApp() : getCurrentWindow().close());
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="last" role="alert" onmousedown={startDrag}>
	<div class="last-card">
		<p class="last-title">{m.chrome_guard_window_title()}</p>
		<p class="last-hint">{isMain ? m.chrome_guard_app_hint() : m.chrome_guard_window_hint()}</p>
		<div><Button variant="primary" size="sm" onclick={close}>{m.chrome_titlebar_close_title()}</Button></div>
	</div>
</div>

<style>
	.last {
		position: fixed;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 8px;
		overflow: auto;
		font-family: 'IBM Plex Sans', sans-serif;
	}
	.last-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		max-width: 360px;
		margin: auto;
		padding: 12px 14px;
		color: var(--ink);
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
	}
	.last-card p { margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
	.last-title { font-size: var(--fs-body); line-height: var(--lh-body); font-weight: var(--fw-title); }
	.last-hint { font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--ink-mid); }
</style>
