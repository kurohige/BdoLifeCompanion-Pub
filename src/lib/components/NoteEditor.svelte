<!--
	Note editor — the second notes window (spec 14b). Holds exactly ONE note at
	a time; which one lives in `note_editing_id` (settings), so the list window
	pointing it somewhere else is a content swap, not a reload.

	Schema v2: a note GAINS a checklist or a reminder, it never converts from
	one type to another. `type` is left alone here — it only tells the list how
	to summarise the note.

	Saving is automatic (400ms here, then the store's own 300ms) and there is
	deliberately no Save button and no dirty state.
-->
<script lang="ts">
	import { tick, untrack } from "svelte";
	import { registerPendingSave, clearPendingSave, ORDER_DRAFTS } from "$lib/services/pending-saves";
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { closeBlockStore } from "$lib/services/window-close";
	import NotesUnsavedBar from "./NotesUnsavedBar.svelte";
	import { removeItemsText } from "./note-labels";
	import {
		notesStore,
		noteCategoriesStore,
		notesLastSavedStore,
		updateNote,
		countNoteEdit,
		writeNoteDraft,
		deleteNote,
		togglePinNote,
		toggleTodoItem,
		setTodoItemText,
		removeTodoItem,
		insertTodoItem,
		moveTodoItem,
		addChecklistSection,
		removeChecklistSection,
		addReminderSection,
		removeReminderSection,
		setNoteWhen,
		setNoteRepeat,
		addCategory,
	} from "$lib/stores/notes";
	import { decideFollow, FOLLOW_WAIT_MS } from "$lib/services/note-editor-follow";
	import { settingsStore } from "$lib/stores/settings";
	import { tickStore } from "$lib/stores/boss-timer";
	import { MAX_TITLE_LEN, MAX_BODY_LEN, MAX_TODO_ITEMS } from "$lib/models/notes";
	import type { Note, NoteRepeat, StickyColor } from "$lib/models/notes";
	import { STICKY_COLORS } from "$lib/utils/sticky-colors";
	import { dueChip, ageOf, reminderDay, startOfLocalDay } from "$lib/utils/note-format";
	import { resolveReminderClock } from "$lib/utils/note-time";
	import { nextWeekdayClock, repeatOf } from "$lib/utils/note-repeat";
	import { formatListDate } from "$lib/utils/format";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { getNextDailyReset } from "$lib/utils/reset";
	import { m } from "$lib/paraglide/messages";

	/** Cold-start fallback: the ?id= the window was launched with, used only
	    until settings load and `note_editing_id` takes over. */
	let { fallbackId = null }: { fallbackId?: string | null } = $props();

	// Id of the note the editor last adopted (null before the first one). Not
	// the held id: the two differ while a swap waits for the notes reload.
	let syncedId = $state<string | null>(null);

	const heldId = $derived($settingsStore.note_editing_id ?? fallbackId);
	const heldNote = $derived<Note | null>($notesStore.find((n) => n.id === heldId) ?? null);
	// While the held id points at a note this window has not loaded yet, keep
	// showing the note being left (decideFollow: "wait") rather than nothing.
	const note = $derived<Note | null>(
		heldNote ?? (syncedId ? ($notesStore.find((n) => n.id === syncedId) ?? null) : null),
	);

	// ── 4.19 · the note vanished from under us / the held id moved ──
	// Close only when the note being shown is gone while it is still the held
	// one. A held id that is not in the store YET (a note just created in the
	// list; settings-changed outruns the notes reload) waits, bounded.
	// While the window is held open (its last change is not saved) it does not
	// ask to close again by itself; once that is over, this runs again.
	const held = $derived($closeBlockStore !== null);
	let waitTimer: ReturnType<typeof setTimeout> | null = null;
	function stopWaiting() {
		if (waitTimer) {
			clearTimeout(waitTimer);
			waitTimer = null;
		}
	}
	$effect(() => {
		const action = decideFollow({ heldId, heldPresent: heldNote !== null, shownId: syncedId });
		if (action === "close") {
			stopWaiting();
			if (!held) void getCurrentWindow().close();
		} else if (action === "wait") {
			// Drafts inside their 400ms window belong to the note being left.
			untrack(flushDraftsIntoLeaving);
			if (!waitTimer && !held) {
				waitTimer = setTimeout(() => {
					waitTimer = null;
					void getCurrentWindow().close();
				}, FOLLOW_WAIT_MS);
			}
		} else {
			stopWaiting();
		}
	});

	// ── Local field mirrors ──
	// The store is the source of truth, but typing straight into it would save
	// on every keystroke. These mirror the held note and flush on a 400ms
	// debounce (4.15). They re-sync whenever the editor swaps notes.
	let titleDraft = $state("");
	let bodyDraft = $state("");
	let tagDraft = $state("");
	let titleEl: HTMLInputElement | null = $state(null);
	let bodyEl: HTMLTextAreaElement | null = $state(null);

	$effect(() => {
		const n = heldNote;
		if (!n || n.id === syncedId) return;
		// Swapped onto a different note (another window changed
		// note_editing_id). Drafts still inside their 400ms debounce belong
		// to the note being left: write them there before adopting the new one.
		// untrack: this effect depends on the held note only, not on the drafts.
		untrack(flushDraftsIntoLeaving);
		// Adopt the new note's values wholesale.
		syncedId = n.id;
		titleDraft = n.title ?? "";
		bodyDraft = n.body ?? "";
		tagDraft = n.tag ?? "";
		sectionOrder = defaultSectionOrder(n);
		confirmingRemoveSection = null;
		confirmingDelete = false;
		// 4.2 — an empty title means this note was just created, so put the
		// caret where the user is about to type. An existing note gets nothing
		// focused, so a stray keystroke can't edit it by accident.
		void tick().then(() => {
			if (!n.title) titleEl?.focus();
			autogrow();
		});
	});

	// ── Debounced write-back (4.15) ──
	// While a flush waits, the exit path can run it early (pending-saves,
	// drafts before the notes store write they feed).
	const DRAFTS_KEY = "note-editor:drafts";
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	function scheduleFieldFlush() {
		countNoteEdit();
		if (flushTimer) clearTimeout(flushTimer);
		flushTimer = setTimeout(() => {
			flushTimer = null;
			clearPendingSave(DRAFTS_KEY);
			flushFields();
		}, 400);
		registerPendingSave(
			DRAFTS_KEY,
			() => {
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = null;
				}
				flushFields();
			},
			ORDER_DRAFTS,
			// "Clear All Data" in the main window: drop the draft, do not write it.
			() => {
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = null;
				}
			},
		);
	}
	/** Write drafts still inside their debounce into the note being left. */
	function flushDraftsIntoLeaving() {
		if (!flushTimer || !syncedId) return;
		const leaving = $notesStore.find((x) => x.id === syncedId);
		clearTimeout(flushTimer);
		flushTimer = null;
		clearPendingSave(DRAFTS_KEY);
		if (leaving) flushFieldsInto(leaving);
	}
	function flushFields() {
		const n = note;
		if (n) flushFieldsInto(n);
	}
	function flushFieldsInto(n: Note) {
		const patch: Partial<Note> = {};
		const title = titleDraft.slice(0, MAX_TITLE_LEN);
		// 4.3 — the title may be emptied here, so this writes through
		// writeNoteDraft rather than setNoteTitle (which refuses empty on purpose).
		if (title !== n.title) patch.title = title;
		const body = bodyDraft.slice(0, MAX_BODY_LEN);
		if (n.body !== undefined || body) {
			if (body !== (n.body ?? "")) patch.body = body;
		}
		// 4.14 — one tag, and empty means null rather than "".
		const tag = tagDraft.trim().replace(/^#+/, "") || null;
		if (tag !== n.tag) patch.tag = tag;
		if (Object.keys(patch).length > 0) writeNoteDraft(n.id, patch);
	}

	function autogrow() {
		if (!bodyEl) return;
		bodyEl.style.height = "auto";
		bodyEl.style.height = `${bodyEl.scrollHeight}px`;
	}

	function onBodyInput() {
		autogrow();
		scheduleFieldFlush();
	}

	// ── Sections ──
	// The schema records no section order, so this is session-local: sections
	// present at load list checklist-then-reminder, and a section added here
	// appends. That satisfies "in the order added" for the case it is about.
	type SectionId = "checklist" | "reminder";
	function defaultSectionOrder(n: Note): SectionId[] {
		const out: SectionId[] = [];
		if (Array.isArray(n.items)) out.push("checklist");
		if (n.when !== undefined) out.push("reminder");
		return out;
	}
	let sectionOrder = $state<SectionId[]>([]);

	const hasChecklist = $derived(Array.isArray(note?.items));
	const hasReminder = $derived(note?.when !== undefined);
	const orderedSections = $derived(
		sectionOrder.filter((s) => (s === "checklist" ? hasChecklist : hasReminder)),
	);

	async function handleAddChecklist() {
		const n = note;
		if (!n) return;
		addChecklistSection(n.id);
		if (!sectionOrder.includes("checklist")) sectionOrder = [...sectionOrder, "checklist"];
		// 4.5 — the caret lands in the new empty item.
		await tick();
		focusItem(0);
	}

	function handleAddReminder() {
		const n = note;
		if (!n) return;
		addReminderSection(n.id);
		if (!sectionOrder.includes("reminder")) sectionOrder = [...sectionOrder, "reminder"];
	}

	// 4.9 — removing a section with items asks once, inline in its header.
	let confirmingRemoveSection = $state<SectionId | null>(null);

	function requestRemoveSection(section: SectionId) {
		const n = note;
		if (!n) return;
		const populated = section === "checklist" ? (n.items?.length ?? 0) > 0 : n.when != null;
		if (populated) {
			confirmingRemoveSection = section;
			return;
		}
		removeSection(section);
	}
	function removeSection(section: SectionId) {
		const n = note;
		if (!n) return;
		if (section === "checklist") removeChecklistSection(n.id);
		else removeReminderSection(n.id);
		sectionOrder = sectionOrder.filter((s) => s !== section);
		confirmingRemoveSection = null;
	}

	// ── Checklist items (4.7) ──
	let itemEls = $state<(HTMLInputElement | null)[]>([]);

	function focusItem(index: number, caretToEnd = false) {
		const el = itemEls[index];
		if (!el) return;
		el.focus();
		if (caretToEnd) el.setSelectionRange(el.value.length, el.value.length);
	}

	async function onItemKeydown(e: KeyboardEvent, index: number) {
		const n = note;
		if (!n) return;
		const items = n.items ?? [];
		const value = (e.target as HTMLInputElement).value;

		if (e.key === "Enter") {
			e.preventDefault();
			if (!value.trim()) {
				// Enter on an empty item ends the run and takes the empty row
				// with it — nobody wants a blank line left behind.
				removeTodoItem(n.id, index);
				await tick();
				(document.activeElement as HTMLElement | null)?.blur();
				return;
			}
			if (items.length >= MAX_TODO_ITEMS) return; // 4.8 — silent at the cap
			insertTodoItem(n.id, index);
			await tick();
			focusItem(index + 1);
			return;
		}

		if (e.key === "Backspace" && !value) {
			e.preventDefault();
			if (items.length <= 1) {
				removeTodoItem(n.id, index);
				return;
			}
			removeTodoItem(n.id, index);
			await tick();
			focusItem(Math.max(0, index - 1), true);
		}
	}

	/**
	 * Append a blank item and put the caret in it. The new row's index is the
	 * count BEFORE the insert — capture it first, because `itemCount` has
	 * already re-derived to N+1 by the time the tick resolves.
	 */
	async function addItemAtEnd() {
		const n = note;
		if (!n) return;
		const at = itemCount;
		insertTodoItem(n.id, at - 1);
		await tick();
		focusItem(at);
	}

	// Drag-to-reorder by the ⠿ handle.
	let dragIndex = $state<number | null>(null);
	function onItemDragStart(index: number) {
		dragIndex = index;
	}
	function onItemDragOver(e: DragEvent, index: number) {
		if (dragIndex === null || dragIndex === index) return;
		e.preventDefault();
	}
	function onItemDrop(index: number) {
		const n = note;
		if (!n || dragIndex === null || dragIndex === index) {
			dragIndex = null;
			return;
		}
		moveTodoItem(n.id, dragIndex, index);
		dragIndex = null;
	}

	const doneCount = $derived(note?.items?.filter((i) => i.d).length ?? 0);
	const itemCount = $derived(note?.items?.length ?? 0);
	const atItemCap = $derived(itemCount >= MAX_TODO_ITEMS);

	// ── Reminder time (4.10 / 4.11) ──
	const chip = $derived(note ? dueChip(note, $tickStore, getCurrentLocale()) : null);

	/** `HH:MM` for the time field, empty when no time is set. */
	const timeFieldValue = $derived.by(() => {
		if (!note || note.when == null) return "";
		const d = new Date(note.when);
		return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	});

	const reminderDayStart = $derived(startOfLocalDay($tickStore));

	const dayLabel = $derived.by(() => {
		if (!note || note.when == null) return "";
		const day = reminderDay(note.when, reminderDayStart);
		if (day === "today") return m.note_time_today();
		if (day === "tomorrow") return m.note_time_tomorrow();
		return formatListDate(note.when, getCurrentLocale(), new Date(reminderDayStart));
	});

	function onTimeInput(e: Event) {
		const n = note;
		if (!n) return;
		const raw = (e.target as HTMLInputElement).value;
		if (!raw) {
			setNoteWhen(n.id, null);
			return;
		}
		const [hh, mm] = raw.split(":").map((v) => Number.parseInt(v, 10));
		if (Number.isNaN(hh) || Number.isNaN(mm)) return;
		// A weekly reminder keeps its weekday when only the clock changes.
		const when = repeat === "weekly" && n.when != null
			? nextWeekdayClock(new Date(n.when).getDay(), hh, mm, Date.now())
			: resolveReminderClock(hh, mm, Date.now());
		setNoteWhen(n.id, when);
	}

	// ── Repeat (docs/RECURRING_REMINDERS_DESIGN.md) ──
	const repeat = $derived(note ? repeatOf(note) : null);
	const repeatChoices: { value: NoteRepeat | null; label: () => string }[] = [
		{ value: null, label: m.note_repeat_never },
		{ value: "daily", label: m.note_repeat_daily },
		{ value: "weekly", label: m.note_repeat_weekly },
	];
	/** Monday first; `day` as in Date.getDay(). 2024-01-01 was a Monday. */
	const weekdays = $derived.by(() => {
		const name = (weekday: "short" | "long", i: number) =>
			new Intl.DateTimeFormat(getCurrentLocale(), { weekday, timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + i));
		return Array.from({ length: 7 }, (_, i) => ({ day: (i + 1) % 7, short: name("short", i), long: name("long", i) }));
	});
	const whenDay = $derived(note?.when == null ? null : new Date(note.when).getDay());

	function pickRepeat(value: NoteRepeat | null) {
		const n = note;
		if (n && value !== repeat) setNoteRepeat(n.id, value);
	}
	function pickWeekday(day: number) {
		const n = note;
		if (!n || n.when == null || day === whenDay) return;
		const d = new Date(n.when);
		setNoteWhen(n.id, nextWeekdayClock(day, d.getHours(), d.getMinutes(), Date.now()));
	}

	function presetOffset(minutes: number) {
		const n = note;
		if (!n) return;
		setNoteWhen(n.id, Date.now() + minutes * 60_000);
	}
	function presetTonight() {
		const n = note;
		if (!n) return;
		const d = new Date();
		d.setHours(21, 0, 0, 0);
		if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
		setNoteWhen(n.id, d.getTime());
	}
	function presetBeforeReset() {
		const n = note;
		if (!n) return;
		// 30 minutes before the daily reset (00:00 UTC — the app's server clock).
		const reset = getNextDailyReset(new Date()).getTime() - 30 * 60_000;
		setNoteWhen(n.id, reset > Date.now() ? reset : reset + 86_400_000);
	}
	function clearTime() {
		const n = note;
		if (!n) return;
		setNoteWhen(n.id, null);
	}

	// ── Category (4.13) ──
	let categoryOpen = $state(false);
	const categoryName = $derived(
		$noteCategoriesStore.find((c) => c.key === note?.category_key)?.name ?? "",
	);
	const categoryColor = $derived<StickyColor | null>(
		$noteCategoriesStore.find((c) => c.key === note?.category_key)?.color ?? null,
	);

	function pickCategory(key: string) {
		const n = note;
		if (!n) return;
		updateNote(n.id, { category_key: key } as Partial<Note>);
		categoryOpen = false;
	}
	// Inline rather than window.prompt(): a Tauri webview can suppress native
	// dialogs, which would leave "+ New category…" looking live and doing
	// nothing. The colour comes from nextStickyColor inside addCategory.
	let newCatOpen = $state(false);
	let newCatName = $state("");
	let newCatEl: HTMLInputElement | null = $state(null);

	async function startNewCategory() {
		newCatOpen = true;
		newCatName = "";
		await tick();
		newCatEl?.focus();
	}
	function commitNewCategory() {
		const n = note;
		if (!n || !newCatName.trim()) {
			newCatOpen = false;
			return;
		}
		const cat = addCategory(newCatName);
		if (cat) updateNote(n.id, { category_key: cat.key } as Partial<Note>);
		newCatOpen = false;
		newCatName = "";
		categoryOpen = false;
	}
	function onNewCategoryKeydown(e: KeyboardEvent) {
		if (e.key === "Enter") {
			e.preventDefault();
			commitNewCategory();
		} else if (e.key === "Escape") {
			e.preventDefault();
			newCatOpen = false;
		}
	}

	// ── Header / footer ──
	const savedAgo = $derived.by(() => {
		const at = $notesLastSavedStore;
		if (!at) return null;
		const s = Math.max(0, Math.floor(($tickStore - at) / 1000));
		return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
	});

	let confirmingDelete = $state(false);
	function handleDelete() {
		const n = note;
		if (!n) return;
		if (!confirmingDelete) {
			confirmingDelete = true;
			return;
		}
		deleteNote(n.id);
		void getCurrentWindow().close();
	}

	function handleClose() {
		// The close request saves the notes (4.16, services/window-close.ts);
		// flush the field drafts into the store first so it has something to
		// write.
		if (flushTimer) {
			clearTimeout(flushTimer);
			flushTimer = null;
		}
		clearPendingSave(DRAFTS_KEY);
		flushFields();
		void getCurrentWindow().close();
	}

	function startDrag(e: MouseEvent) {
		if (e.button === 0 && !(e.target as HTMLElement).closest("button, input, textarea")) {
			void getCurrentWindow().startDragging();
		}
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="editor modern-gold" role="region" aria-label={m.note_editor_title()}>
	<!-- Header. There also without a note (deleted, but the window is held open
	     because that is not saved), so the window always has its ✕. -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="ed-head" onmousedown={startDrag}>
		<span class="drag-dots" aria-hidden="true">
			{#each Array(6) as _}<span class="dot"></span>{/each}
		</span>
		<span class="ed-title">{m.note_editor_title()}</span>
		{#if note}
			<span class="ed-stamp">{m.note_edited_ago({ ago: ageOf(note.updated, $tickStore) })}</span>
			<button
				type="button"
				class="head-btn {note.pinned ? 'head-btn-on' : ''}"
				onclick={() => togglePinNote(note.id)}
				aria-label={note.pinned ? m.scratchpad_unpin() : m.scratchpad_pin()}
				title={note.pinned ? m.scratchpad_unpin() : m.scratchpad_pin()}
				aria-pressed={note.pinned}
			>{note.pinned ? "✦" : "✧"}</button>
		{/if}
		<button
			type="button"
			class="head-btn"
			onclick={handleClose}
			title={m.chrome_titlebar_close_title()}
			aria-label={m.chrome_titlebar_close_title()}
		>✕</button>
	</div>

	<NotesUnsavedBar />

	{#if note}
		<!-- Title -->
		<input
			bind:this={titleEl}
			bind:value={titleDraft}
			oninput={scheduleFieldFlush}
			onblur={flushFields}
			maxlength={MAX_TITLE_LEN}
			class="ed-title-input"
			aria-label={m.note_title_placeholder()} placeholder={m.note_title_placeholder()}
		/>

		<!-- Meta row -->
		<div class="ed-meta">
			<div class="cat-wrap">
				<button type="button" class="meta-chip" onclick={() => (categoryOpen = !categoryOpen)} aria-expanded={categoryOpen}>
					{#if categoryColor}
						<span class="cat-dot" style="background:{STICKY_COLORS[categoryColor].fg}"></span>
					{/if}
					<span>{categoryName || m.note_add_category()}</span>
				</button>
				{#if categoryOpen}
					<div class="cat-menu">
						{#each $noteCategoriesStore as cat (cat.key)}
							<button
								type="button"
								class="cat-opt {cat.key === note.category_key ? 'cat-opt-on' : ''}"
								onclick={() => pickCategory(cat.key)}
							>
								<span class="cat-dot" style="background:{STICKY_COLORS[cat.color].fg}"></span>
								<span>{cat.name}</span>
							</button>
						{/each}
						{#if newCatOpen}
							<div class="cat-opt cat-opt-new">
								<input
									bind:this={newCatEl}
									bind:value={newCatName}
									onkeydown={onNewCategoryKeydown}
									onblur={commitNewCategory}
									class="new-cat-input"
									aria-label={m.note_new_category_prompt()} placeholder={m.note_new_category_prompt()}
								/>
							</div>
						{:else}
							<button type="button" class="cat-opt cat-opt-new" onclick={() => void startNewCategory()}>
								{m.note_new_category()}
							</button>
						{/if}
					</div>
				{/if}
			</div>

			<span class="tag-chip">
				<span class="tag-hash">#</span>
				<input
					bind:value={tagDraft}
					oninput={scheduleFieldFlush}
					onblur={flushFields}
					class="tag-input"
					aria-label={m.note_tag_placeholder()} placeholder={m.note_tag_placeholder()}
					style="width:{Math.min(Math.max(tagDraft.length, 4), 14)}ch"
				/>
			</span>

			<span class="ed-saved">{savedAgo ? `${m.note_saved()} ${savedAgo}` : ""}</span>
		</div>

		<!-- Content -->
		<div class="ed-body">
			<textarea
				bind:this={bodyEl}
				bind:value={bodyDraft}
				oninput={onBodyInput}
				onblur={flushFields}
				maxlength={MAX_BODY_LEN}
				rows="2"
				class="ed-body-input"
				aria-label={m.note_body_placeholder()} placeholder={m.note_body_placeholder()}
			></textarea>

			{#each orderedSections as section (section)}
				{#if section === "checklist"}
					<section class="ed-section">
						<div class="sec-head">
							<span class="sec-eyebrow">{m.note_section_checklist()}</span>
							{#if confirmingRemoveSection === "checklist"}
								<span class="confirm-text">{removeItemsText(itemCount)}</span>
								<button type="button" class="confirm-yes" onclick={() => removeSection("checklist")}>{m.note_remove_confirm_yes()}</button>
								<button type="button" class="confirm-no" onclick={() => (confirmingRemoveSection = null)}>{m.note_remove_confirm_no()}</button>
							{:else}
								<span class="sec-count">{doneCount} / {itemCount}</span>
								<button
									type="button"
									class="sec-x"
									onclick={() => requestRemoveSection("checklist")}
									title={m.note_remove_section()}
									aria-label={m.note_remove_section()}
								>✕</button>
							{/if}
						</div>

						<div class="items">
							{#each note.items ?? [] as item, idx (idx)}
								<!-- svelte-ignore a11y_no_static_element_interactions -->
								<div
									class="item-row {dragIndex === idx ? 'item-dragging' : ''}"
									ondragover={(e) => onItemDragOver(e, idx)}
									ondrop={() => onItemDrop(idx)}
								>
									<span
										class="item-handle"
										draggable="true"
										ondragstart={() => onItemDragStart(idx)}
										ondragend={() => (dragIndex = null)}
										role="button"
										tabindex="-1"
										aria-label={m.note_item_reorder()}
									>⠿</span>
									<button
										type="button"
										class="box {item.d ? 'box-done' : ''}"
										onclick={() => toggleTodoItem(note.id, idx)}
										aria-label={item.t || m.note_item_placeholder()}
										aria-pressed={item.d}
									>{item.d ? "✓" : ""}</button>
									<input
										bind:this={itemEls[idx]}
										value={item.t}
										oninput={(e) => setTodoItemText(note.id, idx, (e.target as HTMLInputElement).value)}
										onkeydown={(e) => onItemKeydown(e, idx)}
										class="item-input {item.d ? 'item-struck' : ''}"
										aria-label={m.note_item_placeholder()} placeholder={m.note_item_placeholder()}
									/>
									<button
										type="button"
										class="item-x"
										onclick={() => removeTodoItem(note.id, idx)}
										title={m.note_item_remove()}
										aria-label={m.note_item_remove()}
									>✕</button>
								</div>
							{/each}

							{#if atItemCap}
								<!-- 4.8 — the add affordance is replaced, not just disabled, so
								     nobody is left pressing Enter into nothing. -->
								<div class="items-max">{m.note_items_max({ max: MAX_TODO_ITEMS })}</div>
							{:else}
								<button type="button" class="item-add" onclick={() => addItemAtEnd()}>
									{m.note_item_placeholder()}
								</button>
							{/if}
						</div>
					</section>
				{:else}
					<section class="ed-section">
						<div class="sec-head">
							<span class="sec-eyebrow">{m.note_section_reminder()}</span>
							{#if confirmingRemoveSection === "reminder"}
								<span class="confirm-text">{m.note_delete_confirm()}</span>
								<button type="button" class="confirm-yes" onclick={() => removeSection("reminder")}>{m.note_remove_confirm_yes()}</button>
								<button type="button" class="confirm-no" onclick={() => (confirmingRemoveSection = null)}>{m.note_remove_confirm_no()}</button>
							{:else}
								{#if chip}
									<span class="pill {chip.overdue ? 'pill-overdue' : 'pill-due'}">{#if repeatOf(note)}<svg class="pill-repeat" role="img" aria-label={repeatOf(note) === "daily" ? m.note_repeat_daily() : m.note_repeat_weekly()} width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5V5a2 2 0 0 1 2-2h6M8 1l2 2-2 2M10 6.5V7a2 2 0 0 1-2 2H2M4 11 2 9l2-2" /></svg>{/if}{chip.text}</span>
								{:else}
									<span class="sec-count">{m.note_time_unset()}</span>
								{/if}
								<button
									type="button"
									class="sec-x"
									onclick={() => requestRemoveSection("reminder")}
									title={m.note_remove_section()}
									aria-label={m.note_remove_section()}
								>✕</button>
							{/if}
						</div>

						<div class="time-row">
							<input
								type="time"
								value={timeFieldValue}
								oninput={onTimeInput}
								class="time-input"
								aria-label={m.note_time_label()}
							/>
							<span class="day-label">{dayLabel}</span>
						</div>
						<div class="preset-row">
							<button type="button" class="preset" onclick={() => presetOffset(15)}>{m.note_time_preset_15m()}</button>
							<button type="button" class="preset" onclick={() => presetOffset(60)}>{m.note_time_preset_1h()}</button>
							<button type="button" class="preset" onclick={presetTonight}>{m.note_time_preset_tonight()}</button>
							<button type="button" class="preset" onclick={presetBeforeReset}>{m.note_time_preset_reset()}</button>
							<button type="button" class="preset preset-clear" onclick={clearTime}>{m.note_time_clear()}</button>
						</div>
						<div class="preset-row repeat-row" role="group" aria-label={m.note_repeat_label()}>
							<span class="day-label" aria-hidden="true">{m.note_repeat_label()}</span>
							{#each repeatChoices as choice (choice.value)}
								<button type="button" class="preset" class:preset-on={repeat === choice.value} aria-pressed={repeat === choice.value} onclick={() => pickRepeat(choice.value)}>{choice.label()}</button>
							{/each}
						</div>
						{#if repeat === "weekly" && whenDay !== null}
							<div class="preset-row" role="group" aria-label={m.note_repeat_weekday()}>
								{#each weekdays as wd (wd.day)}
									<button type="button" class="preset" class:preset-on={whenDay === wd.day} aria-pressed={whenDay === wd.day} aria-label={wd.long} onclick={() => pickWeekday(wd.day)}>{wd.short}</button>
								{/each}
							</div>
						{/if}
					</section>
				{/if}
			{/each}
		</div>

		<!-- ADD row — never hides (4.17) -->
		<div class="ed-add">
			<span class="add-label">{m.note_add_label()}</span>
			{#if hasChecklist && hasReminder}
				<span class="add-nothing">{m.note_add_nothing_left()}</span>
			{:else}
				{#if !hasChecklist}
					<button type="button" class="add-chip" onclick={handleAddChecklist}>{m.note_add_checklist()}</button>
				{/if}
				{#if !hasReminder}
					<button type="button" class="add-chip" onclick={handleAddReminder}>{m.note_add_reminder()}</button>
				{/if}
			{/if}
			{#if confirmingDelete}
				<span class="confirm-text del-confirm">{m.note_delete_confirm()}</span>
				<button type="button" class="confirm-no" onclick={() => (confirmingDelete = false)}>{m.note_remove_confirm_no()}</button>
			{/if}
			<button
				type="button"
				class="del-btn {confirmingDelete ? 'del-btn-armed' : ''}"
				onclick={handleDelete}
				title={m.scratchpad_delete()}
				aria-label={m.scratchpad_delete()}
			>✕</button>
		</div>
	{/if}
</div>

<style>
	.editor {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--card-bg);
		border: 1px solid var(--gold-line);
		border-radius: 14px;
		color: var(--ink);
	}

	/* ── Header ── */
	.ed-head {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 11px 13px;
		background: var(--gold-header);
		color: var(--gold-heading);
		--focus-ring: var(--gold-heading);
		border-bottom: 1px solid var(--gold-trim);
		flex: none;
		cursor: move;
		user-select: none;
	}
	.drag-dots {
		display: grid;
		grid-template-columns: 2px 2px;
		gap: 3px;
	}
	.dot {
		width: 2px;
		height: 2px;
		background: var(--gold-trim);
		border-radius: 50%;
	}
	.ed-title {
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		flex: 1;
	}
	.ed-stamp {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--gold-caption);
	}
	.head-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--gold-heading);
		flex: none;
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		cursor: pointer;
	}
	.head-btn:hover { background: #ffffff20; }
	.head-btn-on { background: var(--gold-action); color: var(--gold-action-ink); }
	.head-btn-on:hover { background: var(--gold-action); filter: brightness(1.1); }

	/* ── Title ── */
	.ed-title-input {
		flex: none;
		margin: 0;
		padding: 13px 14px 6px;
		border: none;
		outline: none;
		background: transparent;
		font: var(--fw-title) var(--fs-title)/var(--lh-title) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
	}
	.ed-title-input::placeholder { color: var(--ink-faint); font-weight: var(--fw-body); }

	/* ── Meta row ── */
	.ed-meta {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 0 14px 11px;
		border-bottom: 1px solid var(--hairline);
		flex: none;
	}
	.cat-wrap { position: relative; }
	.meta-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 3px 9px;
		border: none;
		border-radius: 999px;
		background: var(--chip);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		cursor: pointer;
	}
	.meta-chip:hover { filter: brightness(0.96); }
	.cat-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		flex: none;
	}
	.cat-menu {
		position: absolute;
		top: calc(100% + 5px);
		left: 0;
		z-index: 10;
		min-width: 150px;
		max-height: 220px;
		overflow-y: auto;
		padding: 4px;
		background: var(--card-bg);
		border: 1px solid var(--card-border);
		border-radius: 9px;
		box-shadow: var(--shadow-float);
	}
	.cat-opt {
		display: flex;
		align-items: center;
		gap: 7px;
		width: 100%;
		padding: 5px 8px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.cat-opt:hover { background: var(--gold-wash); }
	.cat-opt-on, .cat-opt-on:hover { background: var(--gold-selected); color: var(--gold-ink); font-weight: var(--fw-title); }
	.cat-opt-new {
		color: var(--teal);
		border-top: 1px solid var(--hairline);
		margin-top: 4px;
		padding-top: 7px;
		border-radius: 0 0 6px 6px;
	}
	.new-cat-input {
		width: 100%;
		border: none;
		outline: none;
		background: transparent;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
	}

	.tag-chip {
		display: inline-flex;
		align-items: center;
		gap: 1px;
		padding: 3px 9px;
		border-radius: 999px;
		background: var(--chip);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
	}
	.tag-hash { color: var(--ink-faint); }
	.tag-input {
		border: none;
		outline: none;
		background: transparent;
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		min-width: 4ch;
	}
	.ed-saved {
		margin-left: auto;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-faint);
	}

	/* ── Content ── */
	.ed-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 12px 14px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.ed-body-input {
		width: 100%;
		resize: none;
		border: none;
		outline: none;
		background: transparent;
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		line-height: 1.5;
		color: var(--ink);
		overflow: hidden;
	}
	.ed-body-input::placeholder { color: var(--ink-faint); }

	.ed-section {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 12px;
		border-top: 1px solid var(--hairline);
	}
	.sec-head {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	.sec-eyebrow {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		color: var(--eyebrow-ink);
		flex: 1;
	}
	.sec-count {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Mono', monospace;
		color: var(--ink-faint);
	}
	.sec-x,
	.item-x {
		width: 16px;
		height: 16px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--ink-faint);
		font-size: var(--fs-meta); line-height: var(--lh-meta);
		cursor: pointer;
		flex: none;
	}
	.sec-x:hover,
	.item-x:hover { color: var(--ink); background: var(--chip); }

	.confirm-text {
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--rust-deep);
		flex: 1;
	}
	.confirm-yes,
	.confirm-no {
		border: none;
		background: transparent;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		cursor: pointer;
		padding: 2px 6px;
		border-radius: 6px;
	}
	.confirm-yes { color: var(--rust-ink); }
	.confirm-yes:hover { background: var(--rust-tint); }
	.confirm-no { color: var(--ink-muted); }
	.confirm-no:hover { background: var(--chip); }

	/* ── Checklist ── */
	.items {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.item-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.item-dragging { opacity: 0.45; }
	.item-handle {
		color: var(--note-grip, #c8c2b6);
		font-size: var(--fs-body);
		cursor: grab;
		flex: none;
		line-height: 1;
	}
	.item-handle:active { cursor: grabbing; }
	.box {
		width: 14px;
		height: 14px;
		flex: none;
		padding: 0;
		border: 1.5px solid var(--note-check-border, #c2bcb0);
		border-radius: 4px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: transparent;
		color: hsl(var(--primary-foreground));
		font-size: var(--fs-body); line-height: var(--lh-body);
		cursor: pointer;
	}
	.box-done {
		background: var(--teal);
		border-color: var(--teal);
	}
	.item-input {
		flex: 1;
		min-width: 0;
		border: none;
		outline: none;
		background: transparent;
		font: var(--fw-body) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink);
	}
	.item-input::placeholder { color: var(--ink-faint); }
	.item-struck {
		color: var(--ink-faint);
		text-decoration: line-through;
	}
	.item-x { opacity: 0; transition: opacity 0.15s; }
	.item-row:is(:hover, :focus-within) .item-x { opacity: 1; }
	.item-add {
		align-self: flex-start;
		margin-left: 22px;
		border: none;
		background: transparent;
		padding: 2px 0;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink-faint);
		cursor: pointer;
	}
	.item-add:hover { color: var(--teal); }
	.items-max {
		margin-left: 22px;
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink-faint);
	}

	/* ── Reminder ── */
	.time-row {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.time-input {
		padding: 4px 8px;
		border: 1px solid var(--card-border);
		border-radius: 7px;
		background: var(--card-bg);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Mono', monospace;
		color: var(--ink);
	}
	.time-input:focus { outline: none; border-color: var(--teal); }
	.day-label {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink-muted);
	}
	.preset-row {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.preset {
		padding: 3px 9px;
		border: none;
		border-radius: 999px;
		background: var(--chip);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		cursor: pointer;
	}
	.preset-clear { color: var(--ink-faint); }
	.repeat-row { align-items: center; }
	.preset-on { background: var(--gold-selected); color: var(--gold-ink); box-shadow: inset 0 0 0 1px var(--gold-line); }

	.pill {
		padding: 2px 8px;
		border-radius: 999px;
		font: var(--fw-title) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		white-space: nowrap;
	}
	.pill-repeat { display: inline-block; vertical-align: -1px; margin-right: 4px; }
	.pill-due { background: var(--teal-tint); color: var(--teal); }
	.pill-overdue {
		background: var(--rust-tint);
		color: var(--rust-ink);
		border: 1px solid var(--rust-tint-border);
	}

	/* ── ADD row ── */
	.ed-add {
		flex: none;
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 10px 14px;
		border-top: 1px solid var(--hairline);
		background: var(--row);
	}
	.add-label {
		font: var(--fw-title) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		letter-spacing: var(--ls-eyebrow);
		color: var(--eyebrow-ink);
	}
	.add-chip {
		padding: 3px 10px;
		border: 1px solid var(--card-border);
		border-radius: 999px;
		background: var(--card-bg);
		font: var(--fw-body) var(--fs-body)/var(--lh-body) 'IBM Plex Sans', sans-serif;
		color: var(--ink-mid);
		cursor: pointer;
	}
	.add-chip:hover { border-color: var(--gold-ink); }
	.add-nothing {
		font: var(--fw-meta) var(--fs-meta)/var(--lh-meta) 'IBM Plex Sans', sans-serif;
		color: var(--ink-faint);
	}
	.del-confirm { flex: none; }
	.del-btn {
		margin-left: auto;
		width: 20px;
		height: 20px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--rust-ink);
		font-size: var(--fs-body); line-height: var(--lh-body);
		cursor: pointer;
		flex: none;
	}
	.del-btn:hover { background: var(--rust-tint); }
	.del-btn-armed, .del-btn-armed:hover { background: hsl(var(--destructive)); color: hsl(var(--destructive-foreground)); }

	.ed-title-input:focus { box-shadow: inset 3px 0 var(--gold-ink); }
	.ed-body-input:focus { box-shadow: -3px 0 var(--gold-ink); }
	.ed-body-input { flex-shrink: 0; }
	.ed-meta, .ed-add, .sec-head, .time-row { flex-wrap: wrap; row-gap: 4px; }
	.ed-meta, .ed-add, .ed-section, .cat-menu { border-color: var(--gold-line); }
	.cat-wrap, .tag-chip { min-width: 0; max-width: 100%; }
	.meta-chip { max-width: 100%; }
	.meta-chip span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.meta-chip[aria-expanded="true"], .preset:hover, .add-chip:hover {
		background: var(--gold-selected);
		color: var(--gold-ink);
		box-shadow: inset 0 0 0 1px var(--gold-line);
	}
	.cat-menu { width: min(230px, calc(100vw - 32px)); max-height: min(220px, 42vh); }
	.editor:has(:global(.unsaved)) .cat-menu { max-height: min(140px, 22vh); }
	.cat-opt, .confirm-text { overflow-wrap: anywhere; }
	.new-cat-input { min-width: 0; }
	.tag-chip:focus-within, .cat-opt:focus-within, .item-row:focus-within { box-shadow: inset 0 -2px var(--gold-ink); }
	.sec-eyebrow, .add-label, .item-add { color: var(--gold-ink); }
	.confirm-yes { background: var(--rust-tint); }
	.confirm-yes:hover { box-shadow: inset 0 0 0 1px var(--rust-ink); }
	.del-confirm { flex-shrink: 1; }
	.ed-saved, .ed-stamp, .sec-count { font-variant-numeric: tabular-nums; }
</style>
