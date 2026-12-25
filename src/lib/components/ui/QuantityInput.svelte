<script lang="ts">
	/**
	 * Whole-number input with thousands separators while idle (12,000 in English,
	 * 12.000 in Spanish) and plain digits while focused. The caller only ever sees
	 * digit strings; separators never reach a store or a save. Pasting "12,000" or
	 * "12.000" is read as 12000.
	 *
	 * - oninput: plain digits ("" when emptied), fired on every edit. Leading zeros
	 *   typed meanwhile stay on screen (00, then 5 in front = 500); the caller never sees them.
	 * - oncommit: plain digits, fired on change (blur / Enter), for callers that
	 *   save on commit rather than per keystroke.
	 * - fit: [minCh, maxCh] sizes the field to its text (monospace + tabular-nums
	 *   callers); omit it when the caller sets the width. It follows what is typed
	 *   (not the stored value, which only changes on commit for some callers) and
	 *   always measures the separated form, so focus and blur never change the width:
	 *   a "-" button beside the box stays under the pointer between press and release.
	 * - el: bindable reference to the <input>, for callers that move focus to it
	 *   (call focus(), await tick(), then select(): the text switches to plain digits
	 *   on focus, and a select() before that re-render is lost).
	 */
	import { tick, onDestroy } from "svelte";
	import { trackUncommittedEdit } from "$lib/services/uncommitted-edit";
	import { getCurrentLocale } from "$lib/i18n/locale.svelte";
	import { groupSeparator, formatQuantity, keepTypedText, sanitizeQuantityText } from "$lib/utils/quantity-format";
	import type { HTMLInputAttributes } from "svelte/elements";

	interface Props extends Omit<HTMLInputAttributes, "value" | "oninput" | "type" | "onchange"> {
		value: number | string;
		/** For recorded yields, reject non-integers instead of truncating or clamping them. */
		strictDigits?: boolean;
		oninput?: (digits: string) => void;
		oncommit?: (digits: string) => void;
		fit?: [number, number];
		el?: HTMLInputElement | null;
	}

	let { value, strictDigits = false, oninput, oncommit, fit, el = $bindable(null), style, onfocus, onblur, ...rest }: Props = $props();

	function inputText(text: string) {
		if (!strictDigits) return keepTypedText(text);
		const shown = /^\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? text : "";
		return { shown, clean: shown.replace(/^0+(?=\d)/, "") };
	}

	function committed(text: string) {
		return strictDigits ? inputText(text).clean : sanitizeQuantityText(text);
	}

	function formatted(raw: number | string) {
		const locale = getCurrentLocale();
		return strictDigits
			? String(raw).replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator(locale))
			: formatQuantity(raw, locale);
	}

	let focused = $state(false);
	// Alt+F4 fires no blur: while text is typed and not committed, the exit flush commits it.
	const draft = trackUncommittedEdit(
		() => el?.value ?? "",
		(text) => oncommit?.(committed(text)),
	);
	onDestroy(() => draft.settled());
	// The text of the last edit, shown as typed ("00" in a box that held 100, so a 5
	// in front makes 500) until the box is left or the stored value changes after it
	// (the +/- buttons, a reset, another window). `held` is the stored value once that
	// edit has landed: callers may save it, ignore it until commit, or correct it.
	let edit = $state.raw<{ text: string; reported: string; held: string } | null>(null);
	const kept = $derived(edit && (String(value) === edit.held || String(value) === edit.reported) ? edit : null);
	const display = $derived(
		focused ? (kept?.text ?? String(value)) : formatted(value),
	);
	const measured = $derived(formatted(kept?.reported ?? value));
	const width = $derived(
		fit ? `width:${Math.min(Math.max(measured.length, fit[0]), fit[1])}ch;` : "",
	);
</script>

<input
	bind:this={el}
	type="text"
	inputmode="numeric"
	pattern="[0-9]*"
	autocomplete="off"
	{...rest}
	data-quantity-input
	value={display}
	style="{width}{style ?? ''}"
	onfocus={(e) => {
		focused = true;
		onfocus?.(e);
	}}
	onblur={(e) => {
		focused = false;
		draft.settled();
		// Typed text the caller rejected ("" or 0 where 1 is the floor) would stay
		// on screen when the formatted value is the same string as before, so the
		// field is redrawn from the stored value once the commit has landed.
		const el = e.currentTarget;
		queueMicrotask(() => {
			if (!focused) {
				el.value = display;
				edit = null;
			}
		});
		onblur?.(e);
	}}
	oninput={(e) => {
		const el = e.currentTarget;
		const { shown, clean } = inputText(el.value);
		if (shown !== el.value) el.value = shown;
		const mine = { text: shown, reported: clean, held: String(value) };
		edit = mine;
		if (oncommit) draft.typed();
		oninput?.(clean);
		if (edit === mine) edit = { ...mine, held: String(value) };
		// A value that comes from a list row only changes with the next render.
		const landed = edit;
		tick().then(() => {
			if (edit === landed && landed) edit = { ...landed, held: String(value) };
		});
	}}
	onchange={(e) => {
		draft.settled();
		oncommit?.(committed(e.currentTarget.value));
	}}
/>
