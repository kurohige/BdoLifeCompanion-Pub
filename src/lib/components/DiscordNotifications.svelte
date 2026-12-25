<script lang="ts">
	import { onMount, tick } from "svelte";
	import { m } from "$lib/paraglide/messages";
	import type { DeliveryState, DiscordChoices, DiscordLocale, DiscordStatus } from "$lib/models/discord";
	import { discordNotifications } from "$lib/stores/discord-notifications";
	import type {
		DiscordCommandError, DiscordNotificationsController, DiscordResult,
	} from "$lib/stores/discord-notifications";
	import { Button, ConfirmPanel, ToggleSwitch } from "./ui";

	let { locale, bossLeadMinutes, controller = discordNotifications }: {
		locale: DiscordLocale;
		bossLeadMinutes: number;
		controller?: DiscordNotificationsController;
	} = $props();

	type Mode = "replace" | "disconnect" | "test";
	type Operation = "load" | "connect" | "save" | "choices" | "remove" | "test";
	type Notice = Exclude<DeliveryState, "idle"> | DiscordCommandError |
		"removed" | "testSent" | "saveFailed" | "choicesFailed" | "removeFailed";

	const icons = {
		send: "M21 3 3 10l7 3 3 8 8-18z M10 13 21 3",
		lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
		bossWarnings: "M5 10a7 7 0 1 1 14 0c0 5 2 6 2 7H3c0-1 2-2 2-7 M10 20q2 3 4 0",
		reminders: "M5 3h14v12l-5 6H5z M14 21v-6h5 M9 8h6 M9 12h3",
		timerExpiry: "M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M10 2h4 M12 2v4 M18 8l2-2 M12 14l3-4",
		includeReminderTitles: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M12 11v5 M12 7v.5",
	};

	const id = $props.id();
	const statusStore = $derived(controller.status);
	let panel: HTMLElement | undefined = $state();
	let passwordInput: HTMLInputElement | undefined = $state();
	let hasInput = $state(false);
	/** The form shows the link field instead of the Discord login. */
	let paste = $state(false);
	let mode = $state<Mode | null>(null);
	let busy = $state<Operation | null>("load");
	let outcome = $state<Notice | null>(null);
	let outcomeRevision = $state<number | null>(null);
	let retryChoices = $state<DiscordChoices | null>(null);
	let live = false;
	let trigger: HTMLElement | null = null;
	let now = $state(Date.now());

	const status = $derived($statusStore);
	const configured = $derived(status?.configured ?? false);
	const choices = $derived(status?.choices);
	const active = $derived(choices && (choices.bossWarnings || choices.reminders || choices.timerExpiry));
	const blocked = $derived(status?.lastResult === "replaceRequired");
	const storageProblem = $derived(status?.lastResult === "storageUnavailable");
	const cooling = $derived(status?.lastResult === "cooldown");
	const controlsLocked = $derived(busy !== null || mode !== null || blocked || storageProblem);
	const retryAtMs = $derived(cooling ? status?.retryAtMs : undefined);
	const seconds = $derived(retryAtMs === undefined ? 0 : Math.max(0, Math.ceil((retryAtMs - now) / 1000)));

	const noticeText = $derived.by(() => {
		if (busy) return "";
		const key = (!supersedesAction(status) && outcome) || status?.lastResult;
		switch (key) {
			case "queued": return m.discord_notifications_queued();
			case "sent": return m.discord_notifications_sent();
			case "testSent": return m.discord_notifications_test_sent();
			case "removed": return m.discord_notifications_disconnected();
			case "cooldown": return m.discord_notifications_cooldown();
			case "uncertain": return m.discord_notifications_uncertain();
			case "expired": return m.discord_notifications_expired();
			case "rejected": return m.discord_notifications_rejected();
			case "storageUnavailable": return m.discord_notifications_storage_unavailable();
			case "replaceRequired": return m.discord_notifications_blocked();
			case "invalidWebhook": return m.discord_notifications_invalid_url();
			case "duplicateWebhook": return m.picture_channels_error_duplicate_webhook();
			case "staleRevision": return m.discord_notifications_stale();
			case "busy": return m.discord_notifications_busy();
			case "cancelled": return m.discord_connect_cancelled();
			case "timedOut": return m.discord_connect_timed_out();
			case "offline": return m.discord_connect_offline();
			case "portInUse": return m.discord_connect_port();
			case "saveFailed": return m.discord_notifications_save_failed();
			case "choicesFailed": return m.discord_notifications_choices_failed();
			case "removeFailed": return m.discord_notifications_removal_failed();
			case "unavailable":
			case "mainWindowRequired":
			case "invalidInput": return m.discord_notifications_unavailable();
			default: return "";
		}
	});

	const progressText = $derived(busy === "load" ? m.discord_notifications_loading()
		: busy === "connect" ? m.discord_connect_waiting()
		: busy === "test" ? m.discord_notifications_sending()
		: busy === "remove" ? m.discord_notifications_removing()
		: busy ? m.discord_notifications_saving() : "");
	const indicator = $derived(blocked || storageProblem || cooling ? m.discord_notifications_paused()
		: busy ? m.discord_notifications_working()
		: !configured ? m.discord_notifications_not_connected()
		: active ? m.discord_notifications_alerts_on() : m.discord_notifications_alerts_off());
	const noticeError = $derived(blocked || storageProblem || outcome === "invalidWebhook" || outcome === "duplicateWebhook" ||
		outcome === "timedOut" || outcome === "offline" || outcome === "portInUse" ||
		outcome === "unavailable" || outcome === "invalidInput" || outcome === "mainWindowRequired");

	onMount(() => {
		live = true;
		const unwatch = controller.status.subscribe((next) => {
			// Channel messages can arrive in one turn before a render runs.
			if (supersedesAction(next)) {
				outcome = null;
				outcomeRevision = null;
			}
		});
		const connection = controller.connect();
		void finish("load", connection.ready);
		return () => {
			live = false;
			if (busy === "connect") controller.cancelConnect();
			clearPassword();
			unwatch();
			connection.disconnect();
		};
	});

	function supersedesAction(next: DiscordStatus | null) {
		if (outcome !== "testSent" && outcome !== "removed") return false;
		return next?.revision !== outcomeRevision ||
			next?.lastResult !== (outcome === "testSent" ? "sent" : "idle");
	}

	$effect(() => {
		const field = passwordInput;
		return () => { if (field) field.value = ""; };
	});

	$effect(() => {
		if (retryAtMs === undefined) return;
		const deadline = retryAtMs;
		const update = () => {
			now = Date.now();
			if (now >= deadline) {
				window.clearInterval(timer);
				if (live) void controller.refresh();
			}
		};
		const timer = window.setInterval(update, 1000);
		update();
		return () => window.clearInterval(timer);
	});

	function clearPassword() {
		if (passwordInput) passwordInput.value = "";
		hasInput = false;
	}

	async function focusTarget(target: "url" | "connect" | "test" | "cancel" | "replace" | "retry") {
		await tick();
		if (!live) return;
		const node = panel?.querySelector<HTMLElement>(`[data-discord-focus="${target}"]`);
		if (node && !node.matches(":disabled")) {
			node.focus();
		} else {
			panel?.focus();
		}
	}

	function openPrompt(next: Mode, event: MouseEvent) {
		if (busy || mode) return;
		trigger = event.currentTarget as HTMLElement;
		outcome = null;
		mode = next;
		if (next !== "disconnect") void focusTarget(next === "replace" ? "connect" : "cancel");
	}

	async function cancelPrompt() {
		// The login answers "cancelled", which gives the form back.
		if (busy === "connect") return controller.cancelConnect();
		if (busy) return;
		clearPassword();
		paste = false;
		outcome = null;
		const source = trigger;
		trigger = null;
		mode = null;
		await tick();
		if (!live) return;
		if (source?.isConnected && !source.matches(":disabled")) source.focus();
		else if (!configured) void focusTarget("connect");
		else panel?.focus();
	}

	function escape(event: KeyboardEvent) {
		if (event.key !== "Escape" || event.defaultPrevented || (busy && busy !== "connect") ||
			(!mode && !paste && busy !== "connect") || !(event.target instanceof Node) ||
			!panel?.contains(event.target)) return;
		event.preventDefault();
		event.stopPropagation();
		void cancelPrompt();
	}

	async function finish(action: Operation, task: Promise<DiscordResult>) {
		busy = action;
		outcome = null;
		outcomeRevision = null;
		const result = await task;
		if (!live) return;
		busy = null;

		if (!result.ok) {
			outcome = result.error;
			if (result.error === "staleRevision") await controller.refresh();
			if (action === "save") void focusTarget("url");
			if (action === "connect") void focusTarget("connect");
			if (action === "test" || action === "remove") {
				mode = null;
				void focusTarget(action === "test" ? "test" : "replace");
			}
			return;
		}

		if (result.status.lastResult === "storageUnavailable") {
			outcome = action === "save" || action === "connect" ? "saveFailed" : action === "remove" ? "removeFailed"
				: action === "choices" ? "choicesFailed" : "storageUnavailable";
			if (action === "remove" || action === "test") mode = null;
			if (action === "save") void focusTarget("url");
			if (action === "connect") void focusTarget("connect");
			if (action === "remove" || action === "choices") void focusTarget("retry");
			return;
		}

		if (action === "choices") retryChoices = null;
		if (action === "save" || action === "connect" || action === "remove" || action === "test") {
			mode = null;
			paste = false;
			trigger = null;
			retryChoices = null;
			if (action === "remove" && !result.status.configured) outcome = "removed";
			if (action === "test" && result.status.lastResult === "sent") outcome = "testSent";
			outcomeRevision = result.status.revision;
			void focusTarget(action === "remove" ? "connect" : cooling || blocked ? "replace" : "test");
		}
	}

	function pasteLink() {
		paste = true;
		outcome = null;
		void focusTarget("url");
	}

	function save(event: SubmitEvent) {
		event.preventDefault();
		if (!paste && !busy && status) {
			void finish("connect", controller.connectWebhook(locale));
			void focusTarget("cancel");
			return;
		}
		if (busy || !status || !passwordInput?.value) return;
		const task = controller.saveWebhook(status.revision, passwordInput.value);
		clearPassword();
		void finish("save", task);
	}

	function choose(key: keyof DiscordChoices, value: boolean) {
		if (controlsLocked || !status) return;
		const next = { ...status.choices, [key]: value };
		if (!next.reminders) next.includeReminderTitles = false;
		retryChoices = next;
		void finish("choices", controller.updateChoices(status.revision, next));
	}

	function confirmTest() {
		if (!status || mode !== "test" || busy || blocked || storageProblem || cooling) return;
		void finish("test", controller.sendTest(status.revision, locale));
	}

	function confirmRemoval() {
		if (!status || mode !== "disconnect" || busy) return;
		void finish("remove", controller.disconnectWebhook(status.revision));
	}

	function retry() {
		if (busy) return;
		if (status && outcome === "removeFailed") {
			void finish("remove", controller.disconnectWebhook(status.revision));
		} else if (status && outcome === "choicesFailed" && retryChoices) {
			void finish("choices", controller.updateChoices(status.revision, retryChoices));
		} else {
			void finish("load", controller.refresh());
		}
	}
</script>

<svelte:window onkeydown={escape} />

{#snippet icon(path: string)}
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
		stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
		<path d={path} />
	</svg>
{/snippet}

<section class="discord-settings" aria-labelledby="{id}-discord-title" aria-busy={busy !== null}
	tabindex="-1" bind:this={panel}>
	<header class="discord-heading">
		<span class="discord-brand">{@render icon(icons.send)}</span>
		<div class="discord-copy">
			<h4 id="{id}-discord-title">{m.discord_notifications_heading()}</h4>
			<p class="text-fs-meta text-muted-foreground">
				{#if configured}
					{m.discord_notifications_saved()} <span aria-hidden="true">· ••••••••••••</span>
				{:else}
					{m.discord_notifications_private()}
				{/if}
			</p>
		</div>
		<span class="discord-indicator" class:enabled={active && !blocked && !storageProblem && !cooling}>
			{indicator}
		</span>
	</header>

	{#if progressText}
		<p class="discord-notice">{progressText}</p>
	{/if}
	<p class:sr-only={!noticeText} class:discord-notice={!!noticeText} class:problem={noticeError}
		role="status" aria-atomic="true">{noticeText}</p>
	{#if cooling && seconds > 0}
		<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_wait({ seconds })}</p>
	{/if}
	{#if storageProblem && outcome === "storageUnavailable"}
		<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_storage_recovery()}</p>
	{/if}

	{#if configured}
		<div class="discord-actions" hidden={mode !== null}>
			<Button size="sm" variant="primary" data-discord-focus="test"
				disabled={controlsLocked || cooling} onclick={(event) => openPrompt("test", event)}>
				{m.discord_notifications_send_test()}
			</Button>
			<Button size="sm" data-discord-focus="replace" disabled={busy !== null || mode !== null}
				onclick={(event) => openPrompt("replace", event)}>{m.discord_notifications_replace()}</Button>
			<Button size="sm" variant="danger" disabled={busy !== null || mode !== null}
				onclick={(event) => openPrompt("disconnect", event)}>{m.discord_notifications_disconnect()}</Button>
		</div>
	{/if}

	{#if (storageProblem || cooling && retryAtMs === undefined || !status && busy !== "load") && !mode}
		<div class="discord-actions">
			<Button size="sm" data-discord-focus="retry" disabled={busy !== null} onclick={retry}>
				{outcome === "removeFailed" ? m.discord_notifications_retry_removal()
					: outcome === "choicesFailed" ? m.discord_notifications_retry()
					: m.discord_notifications_retry_status()}
			</Button>
		</div>
	{/if}

	{#if status && (!configured || mode === "replace")}
		<form class="discord-box" onsubmit={save}>
			<h5>{configured ? m.discord_notifications_replace_confirm() : m.discord_notifications_setup()}</h5>
			<p class="text-fs-meta text-muted-foreground">
				{configured ? m.discord_notifications_replace_help() : m.discord_notifications_setup_help()}
			</p>
			{#if paste}
				<label class="text-fs-body font-medium" for="{id}-webhook">{m.discord_notifications_webhook_url()}</label>
				<input id="{id}-webhook" data-discord-focus="url" type="password" bind:this={passwordInput}
					autocomplete="off" autocapitalize="off" spellcheck={false} maxlength="512"
					aria-invalid={outcome === "invalidWebhook" || outcome === "duplicateWebhook"} placeholder={m.discord_notifications_webhook_placeholder()}
					disabled={busy !== null}
					oninput={(event) => {
						hasInput = event.currentTarget.value.length > 0;
						if (outcome === "invalidWebhook" || outcome === "duplicateWebhook") outcome = null;
					}} />
			{:else}
				<p class="text-fs-meta text-muted-foreground">{m.discord_connect_help()}</p>
			{/if}
			<div class="discord-actions">
				{#if paste}
					<Button type="submit" variant="primary" size="sm" disabled={busy !== null || !hasInput}>
						{configured ? m.discord_notifications_replace_save() : m.discord_notifications_save()}
					</Button>
				{:else}
					<Button type="submit" variant="primary" size="sm" data-discord-focus="connect" disabled={busy !== null}>
						{m.discord_connect_button()}
					</Button>
					<Button type="button" size="sm" disabled={busy !== null} onclick={pasteLink}>{m.discord_connect_paste()}</Button>
				{/if}
				{#if configured || paste || busy === "connect"}
					<Button type="button" size="sm" data-discord-focus="cancel" disabled={busy !== null && busy !== "connect"}
						onclick={cancelPrompt}>{m.discord_notifications_cancel()}</Button>
				{/if}
			</div>
			<p class="discord-storage text-fs-meta text-muted-foreground">
				{@render icon(icons.lock)}
				{m.discord_notifications_storage_help()}
			</p>
		</form>
	{:else if mode === "test"}
		<div class="discord-box" role="group" aria-labelledby="{id}-test-title">
			<h5 id="{id}-test-title">{m.discord_notifications_test_confirm()}</h5>
			<p class="discord-example">{m.discord_notifications_test_preview({}, { locale })}</p>
			<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_test_help()}</p>
			<div class="discord-actions">
				<Button size="sm" variant="primary" disabled={busy !== null || cooling || blocked || storageProblem}
					onclick={confirmTest}>{m.discord_notifications_send_test()}</Button>
				<Button size="sm" data-discord-focus="cancel" disabled={busy !== null}
					onclick={cancelPrompt}>{m.discord_notifications_cancel()}</Button>
			</div>
		</div>
	{:else if mode === "disconnect"}
		{#if busy === null}
			<ConfirmPanel message={m.discord_notifications_disconnect_confirm() + "\n" + m.discord_notifications_disconnect_help()}
				confirmLabel={m.discord_notifications_disconnect()} cancelLabel={m.discord_notifications_cancel()}
				onConfirm={confirmRemoval} onCancel={cancelPrompt} />
		{/if}
	{:else if configured && !active && !noticeText && !busy}
		<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_test_before()}</p>
	{/if}

	{#if configured && choices}
		<fieldset disabled={controlsLocked} class="discord-choices">
			{#snippet row(key: keyof DiscordChoices, label: string, example: string)}
				<div class="discord-row">
					{@render icon(icons[key])}
					<div class="discord-copy">
						<p class="text-fs-body font-medium">{label}</p>
						<p class="text-fs-meta text-muted-foreground">{example}</p>
					</div>
					<ToggleSwitch title={label} checked={choices?.[key] ?? false}
						onchange={(value) => choose(key, value)} />
				</div>
			{/snippet}
			{@render row("bossWarnings", m.discord_notifications_boss(), m.discord_notifications_boss_example({ minutes: bossLeadMinutes }))}
			{@render row("reminders", m.discord_notifications_reminders(), choices.includeReminderTitles
				? m.discord_notifications_titled_example() : m.discord_notifications_reminder_example())}
			{#if choices.reminders}
				<div class="discord-nested">
					{@render row("includeReminderTitles", m.discord_notifications_titles(), m.discord_notifications_titles_help())}
					<p class="text-fs-meta text-muted-foreground">{m.discord_notifications_batch_example()}</p>
				</div>
			{/if}
			{@render row("timerExpiry", m.discord_notifications_timer(), m.discord_notifications_timer_example())}
		</fieldset>
	{/if}
</section>

<style>
	.discord-settings {
		display: grid;
		gap: 0.6rem;
		min-width: 0;
		padding: 0.7rem;
		border: 1px solid var(--card-border);
		border-radius: 0.75rem;
		background: var(--card-bg);
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.discord-heading, .discord-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.65rem;
	}
	.discord-heading { flex-wrap: wrap; }
	.discord-copy { flex: 1; min-width: 0; }
	.discord-heading .discord-copy { flex-basis: 9rem; }
	svg { flex: none; width: 1rem; height: 1rem; color: var(--teal-tint-ink); }
	.discord-brand {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 0.6rem;
		background: var(--teal-tint);
	}
	.discord-brand svg { width: 1.2rem; height: 1.2rem; }
	.discord-storage { display: flex; gap: 0.4rem; align-items: flex-start; }
	h4 { font-size: var(--fs-title); font-weight: var(--fw-title); }
	h5 { font-size: var(--fs-body); font-weight: var(--fw-strong); }
	.discord-indicator {
		padding: 0.15rem 0.5rem;
		border: 1px solid var(--card-border);
		border-radius: 1rem;
		font-size: var(--fs-meta);
		color: var(--ink-mid);
	}
	.discord-indicator.enabled { border-color: var(--teal); }
	.discord-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; }
	.discord-actions[hidden] { display: none; }
	.discord-actions :global(button) { max-width: 100%; white-space: normal; }
	.discord-box, .discord-notice, .discord-example {
		border: 1px solid var(--card-border);
		border-radius: 0.65rem;
		padding: 0.55rem 0.65rem;
	}
	.discord-box { display: grid; gap: 0.5rem; min-width: 0; }
	.discord-notice, .discord-example { font-size: var(--fs-body); background: var(--chip); }
	.discord-notice.problem { border-color: var(--danger-border); }
	input {
		width: 100%;
		min-width: 0;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 0.6rem;
		color: var(--ink);
		font-size: var(--fs-body);
		padding: 0.45rem 0.6rem;
	}
	input[aria-invalid="true"] { border-color: var(--rust); }
	.discord-choices { display: grid; min-width: 0; }
	.discord-row { padding: 0.45rem 0; border-top: 1px solid var(--card-border); }
	.discord-nested { padding-left: 0.65rem; margin-bottom: 0.45rem; border-left: 2px solid var(--card-border); }
</style>
