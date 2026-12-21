<!--
	The one toggle switch: every on/off setting uses it (Settings, Notifications,
	Boss settings). No inline look-alikes.
-->
<script lang="ts">
	interface Props {
		checked: boolean;
		onchange: (value: boolean) => void;
		title?: string;
	}

	let { checked, onchange, title }: Props = $props();
</script>

<button
	onclick={() => onchange(!checked)}
	{title}
	type="button"
	role="switch"
	aria-checked={checked}
	class="relative w-9 h-5 rounded-full transition-colors shrink-0 {checked ? 'bg-[var(--teal)]' : 'bg-[var(--switch-off)]'}"
>
	<div class="absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full bg-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform {checked ? 'translate-x-[18px]' : ''}"></div>
</button>
