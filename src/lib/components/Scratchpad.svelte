<!--
	Notes list window (spec 15a/15b) — the free-floating notes/tasks/reminders
	panel. Runs in two modes: `detached` IS the standalone window, otherwise it
	is a panel inside the main window.

	Schema v2: a note may carry prose AND a checklist AND a time at once, so
	rendering branches on the FIELDS, not on `type`. `type` survives only as
	what quick capture writes.

	The editor is a second OS window over the same store (services/note-window).
	Every rule here assumes it may be open, closed, or focused.

	Restyle (2026-12-13, seven-step pass):
	- The composer grows with its text up to six lines, then scrolls, and takes
	  the cursor whenever the pad opens.
	- A note is flat at rest; its tile is the hover / keyboard-focus state, and
	  the row actions share one fixed slot with the age stamp, so they never
	  move while the pointer travels to them.
	- Three type rules (see the style block): note text, meta, eyebrow.
	- PINNED / TODAY / EARLIER sections (notes design doc, "Section grouping").
	- Detached only: a translucent ground over the game, and an idle fade.
-->
<script lang="ts">
	import { tick, onMount, onDestroy, untrack } from "svelte";
	import type { UnlistenFn } from "@tauri-apps/api/event";
	import {
		notesStore,
		noteCategoriesStore,
		notesCaptureCategoryStore,
		notesLastSavedStore,
		notesDraftStore,
		setNotesDraft,
		addNote,
		deleteNote,
		togglePinNote,
		toggleTodoItem,
	} from "$lib/stores/notes";
	import { settingsStore, setScratchpadOpen, setScratchpadPos } from "$lib/stores/settings";
	import { openScratchpadWindow, focusScratchpadWindow } from "$lib/services/scratchpad-window";
	import { openNoteEditor } from "$lib/services/note-window";
	import { onPadSummon } from "$lib/services/pad-summon";
	import { clampRectToArea } from "$lib/services/window-bounds";
	import { newNoteHotkeyStore } from "$lib/services/hotkey-status";
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { closeBlockStore } from "$lib/services/window-close";
	import NotesUnsavedBar from "./NotesUnsavedBar.svelte";
	import { doneMatchesText, notesText, showDoneText } from "./note-labels";
	import { tickStore } from "$lib/stores/boss-timer";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { parseCapture, newId } from "$lib/utils/note-parser";
	import { scratchpadKey } from "$lib/utils/scratchpad-keys";
	import {
		countScratchpadCategories,
		firstScratchpadResult,
		matchesScratchpadNote,
		matchesScratchpadText,
		scratchpadSegments,
		visibleScratchpadCategory,
	} from "$lib/utils/scratchpad-search";
	import {
		dueChip,
		ageOf,
		isDone,
		isOverdue,
		sectionOf,
		startOfLocalDay,
		type NoteSection,
	} from "$lib/utils/note-format";
	import { repeatOf } from "$lib/utils/note-repeat";
	import type { Note } from "$lib/models/notes";
	import { m } from "$lib/paraglide/messages";

	// detached = this instance IS the standalone notes window (/scratchpad route)
	let { detached = false }: { detached?: boolean } = $props();

	const open = $derived($settingsStore.scratchpad_open);
	const pos = $derived($settingsStore.scratchpad_pos);
	// In the main window the panel yields while a detached window exists.
	const visible = $derived(detached ? true : open && !$settingsStore.scratchpad_detached);

	/** Which note the editor window holds (null = editor closed). */
	const editingId = $derived($settingsStore.note_editing_id);

	const categoryNames = $derived(new Map($noteCategoriesStore.map(({ key, name }) => [key, name])));

	let showDone = $state(false);

	// ── Search (Part 5) ──
	// The query is deliberately component state, never persisted: a pad
	// reopened tomorrow showing yesterday's filtered three notes reads as
	// data loss (5.12).
	let searching = $state(false);
	let query = $state("");
	let catFilter = $state<string | null>(null);
	let searchEl: HTMLInputElement | null = $state(null);

	const q = $derived(searching ? query.trim().toLowerCase() : "");
	const hasQuery = $derived(q.length > 0);

	// Match category labels once per query. Category keys and reminder times
	// are excluded from text search (5.5).
	const matchingCategories = $derived.by(() => {
		const keys = new Set<string>();
		if (!hasQuery) return keys;
		for (const [key, name] of categoryNames) {
			if (matchesScratchpadText(name, q)) keys.add(key);
		}
		return keys;
	});

	function matches(note: Note): boolean {
		return matchesScratchpadNote(note, q, matchingCategories);
	}

	// ── What a row shows ──
	// Quick capture writes the first 80 characters as the title AND the whole
	// text as the body, so showing both repeated every captured note. When the
	// body only continues the title, the body is the one line; a body that says
	// something else stays as the sub-line under its title.
	function primaryText(n: Note): string {
		const t = n.title ?? "";
		const b = n.body ?? "";
		if (t && b && b.startsWith(t)) return b;
		return t || b;
	}
	function subText(n: Note): string | null {
		const t = n.title ?? "";
		const b = n.body ?? "";
		return t && b && !b.startsWith(t) ? b : null;
	}

	// ── Ordering ──
	const byUpdated = (a: Note, b: Note) => b.updated - a.updated;
	function pinnedFirst(list: Note[]): Note[] {
		return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || byUpdated(a, b));
	}

	/** Live sort — pinned first, then updated descending. */
	const activeNotes = $derived($notesStore.filter((n) => !isDone(n)));
	const liveSorted = $derived(pinnedFirst(activeNotes));
	const doneNotes = $derived($notesStore.filter(isDone).sort(byUpdated));

	// ── Frozen sort while the editor holds a note (3.7) ──
	// Every patch bumps `updated` and the list sorts on it, so without this the
	// note being edited jumps to the top on the first keystroke and the list
	// resorts under the user's cursor while they type. Freeze the ID ORDER at
	// the moment the editor opens; updates still apply in place, and pins,
	// deletes and additions still take effect — they just don't resort.
	// The sections freeze with it: an EARLIER note being edited would
	// otherwise jump to TODAY on its first keystroke.
	let frozenOrder = $state<string[] | null>(null);
	let frozenStamps = $state<Map<string, number> | null>(null);
	let frozenFor = $state<string | null>(null);

	$effect(() => {
		const id = editingId;
		if (!id) {
			// Editor closed — release and resort.
			frozenOrder = null;
			frozenStamps = null;
			frozenFor = null;
			return;
		}
		if (untrack(() => frozenFor) === id) return;
		// Open or swap: take one snapshot of the live order, and ignore note
		// edits until the editor changes which note it holds again.
		const snapshot = untrack(() => liveSorted);
		frozenFor = id;
		frozenOrder = snapshot.map((n) => n.id);
		frozenStamps = new Map(snapshot.map((n) => [n.id, n.updated]));
	});

	const sorted = $derived.by(() => {
		const order = frozenOrder;
		if (!order) return liveSorted;
		const byId = new Map(activeNotes.map((n) => [n.id, n]));
		// Frozen ids first, in their frozen order, skipping any since deleted
		// or completed; then anything new, at the front where it was added.
		const kept: Note[] = [];
		for (const id of order) {
			const n = byId.get(id);
			if (n) {
				kept.push(n);
				byId.delete(id);
			}
		}
		return [...pinnedFirst([...byId.values()]), ...kept];
	});

	// ── Result sets while searching ──
	const activeMatches = $derived(hasQuery ? sorted.filter(matches) : sorted);
	// 5.6 — done notes join the results regardless of the Show-done toggle. A
	// search that respected that filter would lie about what is in the library.
	const doneMatches = $derived(hasQuery ? doneNotes.filter(matches) : []);

	/** Category chips count the RESULT SET, not the library (5.8). */
	const catCounts = $derived(hasQuery ? countScratchpadCategories(activeMatches, doneMatches) : new Map<string, number>());
	const matchingChips = $derived($noteCategoriesStore.filter((category) => catCounts.has(category.key)));
	const selectedCategory = $derived(visibleScratchpadCategory(catFilter, matchingChips));
	const totalMatches = $derived(activeMatches.length + doneMatches.length);

	$effect(() => {
		// A query edit or note update can remove the selected chip. Return to
		// All even if that chip becomes available again on a later update.
		if (catFilter !== selectedCategory) catFilter = selectedCategory;
	});

	function inCatFilter(n: Note): boolean {
		return n.category_key === selectedCategory;
	}
	const shownActive = $derived(selectedCategory === null ? activeMatches : activeMatches.filter(inCatFilter));
	const shownDone = $derived(selectedCategory === null ? doneMatches : doneMatches.filter(inCatFilter));
	const noMatches = $derived(hasQuery && shownActive.length === 0 && shownDone.length === 0);

	// ── Sections: PINNED / TODAY / EARLIER ──
	// dayStart only changes at local midnight, so the buckets are not rebuilt
	// on every second of the tick.
	const dayStart = $derived(startOfLocalDay($tickStore));
	interface Section {
		key: NoteSection;
		label: string;
		notes: Note[];
	}
	const sections = $derived.by((): Section[] => {
		const buckets: Record<NoteSection, Note[]> = { pinned: [], today: [], earlier: [] };
		for (const n of shownActive) {
			buckets[sectionOf(n.pinned, frozenStamps?.get(n.id) ?? n.updated, dayStart)].push(n);
		}
		const all: Section[] = [
			{ key: "pinned", label: m.notes_section_pinned(), notes: buckets.pinned },
			{ key: "today", label: m.notes_section_today(), notes: buckets.today },
			{ key: "earlier", label: m.notes_section_earlier(), notes: buckets.earlier },
		];
		return all.filter((s) => s.notes.length > 0);
	});

	// ── Saved-ago footer ──
	const savedAgo = $derived.by(() => {
		const at = $notesLastSavedStore;
		if (!at) return null;
		const s = Math.max(0, Math.floor(($tickStore - at) / 1000));
		if (s < 60) return `${s}s`;
		return `${Math.floor(s / 60)}m`;
	});

	// ── Composer ──
	// What is typed here and not entered lives in the notes store, not in this
	// component: it is kept over closing, docking, the widgets and a restart.
	let composerEl: HTMLTextAreaElement | null = $state(null);
	const showReminderHelp = $derived.by(() => {
		const draft = $notesDraftStore.trimStart().toLowerCase();
		return draft.startsWith("/remind ") || (draft.startsWith("/") && "/remind".startsWith(draft));
	});

	function saveComposer() {
		const note = parseCapture($notesDraftStore, $notesCaptureCategoryStore);
		if (note) addNote(note);
		setNotesDraft("");
	}
	function handleComposerKeydown(e: KeyboardEvent) {
		const key = scratchpadKey(e, "field");
		if (!key) return;
		e.preventDefault();
		if (e.repeat) return;
		if (key === "enter") {
			saveComposer();
		} else {
			setNotesDraft("");
			composerEl?.blur();
		}
	}

	// Autogrow (step 1): height follows the text; the CSS max-height (six
	// lines, or 30% of a short window) caps it and the field scrolls past that.
	$effect(() => {
		void $notesDraftStore;
		const el = composerEl;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
	});

	/** Open the pad if it is collapsed, leave search, put the cursor in the composer. */
	async function focusComposer() {
		if (!detached && !open) {
			setScratchpadOpen(true);
		}
		closeSearch();
		await tick();
		composerEl?.focus();
	}

	// The composer takes the cursor whenever the pad OPENS in the main window
	// (pill click, re-attach, Ctrl+N). Not at app start: the docked pad being
	// there at launch is not the user opening it, and typing should go to the
	// screen they launched into.
	let lastVisible: boolean | null = null;
	$effect(() => {
		const v = visible;
		if (!detached && lastVisible === false && v) {
			void tick().then(() => {
				if (!searching) composerEl?.focus();
			});
		}
		if (!v) closeSearch();
		lastVisible = v;
	});

	// ── New note (3.2) ──
	// The note is created immediately and exists in the list from that moment;
	// it does not appear only once the user types.
	function makeBlankNote(title: string): Note {
		const now = Date.now();
		return {
			id: newId(),
			category_key: $notesCaptureCategoryStore,
			pinned: false,
			title,
			tag: null,
			created: now,
			updated: now,
			type: "text",
			body: "",
		} as Note;
	}
	async function handleNewNote(title = "") {
		const note = makeBlankNote(title);
		addNote(note);
		await openNoteEditor(note.id);
	}

	// ── Search open/close (5.1 / 5.2) ──
	async function openSearch() {
		searching = true;
		if (!open && !detached) setScratchpadOpen(true);
		await tick();
		searchEl?.focus();
	}
	function closeSearch() {
		searching = false;
		query = "";
		catFilter = null;
	}
	function handleSearchKeydown(e: KeyboardEvent) {
		const key = scratchpadKey(e, "field");
		if (!key) return;
		e.preventDefault();
		if (e.repeat) return;
		if (key === "escape") {
			// Two presses always get you back: clear the query, then close.
			if (query) {
				query = "";
				catFilter = null;
			} else {
				void focusComposer();
			}
			return;
		}
		const top = firstScratchpadResult(sections, shownDone);
		if (top) void openNoteEditor(top.id);
	}

	// ── Ctrl+N (in-app) and Ctrl+Alt+N (global, via Rust) ──
	/** Both keys end here: the composer of whichever pad is live. */
	async function summonComposer() {
		if (!detached && $settingsStore.scratchpad_detached) {
			// The pad lives in its own window right now — bring it forward and
			// put the cursor in ITS composer. With no window (crash), this
			// recovers into the dock and the open-effect above focuses here.
			void focusScratchpadWindow({ composer: true });
			return;
		}
		wake();
		await focusComposer();
	}

	// ── Window keys ──
	async function handleWindowKeydown(e: KeyboardEvent) {
		const key = scratchpadKey(e, "window");
		if (!key || (key === "search" && !detached && $settingsStore.scratchpad_detached)) return;
		e.preventDefault();
		if (e.repeat) return;
		if (key === "compose") {
			// Ctrl+N keeps its shipped meaning: focus the composer (3.6).
			await summonComposer();
		} else {
			await openSearch();
		}
	}

	// ── Detach / re-attach ──
	function handleDetach() {
		void openScratchpadWindow();
	}
	function handleClose() {
		if (detached) {
			// Closing the window re-attaches (main window listens for destroy).
			// It stays open when its last change cannot be saved (window-close.ts).
			void getCurrentWindow().close();
		} else {
			setScratchpadOpen(false);
		}
	}

	// ── Idle fade (detached only, step 6) ──
	// The detached pad sits over the game. When the pointer has been away and
	// the window has not had focus for IDLE_DELAY_MS, it fades to IDLE_OPACITY;
	// the pointer coming back, focus, or a hotkey restores it at once. It is
	// never click-through and never below IDLE_OPACITY, and it stays awake
	// while there is something to act on: text in the composer, an open
	// search, a reminder that came due in the last DUE_WAKE_MS, or a change
	// that could not be saved.
	const IDLE_DELAY_MS = 8000;
	const DUE_WAKE_MS = 10 * 60_000;

	let idle = $state(false);
	let pointerInside = false;
	let windowFocused = false;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;

	const recentlyDue = $derived(
		$notesStore.some((n) => n.when != null && n.when <= $tickStore && $tickStore - n.when < DUE_WAKE_MS),
	);

	function mayIdle(): boolean {
		return detached && !pointerInside && !windowFocused && !searching && !$notesDraftStore && !recentlyDue && !$closeBlockStore;
	}
	function armIdle() {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = null;
		if (!mayIdle()) return;
		idleTimer = setTimeout(() => {
			idleTimer = null;
			if (mayIdle()) idle = true;
		}, IDLE_DELAY_MS);
	}
	function wake() {
		idle = false;
		armIdle();
	}
	// Anything that keeps the pad awake wakes it the moment it changes.
	$effect(() => {
		void recentlyDue;
		void searching;
		void $notesDraftStore;
		void $closeBlockStore;
		if (detached) wake();
	});

	function onPadPointerEnter() {
		pointerInside = true;
		wake();
	}
	function onPadPointerLeave() {
		pointerInside = false;
		armIdle();
	}
	function onWindowFocus() {
		windowFocused = true;
		wake();
	}
	function onWindowBlur() {
		windowFocused = false;
		armIdle();
	}

	let unlistenSummon: UnlistenFn | null = null;
	let destroyed = false;

	onMount(() => {
		if (detached) {
			windowFocused = document.hasFocus();
			window.addEventListener("focus", onWindowFocus);
			window.addEventListener("blur", onWindowBlur);
			armIdle();
			// The window was just opened (⧉, Ctrl+Alt+N or the boot respawn):
			// the cursor starts in the composer. A boot spawn has no OS focus,
			// so this takes nothing from the main window.
			void tick().then(() => composerEl?.focus());
		}
		void onPadSummon(detached ? "scratchpad" : "main", () => void summonComposer()).then((u) => {
			if (destroyed) u();
			else unlistenSummon = u;
		});
	});

	onDestroy(() => {
		destroyed = true;
		if (typeof window === "undefined") return;
		unlistenSummon?.();
		if (idleTimer) clearTimeout(idleTimer);
		window.removeEventListener("focus", onWindowFocus);
		window.removeEventListener("blur", onWindowBlur);
	});

	// ── Drag by the header dots ──
	let panelEl: HTMLDivElement | null = $state(null);
	let dragging = $state(false);
	let dragPos = $state<{ x: number; y: number } | null>(null);
	let dragOffset = { x: 0, y: 0 };
	// Measured, because both change under an open pad: the window is resized,
	// the pad grows with its notes and with the text being typed.
	let padW = $state(0);
	let padH = $state(0);
	let viewW = $state(0);
	let viewH = $state(0);

	function onDragStart(e: PointerEvent) {
		if (detached) {
			// Detached: the header drags the whole OS window.
			void getCurrentWindow().startDragging();
			return;
		}
		if (!panelEl) return;
		const rect = panelEl.getBoundingClientRect();
		dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
		dragging = true;
		(e.target as HTMLElement).setPointerCapture(e.pointerId);
	}
	function onDragMove(e: PointerEvent) {
		if (!dragging || !panelEl) return;
		const w = panelEl.offsetWidth;
		const h = panelEl.offsetHeight;
		dragPos = {
			x: Math.min(Math.max(0, e.clientX - dragOffset.x), window.innerWidth - w),
			y: Math.min(Math.max(0, e.clientY - dragOffset.y), window.innerHeight - h),
		};
	}
	function onDragEnd() {
		if (!dragging) return;
		dragging = false;
		if (dragPos) setScratchpadPos(dragPos);
	}

	const panelStyle = $derived.by(() => {
		if (detached) return "";
		const p = dragPos ?? pos;
		if (!p) return "";
		// The place was chosen in a window that may have been larger, and by a
		// pad that may have been shorter: draw it inside this one. The saved
		// place is not changed, so the pad returns to it when there is room.
		const r = clampRectToArea({ ...p, w: padW, h: padH }, { x: 0, y: 0, w: viewW, h: viewH });
		return `left:${r.x}px; top:${r.y}px; right:auto; bottom:auto;`;
	});

	// The composer names the key that brings you back here: from the game
	// (detached) that is the global one, when this session holds it.
	const composerHint = $derived(
		detached && $newNoteHotkeyStore ? m.scratchpad_hotkey_global() : m.scratchpad_hotkey_local(),
	);
</script>

<svelte:window onkeydown={handleWindowKeydown} bind:innerWidth={viewW} bind:innerHeight={viewH} />

{#snippet hl(text: string, struck = false, body = false)}{#each scratchpadSegments(text, q, body) as seg}{#if seg.hit}<mark class="hl {struck ? 'hl-struck' : ''}">{seg.t}</mark>{:else}{seg.t}{/if}{/each}{/snippet}

{#snippet noteRow(note: Note)}
	{@const overdue = isOverdue(note, $tickStore)}
	{@const editing = note.id === editingId}
	{@const chip = dueChip(note, $tickStore, getCurrentLocale())}
	{@const main = primaryText(note)}
	{@const sub = subText(note)}
	{@const category = categoryNames.get(note.category_key)}
	<div
		class="note"
		class:note-pinned={note.pinned}
		class:note-editing={editing}
		class:note-overdue={overdue}
		class:note-tiled={editing || overdue}
	>
		{#if editing}
			<div class="eyebrow editing-eyebrow">{m.notes_editing_eyebrow()}</div>
		{/if}

		{#if main}
			<div class="note-text">{@render hl(main, false, main === note.body)}</div>
		{/if}
		{#if sub}
			<div class="note-sub">{@render hl(sub, false, true)}</div>
		{/if}

		{#if note.items?.length}
			{@const indexedItems = note.items.map((it, i) => ({ it, i }))}
			{@const shownItems = hasQuery ? indexedItems.filter(({ it }) => matchesScratchpadText(it.t, q)) : indexedItems}
			{#if shownItems.length}
				<div class="check-items">
					{#each shownItems as { it, i } (i)}
						<label class="check-item">
							<input type="checkbox" checked={it.d} onchange={() => toggleTodoItem(note.id, i)} class="sr-only" />
							<span class="box {it.d ? 'box-done' : ''}" aria-hidden="true">{it.d ? "✓" : ""}</span>
							<span class={it.d ? "item-done" : ""}>{@render hl(it.t)}</span>
						</label>
					{/each}
				</div>
			{/if}
		{/if}

		<div class="meta-row">
			{#if chip}
				<span class="pill {chip.overdue ? 'pill-overdue' : 'pill-due'}">{#if repeatOf(note)}<svg class="pill-repeat" role="img" aria-label={repeatOf(note) === "daily" ? m.note_repeat_daily() : m.note_repeat_weekly()} width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5V5a2 2 0 0 1 2-2h6M8 1l2 2-2 2M10 6.5V7a2 2 0 0 1-2 2H2M4 11 2 9l2-2" /></svg>{/if}{chip.text}</span>
			{/if}
			{#if note.items?.length}
				<span class="pill pill-count">{note.items.filter((i) => i.d).length}/{note.items.length}</span>
			{/if}
			{#if note.tag}
				<span class="pill pill-cat">{@render hl(note.tag)}</span>
			{/if}
			{#if category}
				<span class="pill pill-cat {overdue ? 'pill-cat-overdue' : ''}">{@render hl(category)}</span>
			{/if}
			<!-- One fixed slot: the age at rest, the actions on hover / focus.
			     The actions never move, so the pointer always finds them. -->
			<span class="trail">
				<span class="note-age">{ageOf(note.updated, $tickStore)}</span>
				<span class="row-actions">
					<button type="button" class="row-btn" onclick={() => void openNoteEditor(note.id)} title={m.notes_open_in_editor()} aria-label={m.notes_open_in_editor()}>⤤</button>
					<button type="button" class="row-btn" aria-pressed={note.pinned} onclick={() => togglePinNote(note.id)} title={note.pinned ? m.scratchpad_unpin() : m.scratchpad_pin()} aria-label={note.pinned ? m.scratchpad_unpin() : m.scratchpad_pin()}>{note.pinned ? "✦" : "✧"}</button>
					<button type="button" class="row-btn" onclick={() => deleteNote(note.id)} title={m.scratchpad_delete()} aria-label={m.scratchpad_delete()}>✕</button>
				</span>
			</span>
		</div>
	</div>
{/snippet}

{#if visible}
	<div
		class="pad modern-gold {detached ? 'pad-detached' : ''}"
		class:pad-idle={detached && idle}
		bind:this={panelEl}
		bind:offsetWidth={padW}
		bind:offsetHeight={padH}
		style={panelStyle}
		role="complementary"
		aria-label={m.notes_window_title()}
		onpointerenter={detached ? onPadPointerEnter : undefined}
		onpointerleave={detached ? onPadPointerLeave : undefined}
		onpointermove={detached && idle ? onPadPointerEnter : undefined}
	>
		<!-- Header (3.1) -->
		<div class="pad-head">
			<button
				type="button"
				class="drag-dots"
				onpointerdown={onDragStart}
				onpointermove={onDragMove}
				onpointerup={onDragEnd}
				onpointercancel={onDragEnd}
				aria-label={m.notes_window_title()}
			>
				{#each Array(6) as _}
					<span class="dot"></span>
				{/each}
			</button>
			<span class="pad-title">{m.notes_window_title()}</span>
			<span class="pad-count">{notesText($notesStore.length)}</span>
			<button
				type="button"
				class="head-btn"
				onclick={() => (searching ? closeSearch() : openSearch())}
				title={m.notes_search_open()}
				aria-label={m.notes_search_open()}
				aria-pressed={searching}
			>⌕</button>
			<button
				type="button"
				class="head-btn head-btn-new"
				onclick={() => void handleNewNote()}
				title={m.notes_new_note()}
				aria-label={m.notes_new_note()}
			>+</button>
			{#if !detached}
				<!-- Docked-only mode controls: without these the panel cannot be
				     detached or collapsed at all. -->
				<button type="button" class="head-btn" onclick={handleDetach} title={m.scratchpad_detach_title()} aria-label={m.scratchpad_detach_title()}><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="1.5" width="9" height="9" rx="1"/><path d="M3.5 5.5h-1v9h9v-1"/></svg></button>
				<button type="button" class="head-btn head-btn-collapse" onclick={() => setScratchpadOpen(false)} title={m.scratchpad_collapse()} aria-label={m.scratchpad_collapse()}>▲</button>
			{/if}
			<button type="button" class="head-btn" onclick={handleClose} title={detached ? m.scratchpad_reattach_title() : m.chrome_titlebar_close_title()} aria-label={detached ? m.scratchpad_reattach_title() : m.chrome_titlebar_close_title()}>✕</button>
		</div>

		{#if detached}<NotesUnsavedBar />{/if}

		<!-- Composer / search share one slot: same padding, no layout shift
		     when they swap (5.1). -->
		{#if searching}
			<div class="composer">
				<span class="search-glyph" aria-hidden="true">⌕</span>
				<input
					bind:this={searchEl}
					bind:value={query}
					onkeydown={handleSearchKeydown}
					class="composer-input"
					aria-label={m.notes_search_placeholder()}
					placeholder={m.notes_search_placeholder()}
				/>
			</div>
			{#if hasQuery && totalMatches > 0}
				<div class="cat-chips">
					<button type="button" aria-pressed={selectedCategory === null} class="cat-chip {selectedCategory === null ? 'cat-chip-on' : ''}" onclick={() => (catFilter = null)}>
						{m.notes_search_all({ count: totalMatches })}
					</button>
					{#each matchingChips as cat (cat.key)}
						<button type="button" aria-pressed={selectedCategory === cat.key} class="cat-chip {selectedCategory === cat.key ? 'cat-chip-on' : ''}" onclick={() => (catFilter = cat.key)}>
							{cat.name} {catCounts.get(cat.key)}
						</button>
					{/each}
				</div>
			{/if}
		{:else}
			<div class="composer">
				<textarea
					bind:this={composerEl}
					bind:value={() => $notesDraftStore, setNotesDraft}
					onkeydown={handleComposerKeydown}
					placeholder={m.scratchpad_write()}
					aria-label={m.scratchpad_write()}
					aria-describedby="scratchpad-reminder-help"
					rows="1"
					class="composer-input composer-grow"
				></textarea>
				<span class="kbd-pill">{composerHint}</span>
			</div>
			<p class={showReminderHelp ? "composer-help" : "sr-only"} id="scratchpad-reminder-help">{m.scratchpad_reminder_help()}</p>
		{/if}

		<!-- List -->
		<div class="pad-list">
			{#if noMatches}
				<!-- 5.10 -->
				<div class="no-match">
					<div class="no-match-line">{m.notes_search_no_match({ query })}</div>
					<div class="no-match-covers">{m.notes_search_covers()}</div>
					<div class="no-match-chips">
						<button type="button" class="nm-chip nm-chip-new" onclick={() => void handleNewNote(query.trim())}>
							{m.notes_search_new_note({ query: query.trim() })}
						</button>
						<button type="button" class="nm-chip" onclick={closeSearch}>{m.notes_search_clear()}</button>
					</div>
				</div>
			{:else if shownActive.length === 0 && !hasQuery && (!showDone || doneNotes.length === 0)}
				<div class="empty-line">{m.scratchpad_empty()}</div>
			{/if}

			{#each sections as section (section.key)}
				<section class="pad-section">
					<h3 class="eyebrow section-eyebrow">{section.label}</h3>
					{#each section.notes as note (note.id)}
						{@render noteRow(note)}
					{/each}
				</section>
			{/each}

			<!-- Done: grouped under an eyebrow while searching (5.6), behind the
			     footer toggle otherwise. -->
			{#if (hasQuery && shownDone.length > 0) || (!hasQuery && showDone && doneNotes.length > 0)}
				<section class="pad-section">
					{#if hasQuery}
						<h3 class="eyebrow section-eyebrow">{doneMatchesText(shownDone.length)}</h3>
					{/if}
					{#each (hasQuery ? shownDone : doneNotes) as note (note.id)}
						<div class="note note-done">
							<div class="note-text item-done">{@render hl(note.title || note.items?.[0]?.t || "", true)}</div>
							<div class="meta-row">
								<span class="trail">
									<span class="note-age">{ageOf(note.updated, $tickStore)}</span>
									<span class="row-actions">
										<button type="button" class="row-btn" onclick={() => void openNoteEditor(note.id)} title={m.notes_open_in_editor()} aria-label={m.notes_open_in_editor()}>⤤</button>
										<button type="button" class="row-btn" onclick={() => deleteNote(note.id)} title={m.scratchpad_delete()} aria-label={m.scratchpad_delete()}>✕</button>
									</span>
								</span>
							</div>
						</div>
					{/each}
				</section>
			{/if}
		</div>

		<!-- Footer — both of its jobs are being done by the query while one is
		     live, so both swap (5.7). -->
		<div class="pad-foot">
			{#if hasQuery}
				<span class="foot-saved">{m.notes_search_count({ n: shownActive.length + shownDone.length, total: $notesStore.length })}</span>
				<button type="button" class="foot-done" onclick={closeSearch}>{m.notes_search_clear()}</button>
			{:else}
				<span class="foot-saved">{savedAgo ? m.scratchpad_saved_ago({ ago: savedAgo }) : ""}</span>
				{#if doneNotes.length > 0}
					<button type="button" class="foot-done" onclick={() => (showDone = !showDone)}>
						{showDone ? m.scratchpad_hide_done() : showDoneText(doneNotes.length)}
					</button>
				{/if}
			{/if}
		</div>
	</div>
{/if}

<style>
	/* ── Three type rules (restyle step 3, from the round 2 scale) ──
	   1. NOTE TEXT — what the user wrote, and what they are writing: note
	      lines, checklist items, the composer and the search field.
	      --fs-body / --lh-body / --fw-body, --ink.
	   2. META — everything about a note rather than in it: the time chip,
	      tag and category chips, the checklist count, the age, the sub-line,
	      the header count, the key hint, the footer.
	      --fs-meta / --lh-meta / --fw-body, tabular figures; ink and fill say
	      which kind it is, never size or weight.
	   3. EYEBROW — section heads (PINNED / TODAY / EARLIER / EDITING / done
	      matches): the app-wide .eyebrow rule (--fs-eyebrow, --fw-strong,
	      uppercase, --ls-eyebrow), unchanged. */
	.note-text,
	.check-item,
	.composer-input {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
	}
	.note-sub,
	.pill,
	.note-age,
	.kbd-pill,
	.pad-count,
	.foot-saved,
	.foot-done,
	.cat-chip,
	.nm-chip,
	.no-match-covers {
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		font-variant-numeric: tabular-nums;
	}

	/* The pad can be dragged over any part of the confirmation. Keep its draft,
	   dimensions and position intact while the destructive controls are shown. */
	:global(body:has(#clear-confirm-text)) .pad:not(.pad-detached) {
		visibility: hidden;
	}

	.pad {
		/* Ground: the docked card is solid; the detached window overrides it. */
		--pad-ground: var(--card-bg);
		--pad-band: var(--row);
		--pad-tile: var(--chip);
		position: fixed;
		right: 16px;
		bottom: 16px;
		width: 300px;
		max-height: calc(100vh - 140px);
		z-index: 45;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--pad-ground);
		border: 1px solid var(--gold-line);
		border-radius: 16px;
		box-shadow: var(--shadow-float);
		container: pad / inline-size;
	}
	/* Detached: the pad IS the (transparent, frameless) window — fill it.
	   Overlay ground (step 6): 90% paper over the game. At 90% the faintest
	   ink in the pad (--ink-faint) stays above 4.5:1 even over pure black
	   behind it; anything thinner drops under. The border carries the edge
	   the shadow carries when docked. */
	.pad-detached {
		--pad-ground: color-mix(in srgb, var(--card-bg) 90%, transparent);
		--pad-band: color-mix(in srgb, var(--row) 90%, transparent);
		--pad-tile: color-mix(in srgb, var(--chip) 92%, transparent);
		inset: 0;
		width: auto;
		height: 100vh;
		max-height: none;
		border-color: var(--gold-line);
		border-radius: 14px;
		box-shadow: none;
		/* Idle fade (step 6): slow out, fast back. */
		transition: opacity 600ms ease-out;
	}
	.pad-idle {
		opacity: 0.45;
	}
	.pad-detached:not(.pad-idle) {
		transition-duration: 120ms;
	}
	.pad-detached .pad-list {
		flex: 1;
	}

	/* ── Header ── */
	.pad-head {
		--focus-ring: var(--gold-heading);
		background: var(--gold-header);
		color: var(--gold-heading);
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 11px 13px;
		border-bottom: 1px solid var(--gold-trim);
		flex: none;
	}
	.drag-dots {
		display: grid;
		grid-template-columns: 2px 2px;
		gap: 3px;
		padding: 4px;
		margin: -4px;
		border: none;
		background: transparent;
		cursor: grab;
		touch-action: none;
	}
	.drag-dots:active { cursor: grabbing; }
	.dot {
		width: 2px;
		height: 2px;
		background: var(--gold-trim);
		border-radius: 50%;
	}
	.pad-title {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pad-count {
		color: var(--gold-caption);
		white-space: nowrap;
	}
	.head-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 20px;
		height: 20px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--gold-heading);
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		cursor: pointer;
	}
	.head-btn-collapse, .head-btn[aria-pressed="true"], .head-btn:not(.head-btn-new):hover {
		background: #ffffff20;
	}
	/* The + is the only filled control in the header (3.1). */
	.head-btn-new {
		width: 24px;
		height: 24px;
		border-radius: 6px;
		background: var(--gold-action);
		color: var(--gold-action-ink);
		font-size: var(--fs-body);
		line-height: 1;
	}
	.head-btn-new:hover { background: var(--gold-action); filter: brightness(1.1); }

	/* ── Composer / search (one slot) ── */
	.composer {
		display: flex;
		align-items: flex-start;
		gap: 9px;
		padding: 9px 13px;
		background: var(--pad-band);
		border-bottom: 1px solid var(--hairline);
		flex: none;
	}
	.composer-input {
		flex: 1;
		min-width: 0;
		resize: none;
		border: none;
		outline: none;
		background: transparent;
		padding: 0;
	}
	.composer-help {
		margin: 4px 12px 0;
		color: var(--ink-muted);
		font-size: var(--fs-meta);
		line-height: var(--lh-meta);
	}
	/* Autogrow (step 1): JS sets the height from scrollHeight; this caps it
	   at six lines, or 30% of a short window, and scrolls past that. */
	.composer-grow {
		box-sizing: border-box;
		overflow-y: auto;
		max-height: min(calc(var(--fs-body) * var(--lh-body) * 6), 30vh);
	}
	.search-glyph {
		flex: none;
		font-size: var(--fs-body); line-height: var(--lh-body);
		color: var(--ink-faint);
	}
	.kbd-pill {
		flex: none;
		padding: 0 8px;
		margin-top: 1px;
		background: var(--hairline);
		color: var(--ink-muted);
		border-radius: 999px;
		white-space: nowrap;
	}

	/* ── Category chips (search) ── */
	.cat-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 8px 13px;
		border-bottom: 1px solid var(--hairline);
		flex: none;
	}
	.cat-chip {
		padding: 2px 9px;
		border: 1px solid var(--card-border);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-muted);
		cursor: pointer;
	}
	.cat-chip-on {
		background: var(--gold-selected);
		border-color: var(--gold-ink);
		color: var(--gold-ink);
	}

	/* ── List ── */
	.pad-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 7px 10px;
		overflow-y: auto;
		min-height: 0;
	}
	.empty-line {
		align-self: flex-start;
		margin: 3px 6px;
		padding: 6px 10px;
		border: 1px dashed var(--note-border, #ded8cd);
		border-radius: 9px;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		color: var(--ink-faint);
	}
	.pad-section {
		display: flex;
		flex-direction: column;
	}
	.section-eyebrow {
		margin: 0;
		padding: 2px 6px 4px;
	}

	/* ── No-match state (5.10) ── */
	.no-match {
		margin: 0 6px;
		padding: 12px;
		border: 1px dashed var(--note-border, #ded8cd);
		border-radius: 10px;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}
	.no-match-line {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.no-match-covers {
		color: var(--ink-faint);
	}
	.no-match-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.nm-chip {
		padding: 3px 10px;
		border: 1px solid var(--card-border);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-muted);
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.nm-chip-new {
		background: var(--gold-action);
		border-color: var(--gold-trim);
		color: var(--gold-action-ink);
	}

	/* ── A note (step 2) ──
	   Flat at rest. The tile is the hover / keyboard-focus state. Notes touch
	   (no gap between them), so the pointer is always over SOME note and the
	   hover never drops out between two of them; a hairline drawn inside the
	   note separates them instead, and steps aside for a tile. */
	.note {
		position: relative;
		padding: 8px 8px 7px;
		border-radius: 10px;
		transition: background-color 0.12s;
	}
	.note + .note::before {
		content: "";
		position: absolute;
		top: 0;
		left: 8px;
		right: 8px;
		height: 1px;
		background: var(--hairline);
	}
	.note:hover,
	.note:focus-within {
		background: var(--pad-tile);
	}
	.note:hover::before,
	.note:focus-within::before,
	.note:hover + .note::before,
	.note:focus-within + .note::before,
	.note-tiled::before,
	.note-tiled + .note::before {
		opacity: 0;
	}
	.note-pinned {
		box-shadow: inset 2px 0 0 var(--gold-ink);
		background: var(--gold-wash);
		border-radius: 4px 10px 10px 4px;
	}
	/* 3.4 — the note the editor holds takes the pinned treatment's left rule. */
	.note-editing {
		box-shadow: inset 2px 0 0 var(--teal);
		border-radius: 4px 10px 10px 4px;
		background: var(--teal-tint);
	}
	.note-editing:hover,
	.note-editing:focus-within {
		background: var(--teal-tint);
	}
	.note-overdue,
	.note-overdue:hover,
	.note-overdue:focus-within {
		background: var(--rust-tint);
		box-shadow: inset 0 0 0 1px var(--rust-tint-border);
	}

	.editing-eyebrow {
		color: var(--teal);
		margin-bottom: 2px;
	}
	.note-text {
		white-space: pre-line;
		overflow-wrap: anywhere;
	}
	.note-sub {
		color: var(--ink-muted);
		margin-top: 2px;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}

	.check-items {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 4px;
	}
	.check-item {
		display: flex;
		align-items: flex-start;
		gap: 9px;
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.box {
		width: 14px;
		height: 14px;
		flex: none;
		/* Centre the box on the first line of the item (--lh-body). */
		margin-top: calc((var(--fs-body) * var(--lh-body) - 14px) / 2);
		border: 1.5px solid var(--note-check-border, var(--input-border));
		border-radius: 4px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: hsl(var(--primary-foreground));
		font-size: var(--fs-body);
		line-height: 1;
	}
	.check-item input:focus-visible + .box {
		outline: 2px solid var(--teal);
		outline-offset: 2px;
	}
	.note-overdue .box { border-color: var(--rust-tint-border); }
	.box-done {
		background: var(--teal);
		border-color: var(--teal);
	}
	.item-done {
		color: var(--ink-faint);
		text-decoration: line-through;
	}

	/* ── Match highlight (5.9) ── */
	.hl {
		background: var(--match-tint);
		border-radius: 3px;
		padding: 0 2px;
		color: inherit;
	}
	/* On struck-through done text the strike would otherwise run straight
	   through the highlight. */
	.hl-struck {
		text-decoration: none;
		color: var(--note-match-ink, #5f5b53);
	}

	/* ── Meta row: chips, then the age / actions slot ── */
	.meta-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 5px;
		margin-top: 5px;
	}
	.pill {
		padding: 0 7px;
		border-radius: 999px;
		white-space: nowrap;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pill-repeat { display: inline-block; vertical-align: -1px; margin-right: 4px; }
	.pill-due { background: var(--teal-tint); color: var(--teal); }
	.pill-overdue {
		background: var(--card-bg);
		color: var(--rust-ink);
		box-shadow: inset 0 0 0 1px var(--rust-tint-border);
	}
	.pill-cat,
	.pill-count { background: var(--hairline); color: var(--ink-muted); }
	.pill-cat-overdue { background: var(--note-overdue-chip, var(--rust-tint)); color: var(--note-overdue-ink, #a2705f); }

	.trail {
		margin-left: auto;
		display: grid;
		align-items: center;
		justify-items: end;
	}
	.trail > * {
		grid-area: 1 / 1;
	}
	.note-age {
		color: var(--ink-faint);
		padding-right: 4px;
		white-space: nowrap;
		transition: opacity 0.12s 0.1s;
		/* The age shares a grid cell with the actions. Once it fades to
		   opacity 0 it becomes its own stacking layer above them, and would
		   swallow the click meant for the buttons. It is never a target. */
		pointer-events: none;
	}
	.row-actions {
		display: flex;
		gap: 2px;
		opacity: 0;
		/* Hidden buttons take no clicks (a touch tap or a click on the empty
		   cell must fall through to the note row). */
		pointer-events: none;
		/* Hiding waits a beat, so a pointer crossing the gap between two
		   notes on its way back does not see the actions blink. */
		transition: opacity 0.12s 0.1s;
	}
	.note:hover .row-actions,
	.note:focus-within .row-actions {
		opacity: 1;
		pointer-events: auto;
		transition-delay: 0s;
	}
	.note:hover .note-age,
	.note:focus-within .note-age {
		opacity: 0;
		transition-delay: 0s;
	}
	.row-btn {
		width: 24px;
		height: 22px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--ink-muted);
		font-size: var(--fs-meta); line-height: 1;
		cursor: pointer;
	}
	.row-btn:hover { color: var(--ink); background: var(--hairline); }
	.row-btn:focus-visible {
		outline: 2px solid var(--teal);
		outline-offset: 0;
		color: var(--ink);
	}

	.note-done .note-text { color: var(--ink-faint); }

	/* ── Footer ── */
	.pad-foot {
		margin-top: auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 9px 13px;
		border-top: 1px solid var(--hairline);
		flex: none;
	}
	.foot-saved {
		color: var(--ink-faint);
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.foot-done {
		border: none;
		background: transparent;
		color: var(--gold-ink);
		cursor: pointer;
		padding: 0;
		white-space: nowrap;
	}
	.foot-done:hover { text-decoration: underline; }

	@media (prefers-reduced-motion: reduce) {
		.pad-detached,
		.note,
		.note-age,
		.row-actions {
			transition: none;
		}
	}

	/* Narrow pad (the detached window toward its 280 px minimum; at 127 % text
	   scaling the default 320 px window is 252 CSS px and the minimum about
	   220): the header keeps its controls on one line by dropping the note
	   count (the titlebar pill shows it), and the key hint gives its width
	   back to the composer. Text keeps its size. */
	@container pad (max-width: 240px) {
		.pad-head { gap: 6px; padding: 10px 10px; }
		.pad-count,
		.kbd-pill { display: none; }
		.composer { padding: 9px 10px; }
		.pad-list { padding: 6px 4px 8px; }
		.pad-foot { padding: 8px 10px; }
	}

	.composer:focus-within { box-shadow: inset 3px 0 var(--gold-ink); }
	.section-eyebrow, .row-btn[aria-pressed="true"] { color: var(--gold-ink); }
	.cat-chip { overflow-wrap: anywhere; }
	.cat-chips { max-height: 25vh; overflow-y: auto; }
	.cat-chip:not(.cat-chip-on):hover, .nm-chip:not(.nm-chip-new):hover { background: var(--gold-wash); }
	.pad-foot { border-color: var(--gold-line); }
</style>
