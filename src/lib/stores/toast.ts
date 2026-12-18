/**
 * Toast notification store — manages ephemeral messages displayed to the user.
 */

import { writable, get } from "svelte/store";

export type ToastType = "success" | "error" | "info";

/** An optional button on a toast (e.g. Undo). Runs at most once. */
export interface ToastAction {
	label: string;
	run: () => void;
}

export interface Toast {
	id: string;
	message: string;
	type: ToastType;
	duration: number;
	action?: ToastAction;
}

let nextId = 0;

/** Active toasts */
export const toastStore = writable<Toast[]>([]);

/** Height in px of the toast stack on screen (0 when empty). The Settings scroll area keeps this much room at its end so a toast never traps a button at the bottom of the page. Written by ToastContainer only. */
export const toastStackHeightStore = writable(0);

interface Timer {
	handle: ReturnType<typeof setTimeout> | null;
	remaining: number;
	startedAt: number;
}
const timers = new Map<string, Timer>();

function arm(id: string, timer: Timer): void {
	timer.startedAt = Date.now();
	timer.handle = setTimeout(() => dismissToast(id), timer.remaining);
}

/** Show a toast notification. Returns its id. */
export function showToast(
	message: string,
	type: ToastType = "info",
	duration: number = 3000,
	action?: ToastAction,
): string {
	const id = `toast-${++nextId}`;
	const toast: Toast = { id, message, type, duration };
	if (action) toast.action = action;
	toastStore.update((toasts) => [...toasts, toast]);

	const timer: Timer = { handle: null, remaining: duration, startedAt: 0 };
	timers.set(id, timer);
	arm(id, timer);
	return id;
}

/** Dismiss a toast by ID */
export function dismissToast(id: string): void {
	const timer = timers.get(id);
	if (timer?.handle) clearTimeout(timer.handle);
	timers.delete(id);
	toastStore.update((toasts) => toasts.filter((t) => t.id !== id));
}

/** Stop the countdown (hover or keyboard focus on a toast with an action). */
export function pauseToast(id: string): void {
	const timer = timers.get(id);
	if (!timer || !timer.handle) return;
	clearTimeout(timer.handle);
	timer.handle = null;
	timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
}

/** Continue the countdown with the time that was left. */
export function resumeToast(id: string): void {
	const timer = timers.get(id);
	if (!timer || timer.handle) return;
	arm(id, timer);
}

/**
 * Run a toast's action: the toast is dismissed first, so a second click (even on
 * the fading-out copy) finds nothing and the action runs only once.
 */
export function runToastAction(id: string): void {
	const toast = get(toastStore).find((t) => t.id === id);
	if (!toast?.action) return;
	const { run } = toast.action;
	dismissToast(id);
	run();
}
