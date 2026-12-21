<script lang="ts">
	// One block of the Dashboard: a bordered card with its title and, on the right, a label or a control.
	import type { Snippet } from "svelte";

	let { title, id, aside, children }: { title: string; id?: string; aside?: Snippet; children: Snippet } = $props();
</script>

<section class="dash-card" aria-label={title}>
	<div class="head">
		<!-- Takes the focus when the row that was clicked goes away (EarningsTable). -->
		<h3 {id} tabindex="-1">{title}</h3>
		{@render aside?.()}
	</div>
	{@render children()}
</section>

<style>
	.dash-card {
		min-width: 0;
		padding: 10px;
		border: 1px solid var(--card-border);
		border-radius: 10px;
		background: var(--card-bg);
		font-variant-numeric: tabular-nums;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 8px;
		margin-bottom: 6px;
	}
	h3 {
		font-size: var(--fs-title);
		line-height: var(--lh-title);
		font-weight: var(--fw-title);
		color: var(--gold-ink);
		overflow-wrap: anywhere;
	}
</style>
