<!--
	Loot OCR — host component.

	Top-level pane under the Grinding → OCR sub-tab. Renders:
	  - First-run disclaimer gate (until acknowledged, nothing else is shown).
	  - Foreground-paused banner (only when a session exists and the game is not focused).
	  - Three-tab nav: SETUP / TRACK / LOGS.
	  - The selected sub-view.
	  - Global panic-stop hotkey hint footer.

	The shared pane, eyebrow, controls and the whole ledger live in `<style>`
	here as `:global(...)` so the three sub-tab components consume one
	definition. Component-specific styles stay scoped inside each sub-tab.

	Values come from `docs/mockups/design_handoff_bdo_life_companion/
	LOOT_OCR_SPEC.css`; structure from `LOOT_OCR_MARKUP.md`.
-->
<script lang="ts">
	import {
		lootSettingsStore,
		acknowledgeLootDisclaimer,
		lootFocusInGameStore,
		captureSessionStore,
		lootSubTabStore,
		type LootSubTab,
	} from "$lib/stores";
	import { m } from "$lib/paraglide/messages";
	import { Button } from "$lib/components/ui";
	import SubTabs from "$lib/components/ui/SubTabs.svelte";
	import LootSetup from "./loot/LootSetup.svelte";
	import LootTrack from "./loot/LootTrack.svelte";
	import LootLogs from "./loot/LootLogs.svelte";

	const settings = $derived($lootSettingsStore);
	const disclaimerOk = $derived(settings.disclaimerAcknowledged === true);
	const focusInGame = $derived($lootFocusInGameStore);
	const session = $derived($captureSessionStore);
	const hasSession = $derived(session !== null);
	const tab = $derived($lootSubTabStore);

	const TABS: { id: LootSubTab; label: () => string }[] = [
		{ id: "setup", label: () => m.loot_tab_setup() },
		{ id: "track", label: () => m.loot_tab_track() },
		{ id: "logs",  label: () => m.loot_tab_logs() },
	];
</script>

<div class="flex flex-col gap-2 min-h-0 flex-1 text-on-surface loot-host">
	{#if !disclaimerOk}
		<!-- ========== FIRST-RUN DISCLAIMER ========== -->
		<div class="loot-disclaimer">
			<div class="loot-disclaimer-title">{m.loot_disclaimer_title()}</div>
			<div class="loot-disclaimer-body">
				<p>{m.loot_disclaimer_body_1()}</p>
				<p>{m.loot_disclaimer_body_2()}</p>
				<p class="loot-disclaimer-warn">{m.loot_disclaimer_body_3()}</p>
			</div>
			<Button variant="primary" size="sm" onclick={() => acknowledgeLootDisclaimer()}>
				{m.loot_disclaimer_accept()}
			</Button>
		</div>
	{:else}
		<!-- ========== SUB-TAB NAV ========== -->
		<SubTabs
			tabs={TABS.map((t) => ({ id: t.id, label: t.label() }))}
			active={tab}
			onSelect={(id) => lootSubTabStore.set(id as LootSubTab)}
		/>

		{#if hasSession && !focusInGame}
			<!-- Foreground-paused banner — shown on every sub-tab so the user
			     is never confused about why scanning stopped. -->
			<div class="loot-focus-warn">
				<span class="loot-focus-warn-icon">⏸</span>
				<div class="loot-focus-warn-text">
					<div class="loot-focus-warn-title">{m.loot_focus_warn_title()}</div>
					<div class="loot-focus-warn-sub">{m.loot_focus_warn_sub()}</div>
				</div>
			</div>
		{/if}

		<!-- ========== ACTIVE SUB-VIEW ========== -->
		{#if tab === "setup"}
			<LootSetup />
		{:else if tab === "track"}
			<LootTrack />
		{:else}
			<LootLogs />
		{/if}

		<!-- ========== HOTKEY HINT ========== -->
		<div class="loot-panic-hint">{m.loot_hotkey_hint()}</div>
	{/if}
</div>

<style>
	/* Shared chrome for the three OCR sub-tabs.
	   Values: docs/mockups/design_handoff_bdo_life_companion/LOOT_OCR_SPEC.css
	   §2 (shared) and §3 (the ledger). Structure: LOOT_OCR_MARKUP.md §1.

	   :global so LootSetup / LootTrack / LootLogs / LootLedgerRow consume one
	   definition. The ledger in particular used to exist twice by copy-paste,
	   and the two copies had already drifted to six columns against seven. */

	/* Every sub-tab root is this card. */
	:global(.loot-pane) {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px;
		background: var(--surface-low);
		border: 1px solid var(--gold-line);
		border-radius: 10px;
		font-family: 'IBM Plex Sans', sans-serif;
		color: var(--on-surface);
		/* Fills the host's remaining height so the ledger can scroll inside it. */
		flex: 1;
		min-height: min-content;
	}

	/* One eyebrow spec for all three sub-tabs, replacing four different
	   uppercase treatments (.10em / .18em / .22em / none). */
	:global(.loot-eyebrow) {
		font: var(--fw-strong) var(--fs-eyebrow)/var(--lh-eyebrow) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		text-transform: uppercase;
		color: var(--gold-ink);
	}

	:global(.loot-btn-primary) {
		padding: 8px 13px;
		font: var(--fw-strong) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--gold-action-ink);
		background: var(--gold-action);
		border: none;
		border-radius: 9px;
		cursor: pointer;
	}
	:global(.loot-btn-primary:hover:not(:disabled)) { filter: brightness(1.08); }

	:global(.loot-btn-ghost) {
		padding: 8px 13px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface);
		background: var(--surface-low);
		border: 1px solid var(--card-border);
		border-radius: 9px;
		cursor: pointer;
	}
	:global(.loot-btn-ghost:hover) { background: var(--chip); border-color: var(--input-border); }

	/* Slider. The spec draws track / fill / thumb as three divs; the app needs
	   a real control, so the native range input is styled to the same measures
	   — 4px track on #efece5, teal fill, 14px thumb ringed teal on white. Each
	   input sets `--fill` inline from its own value. */
	:global(.loot-slider) {
		appearance: none;
		-webkit-appearance: none;
		flex: 1;
		min-width: 0;
		height: 14px;
		background: transparent;
		cursor: pointer;
	}
	:global(.loot-slider::-webkit-slider-runnable-track) {
		height: 4px;
		border-radius: 3px;
		background: linear-gradient(
			to right,
			var(--teal) 0 var(--fill, 0%),
			var(--track) var(--fill, 0%) 100%
		);
	}
	:global(.loot-slider::-webkit-slider-thumb) {
		appearance: none;
		-webkit-appearance: none;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		background: var(--card-bg);
		border: 2px solid var(--teal);
		margin-top: -5px;
	}
	/* Fixed-width value column so the numbers form a comparable column. */
	:global(.loot-slider-value) {
		min-width: 52px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--on-surface);
		text-align: right;
	}

	/* Toggle "On" state — teal text on tint, no border. */
	:global(.loot-toggle-state-on) {
		padding: 1px 7px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--teal);
		background: var(--teal-tint);
		border: none;
		border-radius: 999px;
	}

	:global(.loot-input) {
		background: var(--surface-lowest);
		color: var(--on-surface);
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		padding: 5px 8px;
		border: 1px solid var(--card-border);
		border-radius: 7px;
		outline: none;
	}
	:global(.loot-input:focus) { border-color: var(--gold-ink); }
	/* Typed text reads one step heavier under Bold (meta 500 looks regular on a field), as in the note editor.
	   Bold off keeps --fw-meta, so nothing changes there. */
	:global(body.app-bold .loot-input) { font-weight: var(--fw-body); }

	/* ========== The ledger — shared by TRACK and the LOGS detail view ========== */

	:global(.loot-ledger) {
		border-radius: 8px;
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 150px;
		overflow: hidden;
		background: var(--surface-low);
		box-shadow: inset 0 0 0 1px var(--card-border);
	}

	/* THE COLUMN CONTRACT — header, every row and the footer share it exactly.
	   ind 24 | icon 26 | name 1fr | count 78 | actions 76 */
	:global(.loot-ledger-header),
	:global(.loot-ledger-row),
	:global(.loot-ledger-footer) {
		display: grid;
		grid-template-columns: 24px 26px 1fr 78px 76px;
		gap: 10px;
		align-items: center;
	}
	/* LOGS: the same grid minus the actions column. One modifier, not a second
	   grid definition. */
	:global(.loot-ledger-readonly .loot-ledger-header),
	:global(.loot-ledger-readonly .loot-ledger-row),
	:global(.loot-ledger-readonly .loot-ledger-footer) {
		grid-template-columns: 24px 26px 1fr 78px;
	}
	:global(.loot-ledger-readonly .loot-row-actions) { display: none; }

	:global(.loot-ledger-header) {
		background: var(--gold-wash);
		padding: 7px 10px;
		border-bottom: 1px solid var(--card-border);
		font: var(--fw-strong) var(--fs-eyebrow)/var(--lh-eyebrow) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		text-transform: uppercase;
		color: var(--outline-hud);
	}
	:global(.loot-ledger-header-count) { text-align: right; }
	/* "Hide raw" is a control living in the header row, not a label. */
	:global(.loot-ledger-header-toggle) {
		padding: 3px 7px;
		text-align: right;
		font: inherit;
		color: var(--on-surface-variant);
		background: transparent;
		border: none;
		box-shadow: inset 0 0 0 1px var(--card-border);
		cursor: pointer;
	}
	:global(.loot-ledger-header-toggle:hover) {
		color: var(--on-surface);
		background: var(--chip);
	}
	:global(.loot-ledger-header-toggle-active) {
		color: var(--teal);
		background: var(--teal-tint);
		box-shadow: inset 0 0 0 1px var(--teal);
	}

	:global(.loot-ledger-body) {
		flex: 1;
		overflow: auto;
		min-height: 0;
		scrollbar-width: none;
	}
	:global(.loot-ledger-body::-webkit-scrollbar) { display: none; }

	/* The rail is a 3px inset box-shadow, so it costs no layout width. */
	:global(.loot-ledger-row) {
		padding: 7px 10px;
		background: var(--surface-low);
		box-shadow: inset 3px 0 0 var(--rail, var(--divider-strong));
	}
	:global(.loot-ledger-row-alt) { background: var(--row-alt); }
	:global(.loot-ledger-row:hover),
	:global(.loot-ledger-row-alt:hover),
	:global(.loot-ledger-row:focus-within) { background: var(--gold-wash); }

	/* Match indicator. ✓ teal, ✎ amber (edited), ? quiet (unmatched). */
	:global(.loot-row-ind) {
		text-align: center;
		font: var(--fw-strong) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
	}
	:global(.loot-row-ind-matched)   { color: var(--teal); }
	:global(.loot-row-ind-edited)    { color: var(--amber-ink); }
	:global(.loot-row-ind-unmatched) { color: var(--outline-hud); }

	:global(.loot-row-icon) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		background: var(--gold-well);
		border-radius: 4px;
		box-shadow: 0 0 0 1px var(--gold-trim);
	}
	/* An unmatched row has no art, so the cell is an empty dashed box rather
	   than a coloured swatch standing in for one. */
	:global(.loot-row-icon-empty) {
		box-shadow: none;
		box-sizing: border-box;
		background: transparent;
		border: 1px dashed var(--card-border);
	}
	:global(.loot-row-icon img) {
		max-width: 24px;
		max-height: 24px;
		image-rendering: pixelated;
		filter: none;
	}

	/* Name cell. Two lines: the catalog name, then the evidence. min-width:0 is
	   load-bearing — without it the 1fr column cannot shrink and the ellipsis
	   never fires. */
	:global(.loot-row-name) { min-width: 0; }
	:global(.loot-row-name-primary) {
		display: block;
		/* Load-bearing inside .loot-row-name-line: a flex item defaults to
		   min-width:auto, which stops the ellipsis firing. */
		min-width: 0;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* An unmatched row has no catalog name, so the OCR string is promoted into
	   the primary slot — mono, 400, body ink, so it still reads as a raw string
	   and not as a name. */
	:global(.loot-row-name-primary-raw) {
		font: var(--fw-meta) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		color: var(--ink-mid);
	}
	/* The primary line becomes a flex row when a badge sits beside the name. */
	:global(.loot-row-name-line) {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	:global(.loot-row-name-secondary) {
		display: block;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface-variant);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	:global(.loot-row-name-connector) { color: var(--ink-muted); }

	/* Wide: transparent, so the count and the actions are grid cells of the row. */
	:global(.loot-row-foot) { display: contents; }

	/* The count is the datum. Largest thing in the row. No × prefix. */
	:global(.loot-row-count) {
		overflow-wrap: anywhere;
		font: var(--fw-title) var(--fs-figure)/var(--lh-figure) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--on-surface);
		text-align: right;
	}

	:global(.loot-row-actions) {
		display: flex;
		justify-content: flex-end;
		gap: 4px;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface-variant);
	}
	:global(.loot-row-btn) {
		font: inherit;
		line-height: 1;
		padding: 2px 3px;
		background: transparent;
		border: none;
		color: var(--on-surface-variant);
		cursor: pointer;
	}
	:global(.loot-row-btn:hover) { color: var(--on-surface); }
	:global(.loot-row-danger:hover) { color: var(--rust-ink); }

	/* EDITED badge, inline after the name. Replaces the 7px .loot-edit-chip. */
	:global(.loot-row-badge) {
		flex: none;
		padding: 1px 5px;
		font: var(--fw-strong) var(--fs-eyebrow)/var(--lh-eyebrow) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		color: var(--warning-ink);
		background: var(--warning-bg);
		border-radius: 3px;
	}

	:global(.loot-row-note) {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface-variant);
	}

	/* Footer. Same grid; the label sits in the name column and the total in the
	   count column, so the total aligns under the numbers above it. */
	:global(.loot-ledger-footer) {
		padding: 9px 10px;
		background: var(--gold-wash);
		border-top: 1px solid var(--gold-line);
	}
	:global(.loot-ledger-footer-label) {
		font: var(--fw-strong) var(--fs-eyebrow)/var(--lh-eyebrow) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		text-transform: uppercase;
		color: var(--on-surface);
	}
	:global(.loot-ledger-footer-total) {
		font: var(--fw-title) var(--fs-figure)/var(--lh-figure) 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
		color: var(--gold-ink);
		overflow-wrap: anywhere;
		text-align: right;
	}

	/* Empty state — no opacity, no italic. */
	:global(.loot-ledger-empty),
	:global(.loot-logs-empty) {
		padding: 18px 10px;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		font-style: normal;
		color: var(--on-surface-variant);
		text-align: center;
	}

	/* Inline row editor. Was rgba(32,31,31,.3) — a 30% black scrim on paper. */
	:global(.loot-row-edit-pane) {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 10px;
		background: var(--row-alt);
		border-bottom: 1px solid var(--hairline);
	}

	/* Source rail — the ONE place the palette lives. Each row/dot/log row takes
	   a rail class; the rules above read --rail from it. Unmatched is the
	   var() fallback. barter and treasure come from the brief's Part 8 table;
	   the spec stylesheet lists only five of the seven. */
	:global(.loot-rail-grinding)  { --rail: #7a5bb5; }
	:global(.loot-rail-recipe)    { --rail: #a2731a; }
	:global(.loot-rail-gathering) { --rail: #6b8f2e; }
	:global(.loot-rail-hunting)   { --rail: #2f7d63; }
	:global(.loot-rail-barter)    { --rail: #2a6fa8; }
	:global(.loot-rail-treasure)  { --rail: #8a5a2b; }
	:global(.loot-rail-unmatched) { --rail: var(--divider-strong); }

	/* Source dot. The unmatched dot is HOLLOW, not a grey fill — that is what
	   carries the matched/unmatched distinction now. */
	:global(.loot-source-dot) {
		display: inline-block;
		width: 7px;
		height: 7px;
		margin-right: 6px;
		border-radius: 50%;
		background: var(--rail, var(--divider-strong));
		flex: none;
	}
	:global(.loot-source-dot-hollow) {
		box-sizing: border-box;
		background: transparent;
		border: 1px solid var(--input-border);
	}

	:global(.font-mono) {
		font-family: 'IBM Plex Mono', monospace;
		font-variant-numeric: tabular-nums;
	}

	/* Local — host-only styles. */

	.loot-host {
		font-family: 'IBM Plex Sans', sans-serif;
		container-type: inline-size;
		/* When the window is short, grow past it and let the page's own scroll
		   take over, instead of letting the panes overprint the hint below. */
		min-height: min-content;
	}

	.loot-disclaimer {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px 16px;
		background: var(--surface-low);
		border: 1px solid var(--card-border);
		border-radius: 12px;
	}
	.loot-disclaimer-title {
		font: var(--fw-strong) var(--fs-title)/var(--lh-title) 'IBM Plex Sans', sans-serif;
		color: var(--gold-ink);
	}
	.loot-disclaimer-body {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font: var(--fw-meta) var(--fs-meta)/1.5 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
	}
	.loot-disclaimer-body p { margin: 0; }
	/* A legal notice was the least readable text in the pane at #ffb4ab
	   (~1.8:1 on white). Rust is the alert colour in Parchment. */
	.loot-disclaimer-warn { color: var(--rust-deep); }

	.loot-focus-warn {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
		background: var(--surface);
		border: 1px solid var(--card-border);
		border-left: 3px solid var(--tertiary);
		border-radius: 8px;
		flex-shrink: 0;
	}
	.loot-focus-warn-icon {
		font-size: var(--fs-title); line-height: var(--lh-title);
		color: var(--tertiary);
	}
	.loot-focus-warn-text {
		display: flex;
		flex-direction: column;
	}
	.loot-focus-warn-title {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface);
	}
	.loot-focus-warn-sub {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface-variant);
	}

	/* The pane-level panic-stop line. Distinct from SETUP's CTA key badge,
	   which the spec also calls .loot-hotkey-hint — that one is scoped to
	   LootSetup.svelte. */
	.loot-panic-hint {
		text-align: center;
		padding: 4px 10px;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--on-surface-variant);
		flex-shrink: 0;
	}

	/* Narrow pane. The fixed cells left the name 0 px at the minimum window, so
	   the name gets the line beside the icon and wraps; the match mark sits under
	   the icon, and a second line holds the actions on the left and the count on
	   the right, under the header's Count and above the footer's total.
	   Last in the block: a same-specificity base rule after it would win. */
	@container (max-width: 460px) {
		:global(.loot-ledger .loot-ledger-row) {
			grid-template-columns: 24px minmax(0, 1fr);
			grid-template-rows: auto 1fr auto;
			grid-template-areas:
				"icon name"
				"ind name"
				"foot foot";
			gap: 0 8px;
			align-items: start;
		}
		:global(.loot-ledger-row .loot-row-icon) { grid-area: icon; }
		:global(.loot-ledger-row .loot-row-ind) { grid-area: ind; }
		:global(.loot-ledger-row .loot-row-name) { grid-area: name; }
		/* The badge follows the last word instead of taking width from the name. */
		:global(.loot-ledger-row .loot-row-name-line) { display: block; }
		:global(.loot-ledger-row .loot-row-name-primary) {
			display: inline;
			white-space: normal;
			overflow-wrap: anywhere;
		}
		:global(.loot-ledger-row .loot-row-badge) {
			display: inline-block;
			margin-left: 4px;
		}
		/* The count wraps under the actions only when both do not fit. */
		:global(.loot-ledger-row .loot-row-foot) {
			grid-area: foot;
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 0 8px;
		}
		:global(.loot-ledger-row .loot-row-count) {
			order: 1;
			margin-left: auto;
		}

		:global(.loot-ledger .loot-ledger-header),
		:global(.loot-ledger .loot-ledger-footer) {
			grid-template-columns: minmax(0, 1fr) auto;
		}
		/* The spacers of the columns that are gone. */
		:global(.loot-ledger-header > span:empty),
		:global(.loot-ledger-footer > span:empty) { display: none; }
	}
</style>
