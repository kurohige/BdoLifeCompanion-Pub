<script lang="ts">
	import type { Snippet } from "svelte";
	import type { HTMLButtonAttributes } from "svelte/elements";

	let {
		children,
		variant = "secondary",
		size = "md",
		class: klass = "",
		...rest
	}: {
		children: Snippet;
		variant?: "primary" | "secondary" | "ghost" | "danger";
		size?: "sm" | "md";
		class?: string;
	} & HTMLButtonAttributes = $props();
</script>

<button class="btn btn-{variant} size-{size} {klass}" {...rest}>
	{@render children()}
</button>

<style>
	/* Action pill — 8px 11-13px / 10.5-12px 600-700, radius 9-10 (pill scale). */
	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		font-family: "IBM Plex Sans", sans-serif;
		font-weight: var(--fw-title);
		border: 1px solid transparent;
		border-radius: 10px;
		cursor: pointer;
		transition: background 0.15s, border-color 0.15s, filter 0.15s;
		white-space: nowrap;
	}
	.size-md { font-size: var(--fs-body); line-height: var(--lh-body); padding: 8px 13px; }
	.size-sm { font-size: var(--fs-meta); line-height: var(--lh-meta); padding: 7px 12px; border-radius: 9px; }

	.btn-primary {
		background: var(--teal);
		color: hsl(var(--primary-foreground));
		font-weight: var(--fw-strong);
	}
	.btn-primary:hover { filter: brightness(1.08); }

	.btn-secondary {
		background: var(--chip);
		color: var(--ink-mid);
	}
	.btn-secondary:hover {
		background: var(--track);
	}

	.btn-ghost {
		background: transparent;
		color: var(--ink-muted);
	}
	.btn-ghost:hover {
		background: var(--chip);
		color: var(--ink);
	}

	.btn-danger {
		background: transparent;
		color: var(--rust);
		border-color: var(--danger-border, #eccfc8);
	}
	.btn-danger:hover { background: var(--rust-tint); }

	.btn:disabled {
		background: transparent;
		color: var(--ink-faint);
		border-style: dashed;
		border-color: var(--input-border);
		opacity: 1;
		cursor: not-allowed;
		filter: none;
	}
</style>
