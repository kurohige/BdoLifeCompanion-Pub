import { describe, it, expect, beforeEach, vi } from "vitest";
import { applyFontSettings, FONT_FAMILIES } from "./font-settings";

// No jsdom in this project: a minimal body stand-in is all the helper touches.
function stubBody() {
	const classes = new Set<string>();
	const vars = new Map<string, string>();
	const body = {
		classList: {
			toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
			contains: (c: string) => classes.has(c),
		},
		style: { setProperty: (k: string, v: string) => vars.set(k, v), getPropertyValue: (k: string) => vars.get(k) },
	};
	vi.stubGlobal("document", { body });
	return body;
}

describe("applyFontSettings", () => {
	let body: ReturnType<typeof stubBody>;
	beforeEach(() => {
		body = stubBody();
	});

	it("toggles the app-bold class", () => {
		applyFontSettings("system", true);
		expect(body.classList.contains("app-bold")).toBe(true);
		applyFontSettings("system", false);
		expect(body.classList.contains("app-bold")).toBe(false);
	});

	it("sets the font family variable", () => {
		applyFontSettings("serif", false);
		expect(body.style.getPropertyValue("--app-font-family")).toBe(FONT_FAMILIES.serif);
	});
});
