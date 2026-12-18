/**
 * Arm-to-confirm for a row delete: the first press arms the row, a second press on
 * the same row within `ms` confirms, and it disarms by itself after `ms`. Same
 * behaviour as the Planner delete (3 s). Pure and framework-free: the component keeps
 * a `$state` copy of the armed id through `onChange`.
 */
export interface ArmConfirm {
	/** True when this press confirmed (the caller deletes now); false when it only armed. */
	press(id: string): boolean;
	/** Cancel any armed row (blur, leaving the screen). */
	disarm(): void;
	/** The row that is armed now, or null. */
	readonly armed: string | null;
}

export function createArmConfirm(onChange: (armed: string | null) => void, ms = 3000): ArmConfirm {
	let armed: string | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;

	function set(next: string | null) {
		armed = next;
		onChange(next);
	}
	function clearTimer() {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
	}

	return {
		press(id) {
			if (armed === id) {
				clearTimer();
				set(null);
				return true;
			}
			clearTimer();
			set(id);
			timer = setTimeout(() => {
				timer = null;
				if (armed === id) set(null);
			}, ms);
			return false;
		},
		disarm() {
			clearTimer();
			if (armed !== null) set(null);
		},
		get armed() {
			return armed;
		},
	};
}
