<script lang="ts">
	import { openUrl } from "@tauri-apps/plugin-opener";
	import { appVersionStore, catalogsStore } from "$lib/stores";
	import { checkForUpdate, openReleasePage, type UpdateResult } from "$lib/stores/update-check";
	import { Button } from "$lib/components/ui";
	import { m } from "$lib/paraglide/messages";

	let checking = $state(false);
	let updateResult = $state<UpdateResult | null>(null);
	async function checkNow() {
		checking = true;
		updateResult = null;
		updateResult = await checkForUpdate();
		checking = false;
	}

	async function openGitHub() {
		try { await openUrl("https://github.com/kurohige/BdoLifeCompanion-Pub"); } catch { /* */ }
	}

	async function openIssues() {
		try { await openUrl("https://github.com/kurohige/BdoLifeCompanion-Pub/issues"); } catch { /* */ }
	}

	// The furniture credit names the source file's own name, and shows only with the data.
	const furnitureSource = $derived.by(() => {
		const catalog = $catalogsStore.get("furniture");
		return catalog && catalog.recipes.length > 0 ? (catalog.source?.name ?? null) : null;
	});
</script>

<div class="about space-y-4 p-1">
	<!-- App Branding -->
	<div class="gold-header text-center space-y-3">
		<div class="flex justify-center">
			<img src="/logo.png" alt="BDO Life Companion" class="w-14 h-14 object-contain" />
		</div>
		<div>
			<h1 class="screen-title">BDO LIFE COMPANION</h1>
			<p class="text-fs-meta font-mono text-muted-foreground mt-1">v{$appVersionStore} — <span class="text-foreground font-semibold">by jhidalgo_dev</span></p>
		</div>
		<p class="text-fs-meta text-muted-foreground leading-relaxed max-w-[300px] mx-auto">
			{m.about_app_description()}
		</p>
	</div>

	<!-- Updates -->
	<div class="paper-card rounded p-3 space-y-1.5">
		<h3 class="text-fs-eyebrow font-headline font-bold text-primary uppercase tracking-eyebrow">{m.update_about_header()}</h3>
		<div class="flex flex-wrap items-center gap-2">
			<p class="flex-1 min-w-[12ch] text-fs-body text-foreground" role="status">
				{#if checking}
					{m.update_checking()}
				{:else if updateResult?.kind === "newer"}
					{m.update_available({ version: updateResult.version })}
				{:else if updateResult?.kind === "current"}
					{m.update_current()}
				{:else if updateResult?.kind === "failed"}
					{m.update_failed()}
				{:else}
					{m.update_about_text()}
				{/if}
			</p>
			{#if updateResult?.kind === "newer"}
				{@const version = updateResult.version}
				<Button variant="primary" size="sm" onclick={() => openReleasePage(version)}>{m.update_see_new()}</Button>
			{/if}
			<Button variant="secondary" size="sm" onclick={checkNow} disabled={checking}>{m.update_check_now()}</Button>
		</div>
	</div>

	<!-- Safety Statement -->
	<div class="paper-card rounded p-3 space-y-1.5">
		<h3 class="text-fs-eyebrow font-headline font-bold text-primary uppercase tracking-eyebrow">{m.about_safety_header()}</h3>
		<div class="text-fs-meta text-muted-foreground space-y-1">
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_no_memory()}</p>
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_no_automation()}</p>
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_no_capture()}</p>
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_no_process_enum()}</p>
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_no_data_collect()}</p>
			<p class="flex items-center gap-1.5"><span class="text-[color:var(--live-ink)]">&#10003;</span> {m.about_safety_local()}</p>
		</div>
		<p class="text-fs-meta text-muted-foreground italic pt-1 border-t">
			{m.about_safety_ocr_note()}
		</p>
	</div>

	<!-- Special Thanks -->
	<div class="paper-card rounded p-3">
		<p class="text-fs-body text-foreground">{m.about_thanks()}</p>
		{#if furnitureSource}
			<!-- Only when the furniture data is present: the public build ships none, so it credits nothing. -->
			<p class="text-fs-body text-foreground mt-1.5">{m.about_credit_furniture({ source: furnitureSource })}</p>
		{/if}
	</div>

	<!-- Shortcuts & modes: only shortcuts that exist (in-app: +page.svelte; global: hotkeys.rs) -->
	<div class="paper-card rounded p-3 space-y-2">
		<h3 class="text-fs-eyebrow font-headline font-bold text-primary uppercase tracking-eyebrow">{m.about_shortcuts_header()}</h3>
		<p class="text-fs-eyebrow font-bold text-muted-foreground uppercase tracking-eyebrow">{m.about_shortcuts_in_app()}</p>
		<div class="sc-grid text-fs-meta text-foreground">
			<span class="sc-keys"><kbd>Ctrl</kbd><kbd>1</kbd>..<kbd>9</kbd></span><span>{m.about_shortcuts_tab()}</span>
			<span class="sc-keys"><kbd>Ctrl</kbd><kbd>K</kbd></span><span>{m.about_shortcuts_find()}</span>
			<span class="sc-keys"><kbd>/</kbd></span><span>{m.about_shortcuts_search()}</span>
			<span class="sc-keys"><kbd>Esc</kbd></span><span>{m.about_shortcuts_esc()}</span>
		</div>
		<p class="text-fs-eyebrow font-bold text-muted-foreground uppercase tracking-eyebrow pt-1">{m.about_shortcuts_global()}</p>
		<div class="sc-grid text-fs-meta text-foreground">
			<span class="sc-keys"><kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>N</kbd></span><span>{m.about_shortcuts_note()}</span>
			<span class="sc-keys"><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>L</kbd></span><span>{m.about_shortcuts_click_through()}</span>
			<span class="sc-keys"><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>End</kbd></span><span>{m.about_shortcuts_scan()}</span>
		</div>
		<p class="text-fs-eyebrow font-bold text-muted-foreground uppercase tracking-eyebrow pt-1">{m.about_shortcuts_modes()}</p>
		<p class="text-fs-meta text-muted-foreground">{m.about_shortcuts_modes_text()}</p>
	</div>

	<!-- Links -->
	<div class="paper-card rounded p-3 space-y-2">
		<h3 class="text-fs-eyebrow font-headline font-bold text-primary uppercase tracking-eyebrow">{m.about_links_header()}</h3>
		<div class="space-y-1.5">
			<button onclick={openGitHub} class="w-full text-left px-2 py-1.5 rounded text-fs-body text-foreground hover:bg-white/5 transition-colors flex items-center gap-2">
				<span>{m.about_link_source()}</span>
				<span class="text-fs-meta text-muted-foreground ml-auto">GitHub</span>
			</button>
			<button onclick={openIssues} class="w-full text-left px-2 py-1.5 rounded text-fs-body text-foreground hover:bg-white/5 transition-colors flex items-center gap-2">
				<span>{m.about_link_report_bug()}</span>
				<span class="text-fs-meta text-muted-foreground ml-auto">Issues</span>
			</button>
		</div>
	</div>

</div>

<style>
	.sc-grid {
		display: grid;
		grid-template-columns: fit-content(48%) minmax(0, 1fr);
		gap: 6px 12px;
		align-items: center;
	}
	.sc-keys {
		display: flex;
		gap: 3px;
		flex-wrap: wrap;
		align-items: center;
	}
	kbd {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 11.5px;
		font-weight: 600;
		padding: 0 5px;
		border-radius: 4px;
		background: var(--gold-wash);
		border: 1px solid var(--gold-line);
		color: var(--ink);
	}

	.about { overflow-wrap: anywhere; }
	.gold-header p { color: var(--gold-caption); }
	.gold-header p span { color: var(--gold-heading); }
	.paper-card { border-color: var(--gold-line); }
	h3 { color: var(--gold-ink); }
	button:hover, button:focus-visible { background: var(--gold-selected); }
	button span:last-child { color: var(--gold-ink); }
</style>
