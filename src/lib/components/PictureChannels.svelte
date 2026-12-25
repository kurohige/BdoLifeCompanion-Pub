<script lang="ts">
	import { tick } from "svelte";
	import { m } from "$lib/paraglide/messages";
	import { getLocale } from "$lib/paraglide/runtime";
	import type { PictureRequest, SharingChannel } from "$lib/models/session-sharing";
	import { pictureChannels, type PictureChannelError } from "$lib/services/picture-channels";
	import { discordNotifications } from "$lib/stores/discord-notifications";
	import { Button, ConfirmPanel } from "./ui";
	import PicturePreview from "./PicturePreview.svelte";

	type Form = { kind: "add" } | { kind: "rename" | "replace" | "remove"; channel: SharingChannel; name: string };
	type Action = "list" | "connect" | Form["kind"];
	type Notice = PictureChannelError | "saved" | "removed";

	const id = $props.id();
	let expanded = $state(false);
	let channels = $state<SharingChannel[] | null>(null);
	let busy = $state<Action | null>(null);
	let notice = $state<Notice | null>(null);
	let form = $state<Form | null>(null);
	/** The add form shows the link field instead of the Discord login. */
	let paste = $state(false);
	let testLocale = $state<PictureRequest["locale"] | null>(null);
	let passwordInput = $state<HTMLInputElement>();
	let labelInput = $state<HTMLInputElement>();
	let editForm = $state<HTMLFormElement>();
	let panel = $state<HTMLElement>();
	let trigger: HTMLElement | null = null;
	let alive = true;

	const noticeText = $derived.by(() => {
		if (busy === "list") return m.picture_channels_loading();
		if (busy === "connect") return m.discord_connect_waiting();
		if (busy) return m.picture_channels_working();
		switch (notice) {
			case "saved": return m.picture_channels_saved();
			case "removed": return m.picture_channels_removed();
			case "invalidLabel": return m.picture_channels_error_label();
			case "invalidWebhook": return m.discord_notifications_invalid_url();
			case "duplicateLabel": return m.picture_channels_error_duplicate_label();
			case "duplicateWebhook": return m.picture_channels_error_duplicate_webhook();
			case "stale": return m.picture_channels_error_stale();
			case "unavailable": return m.picture_channels_error_unavailable();
			case "forbidden": return m.picture_channels_error_forbidden();
			case "cancelled": return m.discord_connect_cancelled();
			case "timedOut": return m.discord_connect_timed_out();
			case "offline": return m.discord_connect_offline();
			case "portInUse": return m.discord_connect_port();
			default: return "";
		}
	});

	$effect(() => {
		const field = passwordInput;
		return () => { if (field) field.value = ""; };
	});

	$effect(() => () => {
		alive = false;
		if (busy === "connect") discordNotifications.cancelConnect();
	});

	function clearPassword() {
		if (passwordInput) passwordInput.value = "";
	}

	async function focus(element: HTMLElement | null = null, fallback = "[data-channel-add]") {
		await tick();
		if (!alive || !expanded) return;
		if (element?.isConnected && !element.matches(":disabled")) element.focus();
		else panel?.querySelector<HTMLElement>(fallback)?.focus();
	}

	function closeForm() {
		clearPassword();
		const returnTo = trigger;
		trigger = null;
		form = null;
		paste = false;
		return returnTo;
	}

	async function run(action: Action, operation: () => ReturnType<typeof pictureChannels.list>) {
		if (busy) return;
		busy = action;
		notice = null;
		const result = await operation();
		if (!alive) return;
		busy = null;
		clearPassword();
		if (result.ok) {
			channels = result.channels;
			if (action !== "list") notice = action === "remove" ? "removed" : "saved";
			void focus(closeForm());
			return;
		}
		notice = result.error;
		if (result.error === "stale" || action === "list") channels = null;
		if (!channels) {
			closeForm();
			void focus(null, "[data-channel-reload]");
		} else if (action === "remove") {
			void focus(closeForm());
		} else if (result.error === "invalidLabel" || result.error === "duplicateLabel") {
			void focus(labelInput ?? null, "[data-channel-submit]");
		} else if (action === "connect") {
			void focus(null, "[data-channel-connect]");
		} else {
			void focus(passwordInput ?? null, "[data-channel-submit]");
		}
	}

	function reload() {
		void run("list", pictureChannels.list);
	}

	function toggle() {
		if (busy) return;
		expanded = !expanded;
		if (expanded) reload();
		else {
			closeForm();
			channels = null;
			notice = null;
		}
	}

	async function start(next: Form, event: MouseEvent) {
		if (busy || form) return;
		trigger = event.currentTarget as HTMLElement;
		notice = null;
		form = next;
		await tick();
		if (next.kind === "add" || next.kind === "rename") labelInput?.focus();
		if (next.kind === "replace") passwordInput?.focus();
	}

	function connect() {
		const label = labelInput?.value ?? "";
		void run("connect", () => pictureChannels.connect(label, getLocale()));
		void focus(null, "[data-channel-cancel]");
	}

	async function pasteLink() {
		paste = true;
		notice = null;
		await tick();
		(labelInput?.value ? passwordInput : labelInput)?.focus();
	}

	function cancel() {
		// The login answers "cancelled", which gives the form back.
		if (busy === "connect") return discordNotifications.cancelConnect();
		if (busy) return;
		notice = null;
		void focus(closeForm());
	}

	function escape(event: KeyboardEvent) {
		if (event.key !== "Escape" || (busy && busy !== "connect") || !(event.target instanceof Node) || !editForm?.contains(event.target)) return;
		event.preventDefault();
		event.stopPropagation();
		cancel();
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		const draft = form;
		if (busy || !draft || draft.kind === "remove") return;
		if (draft.kind === "add" && !paste) return connect();
		const url = passwordInput?.value ?? "";
		const label = labelInput?.value ?? "";
		clearPassword();
		if (draft.kind === "add") void run(draft.kind, () => pictureChannels.add(label, url));
		if (draft.kind === "rename") void run(draft.kind, () => pictureChannels.rename(draft.channel, label));
		if (draft.kind === "replace") void run(draft.kind, () => pictureChannels.replace(draft.channel, url));
	}

	function remove() {
		const draft = form;
		if (draft?.kind === "remove") void run(draft.kind, () => pictureChannels.remove(draft.channel));
	}
</script>

<svelte:window onkeydown={escape} />

<section class="channels" aria-labelledby="{id}-title" bind:this={panel}>
	<header class="heading">
		<div class="heading-copy">
			<h4 id="{id}-title">{m.picture_channels_title()}</h4>
			<p class="text-fs-meta text-muted-foreground">{m.picture_channels_summary()}</p>
		</div>
		<Button type="button" size="sm" aria-controls="{id}-content" aria-expanded={expanded}
			aria-disabled={busy !== null} onclick={toggle}>
			{expanded ? m.picture_channels_close() : m.picture_channels_open()}
		</Button>
	</header>

	<div id="{id}-content" class="content" hidden={!expanded}>
		{#if expanded}
			<p class="text-fs-meta text-muted-foreground">{m.picture_channels_privacy()}</p>
			<p id="{id}-status" class:sr-only={!noticeText} class:notice={!!noticeText}
				role="status" aria-atomic="true">{noticeText}</p>
			{#if channels}
				{#if channels.length}
					<ul class="channel-list">
						{#each channels as channel, index (channel.id)}
							{@const unavailable = channel.state === "unavailable"}
							{@const name = unavailable ? m.picture_channels_unavailable_name({ number: index + 1 }) : channel.label}
							<li class="channel-row">
								<div class="channel-name">
									<bdi>{name}</bdi>
									{#if unavailable}
										<p class="text-fs-meta text-muted-foreground">{m.picture_channels_unavailable_help()}</p>
									{/if}
								</div>
								<div class="actions">
									{#if !unavailable}
										<Button size="sm" disabled={!!form || !!busy} aria-label={m.picture_channels_rename_target({ name })}
											onclick={(event) => start({ kind: "rename", channel, name }, event)}>{m.picture_channels_rename()}</Button>
										<Button size="sm" disabled={!!form || !!busy} aria-label={m.picture_channels_replace_target({ name })}
											onclick={(event) => start({ kind: "replace", channel, name }, event)}>{m.picture_channels_replace()}</Button>
									{/if}
									<Button size="sm" variant="danger" disabled={!!form || !!busy} aria-label={m.picture_channels_remove_target({ name })}
										onclick={(event) => start({ kind: "remove", channel, name }, event)}>{m.picture_channels_remove()}</Button>
								</div>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-fs-meta text-muted-foreground">{m.picture_channels_empty()}</p>
				{/if}
				<div class="actions">
					<Button size="sm" variant="primary" disabled={!!form || !!busy} data-channel-add
						onclick={(event) => start({ kind: "add" }, event)}>{m.picture_channels_add()}</Button>
					{#if channels.some((channel) => channel.state === "ready")}
						<Button size="sm" disabled={!!form || !!busy} onclick={() => { testLocale = getLocale(); }}>
							{m.picture_test_title()}
						</Button>
					{/if}
				</div>
			{:else if !busy}
				<div class="actions">
					<Button size="sm" onclick={reload} data-channel-reload>{m.picture_channels_reload()}</Button>
				</div>
			{/if}

			{#if form?.kind === "remove"}
				{#if !busy}
					<ConfirmPanel message={m.picture_channels_remove_confirm({ name: form.name })}
						confirmLabel={m.picture_channels_remove()} cancelLabel={m.discord_notifications_cancel()}
						onConfirm={remove} onCancel={cancel} />
				{/if}
			{:else if form}
				<form class="channel-form" autocomplete="off" bind:this={editForm} onsubmit={submit}>
					<h5>{form.kind === "add" ? m.picture_channels_add() : form.kind === "rename"
						? m.picture_channels_rename_target({ name: form.name }) : m.picture_channels_replace_target({ name: form.name })}</h5>
					{#if form.kind !== "replace"}
						<label for="{id}-label">{m.picture_channels_label()}</label>
						<input id="{id}-label" type="text" autocomplete="off" spellcheck={false} maxlength="128" bind:this={labelInput}
							value={form.kind === "rename" ? form.channel.label : ""} disabled={!!busy}
							aria-invalid={notice === "invalidLabel" || notice === "duplicateLabel"} aria-describedby="{id}-status" />
					{/if}
					{#if form.kind === "add" && !paste}
						<p class="text-fs-meta text-muted-foreground">{m.discord_connect_help()} {m.picture_channels_storage()}</p>
					{:else if form.kind !== "rename"}
						<label for="{id}-url">{m.discord_notifications_webhook_url()}</label>
						<input id="{id}-url" type="password" autocomplete="off" autocapitalize="off" spellcheck={false}
							maxlength="512" bind:this={passwordInput} disabled={!!busy}
							aria-invalid={notice === "invalidWebhook" || notice === "duplicateWebhook"} aria-describedby="{id}-status" />
						<p class="text-fs-meta text-muted-foreground">{m.picture_channels_storage()}</p>
					{/if}
					<div class="actions">
						{#if form.kind === "add" && !paste}
							<Button size="sm" type="submit" variant="primary" disabled={!!busy} data-channel-connect>{m.discord_connect_button()}</Button>
							<Button size="sm" type="button" disabled={!!busy} onclick={pasteLink}>{m.discord_connect_paste()}</Button>
						{:else}
							<Button size="sm" type="submit" variant="primary" disabled={!!busy} data-channel-submit>{m.discord_notifications_save()}</Button>
						{/if}
						<Button size="sm" type="button" disabled={!!busy && busy !== "connect"} onclick={cancel} data-channel-cancel>{m.discord_notifications_cancel()}</Button>
					</div>
				</form>
			{/if}
		{/if}
	</div>
</section>

{#if testLocale}
	<PicturePreview {testLocale} onClose={() => { testLocale = null; }} />
{/if}

<style>
	.channels, .content, .channel-form { display: grid; gap: 0.6rem; min-width: 0; }
	.channels, .channel-form, .notice {
		padding: 0.65rem;
		border: 1px solid var(--card-border);
		border-radius: 0.75rem;
		background: var(--card-bg);
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.content[hidden] { display: none; }
	.heading, .channel-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; }
	.heading-copy, .channel-name { flex: 1 1 9rem; min-width: 0; }
	h4 { font-size: var(--fs-title); font-weight: var(--fw-title); }
	h5 { font-weight: var(--fw-strong); }
	.channel-row { border-top: 1px solid var(--card-border); padding: 0.45rem 0; }
	.channel-row:last-child { padding-bottom: 0; }
	.channel-name, .notice, .channel-form { font-size: var(--fs-body); }
	.notice { background: var(--chip); }
	.actions { display: flex; flex-wrap: wrap; gap: 0.35rem; }
	.channels :global(button) { max-width: 100%; white-space: normal; }
	input {
		width: 100%;
		min-width: 0;
		padding: 0.45rem 0.6rem;
		border: 1px solid var(--card-border);
		border-radius: 0.6rem;
		background: var(--card-bg);
	}
	input[aria-invalid="true"] { border-color: var(--rust); }
</style>
