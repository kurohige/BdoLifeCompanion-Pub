<script lang="ts">
	import { onMount, tick } from "svelte";
	import { SvelteSet } from "svelte/reactivity";
	import { savedPictureDetails } from "$lib/services/saved-activity-picture";
	import { m } from "$lib/paraglide/messages";
	import type { PictureRequest, RecordedOutput } from "$lib/models/session-sharing";
	import { createOfflinePicture } from "$lib/services/offline-picture";
	import { pictureChannels } from "$lib/services/picture-channels";
	import { selectCraftResult } from "$lib/services/craft-session-result";
	import { craftingLogStore, pendingCraftSharingStore } from "$lib/stores/crafting-log";
	import { showToast } from "$lib/stores/toast";
	import { pictureRequestStore } from "$lib/stores/picture-request";
	import Button from "./ui/Button.svelte";
	import CraftExtraOutputs from "./CraftExtraOutputs.svelte";

	let { request, testLocale, onClose }: { request: PictureRequest; testLocale?: never; onClose?: never }
		| { request?: never; testLocale: PictureRequest["locale"]; onClose: () => void } = $props();
	const id = $props.id();
	const local = createOfflinePicture();
	const { controller, image } = local;
	const activity = $derived(request && savedPictureDetails(request));
	const chosen = new SvelteSet<string>();
	const PAGE_SIZE = 20;
	let page = $state(0);
	const itemPage = $derived(activity?.items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) ?? []);
	const recipe = $derived(request?.source.kind === "recipe");
	const result = $derived.by(() => {
		const source = request?.source;
		return source && (source.kind === "craft" || source.kind === "timedRecipe")
			? selectCraftResult($craftingLogStore, source, $pendingCraftSharingStore)
			: null;
	});
	let dialog: HTMLDialogElement;
	let zoom = $state(false);
	let editing = $state(false);
	let initial = $state.raw<RecordedOutput[]>([]);
	let draft = $state.raw<RecordedOutput[] | null>(null);
	let applied = $state.raw<RecordedOutput[] | undefined>();
	let broken = $state(false);
	let chooserOpen = $state(false);
	let channelList = $state.raw<Awaited<ReturnType<typeof pictureChannels.list>> | null>(null);
	let channelsLoading = $state(false);
	let listRequest = 0;
	const sending = $derived($controller.pendingAction === "sending");
	const uncertain = $derived($controller.sendAttempted && $controller.deliveryOutcome === "unconfirmed");
	const busy = $derived($controller.status === "preparing" || !!$controller.pendingAction);
	const stale = $derived($controller.status === "idle" || $controller.outcome === "stale");
	const ready = $derived($controller.status === "ready" && !!$image && !broken && !stale);
	const editable = $derived((result || activity?.items.length) && !busy && !stale && !uncertain && (ready || $controller.problem === "tooLarge"));

	function close() {
		if (onClose) onClose();
		else pictureRequestStore.set(null);
	}

	onMount(() => {
		const trigger = document.activeElement;
		// History rows can disappear during a clear, restore or source invalidation.
		const history = trigger?.closest(".dash-card, .craft-history, .fishing-view, .gathering-panel");
		const fallback = history?.querySelector<HTMLElement>("h3[tabindex], [aria-checked=true]");
		dialog.showModal();
		if (request) void controller.open(request.source, request.locale);
		else if (testLocale) void controller.openTest(testLocale);
		let generation = -1;
		const detach = controller.subscribe((state) => {
			if (state.status === "closed") close();
			if (state.generation !== generation) {
				generation = state.generation;
				chooserOpen = false;
				channelList = null;
				channelsLoading = false;
				listRequest++;
			}
			if (state.status !== "ready") {
				zoom = false;
				broken = false;
				editing = false;
				void focusControl(".dismiss", true);
			}
			if (state.request?.previewItems === undefined) applied = undefined;
		});
		return () => {
			listRequest++;
			detach();
			local.destroy();
			dialog.close();
			// Wait for the source view to finish removing the row before choosing a focus target.
			void tick().then(() => {
				// Another modal keeps the focus. The docked map is a dialog that is always open, but not modal.
				if (document.querySelector("dialog:modal")) return;
				if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(":disabled")) {
					trigger.focus({ preventScroll: true });
				} else {
					const target = fallback?.isConnected ? fallback : document.querySelector<HTMLElement>(".logs-view [aria-checked=true], main [data-app-search]");
					target?.focus({ preventScroll: true });
				}
			});
		};
	});

	async function loadChannels() {
		if (channelsLoading || $controller.sendAttempted) return;
		void controller.selectChannel(null);
		const current = ++listRequest;
		channelsLoading = true;
		channelList = null;
		const result = await pictureChannels.list();
		if (current !== listRequest) return;
		channelList = result;
		channelsLoading = false;
		void focusControl("[data-chooser] select, [data-chooser] button", true);
	}
	function openChooser() {
		chooserOpen = true;
		void focusControl("[data-chooser]");
		void loadChannels();
	}
	function chooseChannel(event: Event & { currentTarget: HTMLSelectElement }) {
		const selected = channelList?.ok ? channelList.channels.find(({ id }) => id === event.currentTarget.value) : undefined;
		void controller.selectChannel(selected?.state === "ready" ? selected : null);
	}
	async function send() {
		if (!ready || busy || !$controller.consent) return;
		const pending = local.send();
		// Confirming removes the Send button. Keep focus in the modal while IPC settles.
		void focusControl(".dismiss", true);
		const outcome = await pending;
		if (!dialog?.open) {
			// A committed upload may finish after Escape or navigation.
			showToast(deliveryResult(outcome, true), outcome === "sent" ? "success" : "info", 10000);
			return;
		}
		void focusControl(".dismiss", true);
	}

	async function save() {
		await local.save();
		// Saving disables the button, and the browser drops focus from a disabled control.
		void focusControl("[data-save]:not(:disabled)", true);
	}

	const copy = () => local.copy();

	async function focusControl(selector: string, onlyIfLost = false) {
		await tick();
		if (!dialog?.open || (onlyIfLost && dialog.contains(document.activeElement))) return;
		(dialog.querySelector<HTMLElement>(selector) ?? dialog.querySelector<HTMLElement>(".dismiss"))?.focus();
	}
	function beginEdit() {
		if (!editable) return;
		if (result) {
			initial = applied ?? result.additionalOutputs;
			draft = initial;
		} else if (activity) {
			page = 0;
			chosen.clear();
			for (const item of applied ?? activity.items) chosen.add(item.itemId);
		}
		editing = true;
		void focusControl(".editor h3");
	}
	function applySelection() {
		if (!activity || !chosen.size) return;
		void apply(chosen.size === activity.items.length
			? undefined : activity.items.filter((item) => chosen.has(item.itemId)));
	}
	function cancelEdit() {
		editing = false;
		void focusControl("[data-edit]");
	}
	async function apply(outputs?: RecordedOutput[]) {
		editing = false;
		applied = outputs;
		await controller.editItems(outputs?.map(({ itemId, count }) => ({ itemId, count })));
		void focusControl("[data-edit], [data-retry]");
	}
	function escape(event: Event) {
		event.preventDefault();
		if (editing) cancelEdit();
		else if (zoom) {
			zoom = false;
			void focusControl("[data-zoom]");
		}
		else close();
	}
	function statusMessage() {
		if ($controller.status === "preparing") return m.picture_preparing();
		if ($controller.pendingAction === "saving") return m.picture_saving();
		if (stale) return m.picture_stale();
		if ($controller.status === "unavailable") return m.picture_unavailable();
		if ($controller.problem === "logTooLarge") return m.recap_log_large();
		if ($controller.problem === "tooLarge") {
			return recipe ? m.picture_large_recipe() : activity ? m.recap_too_many() : m.picture_large_result();
		}
		if (activity?.activity === "barter" && activity.totalCount === undefined && activity.silver !== undefined
			&& !$controller.request?.includeSilver) return m.recap_silver_only();
		if (!recipe && $controller.problem === "missing") return m.picture_unavailable();
		if (recipe && $controller.problem === "missing") return m.picture_missing_recipe();
		if (broken || $controller.status === "error") return m.picture_error();
		switch ($controller.outcome) {
			case "saved": return m.picture_saved();
			case "cancelled": return m.picture_cancelled();
			case "unavailable": return m.picture_wait();
			case "invalid": return m.picture_invalid();
			case "saveFailed": return m.picture_save_failed();
			case "copied": return m.picture_copied();
			case "copyFailed": return m.picture_copy_failed();
			default: return "";
		}
	}
	function deliveryMessage() {
		if ($controller.pendingAction === "authorizing") return m.picture_authorizing();
		if (sending) return m.picture_sending();
		return deliveryResult($controller.deliveryOutcome, $controller.sendAttempted);
	}
	function deliveryResult(outcome: Awaited<ReturnType<typeof local.send>> | null, attempted: boolean) {
		switch (outcome) {
			case "sent": return m.picture_sent();
			case "cancelled": return m.picture_send_cancelled();
			case "stale": return attempted ? m.picture_send_stale() : m.picture_selection_stale();
			case "invalid": return m.picture_send_invalid();
			case "unavailable": return m.picture_send_unavailable();
			case "cooldown": return m.picture_send_cooldown();
			case "offline": return m.picture_send_offline();
			case "rejected": return m.picture_send_rejected();
			case "unconfirmed": return m.picture_send_unconfirmed();
			default: return "";
		}
	}

	const delivery = $derived(deliveryMessage());
	const localStatus = $derived(statusMessage() || (!$controller.sendAttempted ? m.picture_local() : ""));
</script>

<dialog bind:this={dialog} data-picture-preview oncancel={escape} aria-labelledby="{id}-heading" class="modern-gold" class:zoom>
	<header class="gold-header">
		<div>
			{#if request}
				<p>{recipe ? m.picture_one_batch() : request.source.kind === "timedRecipe" ? m.picture_timed() : m.picture_entry()}</p>
			{/if}
			<h2 id="{id}-heading">{testLocale ? m.picture_test_title() : recipe ? m.picture_recipe() : m.picture_result()}</h2>
		</div>
		<button class="dismiss" type="button" aria-label={m.picture_close()} onclick={close}>×</button>
	</header>

	<section class="body" aria-busy={busy}>
		{#if editing && activity}
			<div class="editor">
				<h3 tabindex="-1">{m.recap_choose()}</h3>
				<p>{m.recap_choose_hint()}</p>
				<div class="tools">
					<Button size="sm" onclick={() => chosen.clear()}>{m.recap_deselect()}</Button>
					<span role="status">{m.recap_selected({ count: chosen.size, total: activity.items.length })}</span>
				</div>
				{#each itemPage as item (item.itemId)}
					<label class="choice">
						<input type="checkbox" checked={chosen.has(item.itemId)} onchange={(e) => {
							if (e.currentTarget.checked) chosen.add(item.itemId);
							else chosen.delete(item.itemId);
						}} />
						<span>{item.name}</span><b>× {item.count}</b>
					</label>
				{/each}
				{#if activity.items.length > PAGE_SIZE}
					<div class="tools">
						<Button size="sm" disabled={page === 0} onclick={() => { page--; void focusControl(".editor h3"); }}>{m.manual_session_previous()}</Button>
						<span>{m.manual_session_page({ page: page + 1, total: Math.ceil(activity.items.length / PAGE_SIZE) })}</span>
						<Button size="sm" disabled={(page + 1) * PAGE_SIZE >= activity.items.length} onclick={() => { page++; void focusControl(".editor h3"); }}>{m.manual_session_next()}</Button>
					</div>
				{/if}
			</div>
		{:else if editing && result}
			<div class="editor">
				<h3 tabindex="-1">{m.picture_edit()}</h3>
				<p>{m.picture_edit_hint()}</p>
				<div class="primary-row"><strong>{result.recipeName}</strong><b>× {result.yielded}</b></div>
				<CraftExtraOutputs
					primary={{ itemId: result.recipeId, name: result.recipeName }}
					initialOutputs={initial}
					onchange={(outputs) => { draft = outputs; }}
				/>
			</div>
		{:else}
			{#if activity && $controller.problem !== "logTooLarge" && (activity.location || (activity.silver !== undefined && !applied))}
				<div class="options">
					{#if activity.location}
						<label class="choice">
							<input type="checkbox" checked={$controller.request?.includeLocation ?? false} disabled={busy || stale || uncertain}
								onchange={(e) => controller.setOptions(e.currentTarget.checked, !!$controller.request?.includeSilver)} />
							{activity.activity === "fishing" ? m.recap_zone() : m.recap_spot()}
						</label>
					{/if}
					{#if activity.silver !== undefined && !applied}
						<label class="choice">
							<input type="checkbox" checked={$controller.request?.includeSilver ?? false} disabled={busy || stale || uncertain}
								onchange={(e) => controller.setOptions(!!$controller.request?.includeLocation, e.currentTarget.checked)} />
							{m.recap_silver()}
						</label>
					{/if}
				</div>
			{/if}
			{#if ready && $controller.preview && $image}
				<div class="canvas" class:recipe role="region" aria-label={m.picture_zoom()} tabindex="-1">
					<img src={$image} alt={$controller.preview.description} onerror={() => { broken = true; }} />
				</div>
				<div class="tools">
					<Button size="sm" onclick={() => { zoom = !zoom; if (zoom) void focusControl(".canvas"); }} data-zoom aria-pressed={zoom}>
						{zoom ? m.picture_fit() : m.picture_zoom()}
					</Button>
					{#if editable}
						<Button size="sm" data-edit onclick={beginEdit}>{activity ? m.recap_choose() : m.picture_edit()}</Button>
					{/if}
					{#if applied}
						<Button size="sm" variant="ghost" disabled={busy || uncertain} onclick={() => apply()}>{activity ? m.recap_reset() : m.picture_reset()}</Button>
					{/if}
				</div>
				{#if result && result.elapsedMs === undefined}<p>{m.picture_no_time()}</p>{/if}
				{#if applied}<p class="edited">{m.picture_edited()}</p>{/if}
				{#if chooserOpen && !$controller.sendAttempted}
					<div class="discord-options" data-chooser tabindex="-1">
						<div>
							<p class="description-label">{m.picture_description()}</p>
							<p id="{id}-description">{$controller.preview.description}</p>
						</div>
						{#if channelsLoading}
							<p role="status">{m.picture_channels_loading()}</p>
						{:else if channelList?.ok}
							{#if channelList.channels.length}
								<label for="{id}-channel">{m.picture_destination()}</label>
								<select id="{id}-channel" value={$controller.channel?.id ?? ""}
									disabled={$controller.pendingAction === "saving"} onchange={chooseChannel}>
									<option value="">{m.picture_pick_one()}</option>
									{#each channelList.channels as channel, index (channel.id)}
										<option value={channel.id} disabled={channel.state !== "ready"}>
											{channel.state === "unavailable" ? m.picture_channels_unavailable_name({ number: index + 1 })
												: channel.state === "cooldown" ? m.picture_channel_cooldown({ name: channel.label }) : channel.label}
										</option>
									{/each}
								</select>
							{:else}
								<p>{m.picture_no_channels()}</p>
							{/if}
						{:else if channelList}
							<p role="status">{m.picture_channels_error_unavailable()}</p>
						{/if}
						{#if $controller.deliveryOutcome || (channelList && (!channelList.ok || channelList.channels.some((channel) => channel.state !== "ready")))}
							<Button size="sm" variant="ghost" disabled={channelsLoading || $controller.pendingAction === "saving"} onclick={loadChannels}>{m.picture_channels_reload()}</Button>
						{/if}
						{#if $controller.consent}
							<Button size="sm" variant="primary" disabled={busy} aria-describedby="{id}-description" onclick={send}>
								{m.picture_send_to({ name: $controller.consent.label })}
							</Button>
						{/if}
					</div>
				{:else}
					<details>
						<summary>{m.picture_description()}</summary>
						<p>{$controller.preview.description}</p>
					</details>
					{#if !$controller.sendAttempted}
						<Button size="sm" disabled={busy} onclick={openChooser}>{m.picture_choose_channel()}</Button>
					{:else if !busy && !uncertain && $controller.deliveryOutcome !== "sent"}
						<Button size="sm" onclick={() => controller.refresh()}>{m.picture_refresh()}</Button>
					{/if}
				{/if}
			{:else if !busy && !uncertain}
				<div class="tools">
					{#if editable}
						<Button data-edit onclick={beginEdit}>{activity ? m.recap_choose() : m.picture_edit()}</Button>
					{/if}
					{#if applied}
						<Button onclick={() => apply()}>{activity ? m.recap_reset() : m.picture_reset()}</Button>
					{/if}
					<Button data-retry onclick={() => controller.refresh()}>{stale ? m.picture_refresh() : m.picture_retry()}</Button>
				</div>
			{/if}
		{/if}
	</section>
	<footer>
		<p role="status" class:sr-only={!delivery} class:warning={!!$controller.deliveryOutcome && $controller.deliveryOutcome !== "sent"}>
			{delivery}
		</p>
		<p role="status" class:sr-only={!localStatus} class:warning={stale || broken || $controller.status === "error" || $controller.outcome === "saveFailed" || $controller.outcome === "copyFailed"}>
			{localStatus}
		</p>
		<div class="actions">
			{#if editing}
				<Button variant="ghost" onclick={cancelEdit}>{m.picture_cancel()}</Button>
				{#if activity}
					<Button variant="primary" disabled={!chosen.size} onclick={applySelection}>{m.picture_apply()}</Button>
				{:else}
					<Button variant="primary" disabled={!draft || !result} onclick={() => draft && apply(draft)}>{m.picture_apply()}</Button>
				{/if}
			{:else}
				<Button variant="ghost" onclick={close}>{m.picture_close()}</Button>
				<Button data-copy disabled={!ready || busy} onclick={copy}>{m.picture_copy()}</Button>
				<Button variant="primary" data-save disabled={!ready || busy} onclick={save}>{m.picture_save()}</Button>
			{/if}
		</div>
	</footer>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		margin: auto;
		width: min(460px, calc(100vw - 20px));
		max-width: none;
		max-height: calc(100dvh - 20px);
		border: 1px solid var(--gold-trim);
		border-radius: 12px;
		background: var(--surface-low);
		color: var(--ink);
		box-shadow: var(--shadow-overlay);
		font-size: var(--fs-body);
		overflow: auto;
	}
	dialog[open] { display: flex; flex-direction: column; }
	dialog.zoom { width: min(1040px, calc(100vw - 20px)); }
	dialog::backdrop { background: rgb(9 17 20 / 62%); }
	header, footer { flex: none; }
	header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
	header p { color: var(--gold-caption); font-size: var(--fs-meta); }
	h2 { color: var(--gold-heading); font: var(--fw-title) var(--fs-title)/1.4 "IBM Plex Sans", sans-serif; }
	.dismiss { color: var(--gold-heading); border: 1px solid #cda86a77; border-radius: 50%; width: 30px; height: 30px; flex: none; font-size: 20px; cursor: pointer; }
	.dismiss:hover, .dismiss:focus-visible { background: #cda86a33; }
	.dismiss:disabled { opacity: 0.6; cursor: default; }
	.body { display: grid; min-height: 84px; gap: 12px; padding: 16px; overflow: auto; overflow-wrap: anywhere; grid-template-columns: minmax(0,1fr); align-content: start; }
	.canvas { border-radius: 8px; overflow: auto; background: var(--gold-wash); }
	.canvas img { width: min(100%, 320px); height: auto; display: block; margin-inline: auto; }
	.canvas.recipe img { width: min(100%, 288px); }
	.zoom .canvas { max-height: 55dvh; }
	.zoom .canvas img { max-width: none; width: auto; margin: auto; }
	.options { display: flex; flex-wrap: wrap; gap: 6px 16px; }
	.choice { display: flex; gap: 8px; align-items: center; cursor: pointer; }
	.choice input, .choice b { flex: none; }
	.choice span { flex: 1; }
	.editor { display: grid; gap: 10px; min-width: 0; }
	h3 { font-weight: var(--fw-title); }
	.primary-row { display: flex; justify-content: space-between; gap: 12px; padding: 10px; background: var(--gold-wash); color: var(--gold-ink); border-radius: 8px; }
	.primary-row b { flex: none; }
	.tools, .actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; align-items: center; }
	.actions { justify-content: flex-end; }
	details { border-top: 1px solid var(--gold-line); padding-top: 8px; }
	summary { color: var(--gold-ink); cursor: pointer; font-weight: var(--fw-title); }
	details p { margin-top: 6px; line-height: 1.65; }
	.discord-options { display: grid; gap: 8px; border-top: 1px solid var(--gold-line); padding-top: 8px; }
	.description-label, .discord-options label { font-weight: var(--fw-title); }
	.discord-options select { width: 100%; padding: 6px; border: 1px solid var(--gold-line); border-radius: 6px; background: var(--surface); }
	.discord-options :global(button) { max-width: 100%; white-space: normal; }
	.body p, footer p { color: var(--ink-muted); }
	.body p.edited { color: var(--teal); }
	footer { display: grid; gap: 8px; border-top: 1px solid var(--gold-line); background: var(--surface); padding: 10px 14px; }
	footer p { font-size: var(--fs-meta); }
	footer .warning { color: var(--rust-ink); }
	@media (max-width: 400px) {
		.body { padding: 12px 10px; }
		.actions :global(button) { flex: 1 1 auto; }
	}
</style>
