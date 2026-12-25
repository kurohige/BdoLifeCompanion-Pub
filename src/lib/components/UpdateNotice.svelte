<!--
	A newer public version is out (docs/UPDATE_CHECK_DESIGN.md). One quiet row under the title
	bar of the full window; renders nothing the rest of the time.
-->
<script lang="ts">
	import { appVersionStore } from "$lib/stores/app-version";
	import { settingsStore } from "$lib/stores/settings";
	import { dismissUpdate, openReleasePage } from "$lib/stores/update-check";
	import { updateToShow } from "$lib/services/update-check";
	import { m } from "$lib/paraglide/messages";

	const version = $derived(updateToShow($settingsStore, $appVersionStore));
</script>

{#if version}
	<div class="update-notice" role="status">
		<span class="update-text">{m.update_available({ version })}</span>
		<button type="button" class="update-open" onclick={() => openReleasePage(version)}>{m.update_see_new()}</button>
		<button
			type="button"
			class="update-close"
			onclick={() => dismissUpdate(version)}
			title={m.update_dismiss()}
			aria-label={m.update_dismiss()}
		>✕</button>
	</div>
{/if}

<style>
	.update-notice {
		flex: none;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 10px 5px 16px;
		background: var(--gold-wash);
		border-bottom: 1px solid var(--gold-line);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
	}
	.update-text {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	button {
		flex: none;
		min-height: 26px;
		border: 1px solid transparent;
		border-radius: 8px;
		cursor: pointer;
	}
	.update-open {
		padding: 2px 10px;
		background: var(--gold-action);
		border-color: var(--gold-trim);
		color: var(--gold-action-ink);
		font-weight: var(--fw-title);
	}
	.update-open:hover { filter: brightness(1.08); }
	.update-close {
		width: 26px;
		color: var(--ink-muted);
	}
	.update-close:hover {
		background: var(--gold-selected);
		color: var(--ink);
	}
	button:focus-visible {
		outline: 2px solid var(--gold-ink);
		outline-offset: 1px;
	}
</style>
