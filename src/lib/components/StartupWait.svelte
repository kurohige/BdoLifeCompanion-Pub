<!--
	What a window shows while it still loads and a data file has not answered for
	SAVE_WAIT_MS (services/disk-wait.ts): that the disk does not answer, which
	files are missing, and that the window goes on by itself. No retry: the load
	that waits is the one that ends it.

	shape "page": text on the loading screen of the full window. "mini" and
	"medium": the whole widget, which would otherwise show an empty one. "window":
	the scratchpad or the note editor, which are invisible until they have loaded,
	so they bring their own ✕ here.
-->
<script lang="ts">
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { lateFilesStore } from "$lib/services/disk-wait";
	import { fileNames } from "$lib/services/save-failure";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import WindowControls from "./ui/WindowControls.svelte";
	import { m } from "$lib/paraglide/messages";

	let { shape = "page" }: { shape?: "page" | "mini" | "medium" | "window" } = $props();

	const files = $derived(fileNames($lateFilesStore, shape === "mini" ? 1 : 3, getCurrentLocale()));

	function startDrag(e: MouseEvent) {
		if (shape === "page" || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
		void getCurrentWindow().startDragging();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="wait wait-{shape}" onmousedown={startDrag}>
	<div class="wait-text" role="status">
		<p class="wait-title">{m.chrome_wait_title()}</p>
		<p class="wait-files">{m.chrome_wait_files({ files })}</p>
		<p class="wait-hint">{m.chrome_wait_hint()}</p>
	</div>
	{#if shape === "mini" || shape === "medium"}
		<WindowControls variant={shape} />
	{:else if shape === "window"}
		<button
			type="button"
			class="wait-close"
			onclick={() => void getCurrentWindow().close()}
			title={m.chrome_titlebar_close_title()}
			aria-label={m.chrome_titlebar_close_title()}
		>✕</button>
	{/if}
</div>

<style>
	.wait {
		box-sizing: border-box;
		color: var(--ink);
		font-family: 'IBM Plex Sans', sans-serif;
	}
	.wait p { margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
	.wait-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.wait-title {
		font-size: var(--fs-body);
		line-height: var(--lh-body);
		font-weight: var(--fw-title);
	}
	.wait-files,
	.wait-hint {
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
	}
	.wait-files { color: var(--ink-mid); }
	.wait-hint { color: var(--ink-muted); }

	.wait-page {
		max-width: 360px;
		margin: 12px auto 0;
		padding: 12px 14px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 10px;
	}

	.wait-mini,
	.wait-medium,
	.wait-window {
		display: flex;
		width: 100%;
		height: 100%;
		overflow: hidden;
		cursor: move;
		user-select: none;
	}
	.wait-mini,
	.wait-medium {
		align-items: center;
		background: var(--overlay-paper);
		box-shadow: var(--shadow-overlay);
	}
	/* 56 px high: three lines, so the widget text size and one line each. */
	.wait-mini {
		gap: 6px;
		padding: 0 8px 0 12px;
		border-radius: 8px;
	}
	.wait-mini .wait-text { gap: 0; }
	.wait-mini p {
		font-size: 11px;
		line-height: 15px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.wait-medium {
		gap: 10px;
		padding: 6px 6px 6px 16px;
		border-radius: 10px;
	}
	.wait-window {
		position: fixed;
		inset: 0;
		align-items: flex-start;
		gap: 10px;
		padding: 14px;
		overflow: auto;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 14px;
	}
	.wait-close {
		flex: none;
		width: 24px;
		height: 24px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--eyebrow-ink);
		cursor: pointer;
	}
	.wait-close:hover { background: var(--chip); }
</style>
