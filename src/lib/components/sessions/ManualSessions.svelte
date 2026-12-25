<script lang="ts">
	import { onMount, tick } from "svelte";
	import { Button, Input, QuantityInput } from "$lib/components/ui";
	import ConfirmPanel from "$lib/components/ui/ConfirmPanel.svelte";
	import type { FishingEntry, GatheringEntry } from "$lib/models/session-sharing";
	import { m } from "$lib/paraglide/messages";
	import { getLocale } from "$lib/paraglide/runtime";
	import { searchExtraOutputs } from "$lib/services/craft-extra-outputs";
	import { searchFish } from "$lib/services/fishing-zones";
	import { savesBlocked } from "$lib/services/load-guard";
	import { fishingDataStore } from "$lib/stores/fishing";
	import { ensureItemIndex, itemIndexStore } from "$lib/stores/item-info";
	import { fishingSessionStore, gatheringSessionStore } from "$lib/stores/manual-sessions";
	import { openPicture } from "$lib/stores/picture-request";
	import { formatDuration, formatListDate } from "$lib/utils/format";

	type Activity = "fishing" | "gathering";
	type Mode = "session" | "history";
	type Choice = { key: string | null; name: string };
	type Row = Choice & { count: number };
	const PAGE_SIZE = 15;

	let { activity, mode, onSelect }: {
		activity: Activity;
		mode: Mode;
		onSelect: (mode: Mode) => void;
	} = $props();

	const uid = $props.id();
	const fishing = $derived(activity === "fishing");
	const store = $derived(fishing ? fishingSessionStore : gatheringSessionStore);
	const current = $derived(fishing ? $fishingSessionStore : $gatheringSessionStore);
	const draft = $derived(current.draft);
	const fishDraft = $derived(draft && "catches" in draft ? draft : null);
	const history = $derived(current.history);
	let page = $state(0);
	let expanded = $state<string | null>(null);
	const pageCount = $derived(Math.ceil(history.length / PAGE_SIZE));
	const currentPage = $derived(Math.min(page, Math.max(0, pageCount - 1)));
	const entries = $derived(history.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE));
	const review = $derived(draft?.state === "review");
	const running = $derived(draft?.state === "running");
	const catalogAvailable = $derived(fishing ? !!$fishingDataStore : !!$itemIndexStore);
	const startLabel = $derived(fishing ? m.manual_session_start_fishing() : m.manual_session_start_timed());
	const addLabel = $derived(fishing ? m.manual_session_add_catch() : m.manual_session_add_item());

	let elapsed = $state<number | undefined>();
	let query = $state("");
	let selected = $state<Choice>();
	let quantity = $state("1");
	let error = $state<"quantity" | "save" | "load" | null>(null);
	let working = $state(false);
	let catalogLoading = $state(false);
	let mounted = false;
	let confirm = $state<{ kind: "discard" } | { kind: "delete"; id: string } | null>(null);
	// Main-window startup awaits both stores. Recheck the guard when a retry or data clear publishes.
	const loadBlocked = $derived.by(() => {
		void current;
		return savesBlocked(fishing ? "fishing-sessions" : "gathering-sessions");
	});
	const unavailable = $derived(loadBlocked || error === "load");
	const blocked = $derived(working || current.write === "failed" || unavailable);

	onMount(() => {
		mounted = true;
		if (!fishing) void loadItemCatalog();
		return () => { mounted = false; };
	});

	$effect(() => {
		const initial = draft?.elapsedMs;
		elapsed = initial;
		if (mode !== "session" || !running) return;
		const update = () => { elapsed = store.elapsedMs(); };
		update();
		const interval = setInterval(update, 250);
		return () => clearInterval(interval);
	});

	const matches = $derived.by<Choice[]>(() => {
		if (!fishing) {
			return searchExtraOutputs($itemIndexStore?.usage.values() ?? [], query, [])
				.map(({ itemId, name }) => ({ key: itemId, name }));
		}
		const data = $fishingDataStore;
		if (!data) return [];
		return searchFish(data.fish.fish, query, data.byFish, { spanish: getLocale() === "es" })
			.map(({ fish }) => ({ key: String(fish.id), name: (getLocale() === "es" && fish.es) || fish.en }));
	});
	const zones = $derived(fishing ? ($fishingDataStore?.zones.zones ?? [])
		.filter((zone) => zone.kind === "water")
		.toSorted((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)) : []);

	const zoneNameCounts = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const { name } of zones) counts.set(name, (counts.get(name) ?? 0) + 1);
		return counts;
	});
	const draftRows = $derived(draft ? rowsFor(draft) : []);

	async function loadItemCatalog() {
		catalogLoading = true;
		try {
			await ensureItemIndex();
		} catch {
			// The catalog is optional. The existing recorded rows remain usable.
		} finally {
			catalogLoading = false;
		}
	}

	function clearSelection() {
		selected = undefined;
		query = "";
		quantity = "1";
		error = null;
	}

	function clearDraftControls() {
		clearSelection();
		confirm = null;
	}

	async function changePage(next: number) {
		page = next;
		expanded = null;
		confirm = null;
		await tick();
		if (mounted && mode === "history") document.getElementById(`${uid}-latest`)?.focus();
	}

	async function showSavedHistory() {
		if (!mounted || mode !== "session") return;
		clearDraftControls();
		onSelect("history");
		await changePage(0);
	}

	function rowsFor(entry: Pick<FishingEntry, "catches"> | Pick<GatheringEntry, "items">): Row[] {
		if ("catches" in entry) {
			return entry.catches.map(({ fishId, name, count }) => ({
				key: fishId === null ? null : String(fishId),
				name: fishId === null ? m.manual_session_other_fish() : name,
				count,
			}));
		}
		return entry.items.map(({ itemId, name, count }) => ({ key: itemId, name, count }));
	}

	function displayName(choice: Choice, choices: readonly Choice[]): string {
		const { key, name } = choice;
		return key !== null && choices.some((other) => other.key !== key && other.name === name)
			? m.manual_session_item_identity({ name, key }) : name;
	}

	function displayDuration(ms: number | undefined): string {
		return ms === undefined ? m.picture_no_time() : formatDuration(Math.floor(ms / 1000));
	}

	function numberLabel(value: number): string {
		return value.toLocaleString(getLocale());
	}

	function parseWhole(raw: string, minimum: number): number | undefined {
		const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
		return Number.isSafeInteger(value) && value >= minimum ? value : undefined;
	}

	function start(timed = true) {
		const started = fishing ? fishingSessionStore.start() : gatheringSessionStore.start(timed);
		if (!started) error = "load";
		else {
			clearDraftControls();
			onSelect("session");
		}
	}

	async function pick(choice: Choice) {
		selected = choice;
		error = null;
		await tick();
		document.getElementById(`${uid}-add-quantity`)?.focus();
	}

	async function add(event: SubmitEvent) {
		event.preventDefault();
		if (!selected || blocked) return;
		const count = parseWhole(quantity, 1);
		const added = count !== undefined && (fishing
			? fishingSessionStore.addCatch(selected.key === null ? null : Number(selected.key), count)
			: selected.key !== null && gatheringSessionStore.addItem(selected.key, count));
		error = added ? null : "quantity";
		if (!added) return;
		const addedOther = selected.key === null;
		clearSelection();
		await tick();
		document.getElementById(`${uid}-${addedOther ? "other" : "search"}`)?.focus();
	}

	function changeCount(digits: string, row: Row) {
		const next = parseWhole(digits, 1);
		const accepted = next !== undefined && (next === row.count || (fishing
			? fishingSessionStore.setCatchCount(row.key === null ? null : Number(row.key), next)
			: row.key !== null && gatheringSessionStore.setItemCount(row.key, next)));
		error = accepted ? null : "quantity";
	}

	function remove(row: Row) {
		if (fishing) fishingSessionStore.removeCatch(row.key === null ? null : Number(row.key));
		else if (row.key !== null) gatheringSessionStore.removeItem(row.key);
		error = null;
	}

	function changeZone(key: string) {
		const zone = zones.find((candidate) => candidate.key === key);
		fishingSessionStore.setZone(zone && { key: zone.key, name: zone.name });
	}

	function changeSilver(digits: string, previous: number | undefined) {
		const next = parseWhole(digits, 0);
		const accepted = next !== undefined && (next === previous || fishingSessionStore.setSilverReceived(next));
		error = accepted ? null : "quantity";
	}

	async function save() {
		if (blocked || selected) return;
		error = null;
		working = true;
		try {
			if (await store.save()) await showSavedHistory();
			else if (mounted && mode === "session") error = "save";
		} finally {
			working = false;
		}
	}

	async function retry() {
		if (working) return;
		const attemptedSave = error === "save";
		working = true;
		try {
			if (!(await store.retry()) || !mounted) return;
			error = null;
			if (attemptedSave && !current.draft) await showSavedHistory();
		} finally {
			working = false;
		}
	}

	async function performConfirmation() {
		const action = confirm;
		confirm = null;
		if (!action || blocked) return;
		if (action.kind === "discard") {
			if (store.discard(true)) clearDraftControls();
		} else {
			working = true;
			try {
				await store.deleteHistory(action.id, true);
			} finally {
				working = false;
			}
		}
	}
</script>

{#if current.write === "failed" || unavailable}
	<div class="manual-status" role="status">
		{unavailable ? m.manual_session_unavailable() : m.manual_session_write_failed()}
		<Button variant="secondary" size="sm" disabled={working} onclick={retry}>{m.discord_notifications_retry()}</Button>
	</div>
{:else if current.write === "saving"}
	<!-- A save takes a few milliseconds and runs often: a visible line would only push the buttons down and back. -->
	<p class="sr-only" role="status">{m.manual_session_saving()}</p>
{/if}

{#if mode === "session"}
	{#if !draft}
		<div class="manual-actions">
			<Button variant="primary" size="sm" disabled={blocked} onclick={() => start()}>{startLabel}</Button>
			{#if !fishing}
				<Button variant="secondary" size="sm" disabled={blocked} onclick={() => start(false)}>{m.manual_session_untimed()}</Button>
			{/if}
		</div>
	{:else}
		{#key draft.id}
			<div class="manual-session">
				<div class="manual-actions">
					{#if elapsed !== undefined}
						<strong class="manual-clock" role="timer" aria-label={m.manual_session_active_time()}>{displayDuration(elapsed)}</strong>
					{/if}
					{#if review}
						<span>{m.manual_session_review()}</span>
					{:else if !running}
						<span>{m.discord_notifications_paused()}</span>
					{/if}
					{#if running}
						<Button variant="secondary" size="sm" disabled={blocked} onclick={store.pause}>{m.grinding_timer_pause()}</Button>
					{:else if draft.elapsedMs !== undefined}
						<Button variant="secondary" size="sm" disabled={blocked} onclick={store.resume}>{m.grinding_timer_resume()}</Button>
					{/if}
					{#if !review}
						<Button variant="primary" size="sm" disabled={blocked} onclick={store.stop}>{m.manual_session_stop()}</Button>
					{/if}
				</div>
				{#if draft.elapsedMs !== undefined && !review}
					<p class="manual-note">{m.manual_session_checkpoint()}</p>
				{/if}

				{#if draftRows.length}
					<ul class="manual-list">
						{#each draftRows as row (row.key)}
							{@const name = displayName(row, draftRows)}
							<li class="manual-row">
								<span>{name}</span>
								<QuantityInput class="manual-number" strictDigits
									aria-label={m.craft_extras_quantity({ name })} value={row.count} disabled={blocked}
									oncommit={(digits) => changeCount(digits, row)} />
								<Button variant="ghost" size="sm" disabled={blocked} aria-label={m.craft_extras_remove_named({ name })}
									onclick={() => remove(row)}>{m.craft_extras_remove()}</Button>
							</li>
						{/each}
					</ul>
				{:else if review}
					<p class="manual-note">{fishing ? m.manual_session_zero_catches() : m.manual_session_item_required()}</p>
				{/if}

				<form class="manual-form" novalidate onsubmit={add}>
					{#if selected}
						<div class="manual-actions">
							<label for="{uid}-add-quantity">{m.craft_extras_quantity({ name: displayName(selected, matches) })}</label>
							<QuantityInput id="{uid}-add-quantity" class="manual-number" strictDigits value={quantity}
								disabled={blocked} oninput={(digits) => { quantity = digits; }} />
							<Button variant="secondary" size="sm" type="submit" disabled={blocked}>{addLabel}</Button>
							<Button variant="ghost" size="sm" type="button" onclick={clearSelection}>{m.picture_cancel()}</Button>
						</div>
					{:else}
						{#if catalogAvailable}
							<label for="{uid}-search">{fishing ? m.manual_session_find_fish() : m.craft_extras_search()}</label>
							<Input id="{uid}-search" type="search" data-app-search bind:value={query} disabled={blocked} />
							{#if matches.length}
								<ul class="manual-list manual-options">
									{#each matches as choice (choice.key)}
										<li><Button variant="ghost" size="sm" type="button" disabled={blocked}
											onclick={() => pick(choice)}>{displayName(choice, matches)}</Button></li>
									{/each}
								</ul>
							{:else if query.trim().length >= 2}
								<p class="manual-note" role="status">{m.craft_extras_no_matches()}</p>
							{/if}
						{:else}
							{#if !fishing && catalogLoading}
								<p class="manual-note" role="status">{m.manual_session_loading_catalog()}</p>
							{:else}
								<p class="manual-note" role="status">{fishing ? m.manual_session_no_fish_catalog() : m.manual_session_no_item_catalog()}</p>
								{#if !fishing}
									<Button variant="ghost" size="sm" type="button" onclick={loadItemCatalog}>{m.discord_notifications_retry()}</Button>
								{/if}
							{/if}
						{/if}
						{#if fishing}
							<Button id="{uid}-other" variant="secondary" size="sm" type="button" disabled={blocked}
								onclick={() => pick({ key: null, name: m.manual_session_other_fish() })}>{m.manual_session_other_fish()}</Button>
						{/if}
					{/if}
				</form>

				{#if fishDraft}
					<div class="manual-fields">
						{#if zones.length || fishDraft.zone}
							<label for="{uid}-zone">{m.manual_session_zone()}</label>
							<select id="{uid}-zone" disabled={blocked} value={fishDraft.zone?.key ?? ""}
								onchange={(event) => changeZone(event.currentTarget.value)}>
								<option value="">{m.manual_session_no_zone()}</option>
								{#if fishDraft.zone && !zones.some((zone) => zone.key === fishDraft?.zone?.key)}
									<option value={fishDraft.zone.key}>{fishDraft.zone.name}</option>
								{/if}
								{#each zones as zone (zone.key)}
									<option value={zone.key}>{(zoneNameCounts.get(zone.name) ?? 0) > 1
										? m.manual_session_item_identity({ name: zone.name, key: zone.key }) : zone.name}</option>
								{/each}
							</select>
						{/if}
						<label for="{uid}-silver">{m.manual_session_silver()}</label>
						<div class="manual-actions">
							<QuantityInput id="{uid}-silver" class="manual-number" strictDigits value={fishDraft.silverReceived ?? ""}
								disabled={blocked} oncommit={(digits) => changeSilver(digits, fishDraft?.silverReceived)} />
							{#if fishDraft.silverReceived !== undefined}
								<Button variant="ghost" size="sm" disabled={blocked} onclick={() => {
									fishingSessionStore.setSilverReceived(undefined);
									error = null;
								}}>{m.manual_session_clear_silver()}</Button>
							{/if}
						</div>
					</div>
				{/if}
				{#if error === "quantity"}
					<p class="manual-note" role="status">{m.manual_session_quantity_invalid()}</p>
				{:else if error === "save" && current.write !== "failed"}
					<p class="manual-note" role="status">{m.manual_session_save_unavailable()}</p>
				{/if}

				<div class="manual-actions">
					{#if review}
						<Button variant="primary" size="sm" disabled={blocked || !!selected || (!fishing && !draftRows.length)}
							onclick={save}>{m.manual_session_save()}</Button>
					{/if}
					<Button variant="ghost" size="sm" disabled={blocked}
						onclick={() => { confirm = { kind: "discard" }; }}>{m.manual_session_discard()}</Button>
				</div>
				{#if confirm?.kind === "discard"}
					<ConfirmPanel message={m.manual_session_confirm_discard()} confirmLabel={m.manual_session_discard()}
						cancelLabel={m.picture_cancel()} onConfirm={performConfirmation} onCancel={() => { confirm = null; }} />
				{/if}
			</div>
		{/key}
	{/if}
{:else if history.length === 0}
	{#if !unavailable}<p class="manual-note">{m.manual_session_no_history()}</p>{/if}
	{#if draft}
		<Button variant="secondary" size="sm" onclick={() => onSelect("session")}>{m.manual_session_session()}</Button>
	{:else}
		<Button variant="primary" size="sm" disabled={blocked} onclick={() => start()}>{startLabel}</Button>
		{#if !fishing}
			<Button variant="secondary" size="sm" disabled={blocked} onclick={() => start(false)}>{m.manual_session_untimed()}</Button>
		{/if}
	{/if}
{:else}
	<ul class="manual-list">
		{#each entries as entry, index (entry.id)}
			{@const rawRows = "catches" in entry ? entry.catches : entry.items}
			{@const count = numberLabel(rawRows.reduce((total, row) => total + row.count, 0))}
			<li class="paper-card manual-entry">
				<details open={expanded === entry.id} ontoggle={(event) => {
					if (event.currentTarget.open) {
						if (expanded !== entry.id) confirm = null;
						expanded = entry.id;
					} else if (expanded === entry.id) {
						expanded = null;
						confirm = null;
					}
				}}>
					<summary id={index === 0 ? `${uid}-latest` : undefined}>
						{#if "endedAtMs" in entry}
							{formatListDate(entry.endedAtMs, getLocale(), new Date())} ·
						{/if}
						{displayDuration(entry.elapsedMs)} ·
						{fishing ? m.manual_session_fish_total({ count }) : m.manual_session_item_total({ count })}
						{#if "zone" in entry && entry.zone} · {entry.zone.name}{/if}
					</summary>
					{#if expanded === entry.id}
						{@const rows = rowsFor(entry)}
						{#if rows.length}
							<ul class="manual-list manual-details">
								{#each rows as row (row.key)}
									<li>{displayName(row, rows)} × {numberLabel(row.count)}</li>
								{/each}
							</ul>
						{/if}
						{#if "silverReceived" in entry && entry.silverReceived !== undefined}
							<p class="manual-note">{m.manual_session_silver()}: {numberLabel(entry.silverReceived)}</p>
						{/if}
						<div class="manual-actions">
							<Button variant="secondary" size="sm" disabled={blocked || current.write !== "idle"}
								onclick={() => openPicture({ kind: activity, entryId: entry.id })}>{m.manual_session_share()}</Button>
							<Button variant="ghost" size="sm" disabled={blocked}
								onclick={() => { confirm = { kind: "delete", id: entry.id }; }}>{m.inventory_delete_title()}</Button>
						</div>
						{#if confirm?.kind === "delete" && confirm.id === entry.id}
							<ConfirmPanel message={m.manual_session_confirm_delete()} confirmLabel={m.inventory_delete_title()}
								cancelLabel={m.picture_cancel()} onConfirm={performConfirmation} onCancel={() => { confirm = null; }} />
						{/if}
					{/if}
				</details>
			</li>
		{/each}
	</ul>
	{#if pageCount > 1}
		<nav class="manual-actions manual-pagination" aria-label={m.manual_session_history()}>
			<Button variant="secondary" size="sm" disabled={currentPage === 0}
				onclick={() => changePage(currentPage - 1)}>{m.manual_session_previous()}</Button>
			<span>{m.manual_session_page({ page: currentPage + 1, total: pageCount })}</span>
			<Button variant="secondary" size="sm" disabled={currentPage + 1 >= pageCount}
				onclick={() => changePage(currentPage + 1)}>{m.manual_session_next()}</Button>
		</nav>
	{/if}
{/if}

<style>
	.manual-session, .manual-form, .manual-entry, details[open] { display: grid; gap: 8px; min-width: 0; }
	details[open] > summary { margin-bottom: 8px; }
	summary { cursor: pointer; }
	.manual-actions, .manual-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
	.manual-note { margin: 0; color: var(--ink-muted); }
	.manual-status { margin-bottom: 8px; color: var(--destructive); }
	.manual-clock { font-variant-numeric: tabular-nums; }
	.manual-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
	.manual-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(4rem, 0.6fr) auto; gap: 6px; align-items: center; }
	.manual-row span, summary { overflow-wrap: anywhere; }
	.manual-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 6px; align-items: center; }
	.manual-fields select { width: 100%; background: var(--card-bg); color: var(--ink); border: 1px solid var(--card-border); border-radius: 8px; padding: 8px; }
	.manual-form > :global(button) { justify-self: start; }
	:global(.manual-number) { min-width: 0; width: 100%; }
	.manual-actions > :global(.manual-number) { width: 7rem; }
	.manual-pagination { margin-top: 8px; }
	.manual-details { margin-bottom: 8px; }
	.manual-options { max-height: 12rem; overflow: auto; }
	.manual-entry { padding: 10px; }
</style>
