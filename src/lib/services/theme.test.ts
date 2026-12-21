import { afterEach, describe, expect, it, vi } from "vitest";
import { createThemeListener, mountWindowTheme, normalizeThemePreference, resolveTheme, type ResolvedTheme } from "./theme";

describe("theme preference", () => {
	it.each(["parchment", "dark", "system"])("keeps %s", (value) => {
		expect(normalizeThemePreference(value)).toBe(value);
	});

	it("defaults missing, malformed and unknown settings to Parchment", () => {
		for (const value of [undefined, null, false, 1, {}, ["dark"], "Dark", "other"]) {
			expect(normalizeThemePreference(value)).toBe("parchment");
		}
	});

	it.each([true, false])("resolves all choices with systemDark=%s", (dark) => {
		expect(resolveTheme("dark", dark)).toBe("dark");
		expect(resolveTheme("parchment", dark)).toBe("parchment");
		expect(resolveTheme("system", dark)).toBe(dark ? "dark" : "parchment");
	});
});

function makeQuery() {
	const listeners = new Set<() => void>();
	return {
		matches: true,
		listeners,
		addEventListener: (_: "change", fn: () => void) => listeners.add(fn),
		removeEventListener: (_: "change", fn: () => void) => listeners.delete(fn),
		change(dark: boolean) {
			this.matches = dark;
			listeners.forEach((fn) => fn());
		},
	};
}

describe("createThemeListener", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("applies the secondary window theme to the root and releases its media listener", () => {
		const query = makeQuery();
		const root = { dataset: { theme: "" } };
		vi.stubGlobal("document", { documentElement: root });
		vi.stubGlobal("window", { matchMedia: () => query });
		const windowTheme = mountWindowTheme();
		expect(root.dataset.theme).toBe("boot");
		windowTheme.setPreference("system");
		expect(root.dataset.theme).toBe("dark");
		query.change(false);
		expect(root.dataset.theme).toBe("parchment");
		windowTheme.dispose();
		expect(query.listeners.size).toBe(0);
		expect(root.dataset.theme).toBeUndefined();
	});

	it("queries only in System, follows changes and reads the current value again on reentry", () => {
		const query = makeQuery();
		const matchMedia = vi.fn(() => query);
		vi.stubGlobal("window", { matchMedia });
		const seen: ResolvedTheme[] = [];
		const listener = createThemeListener((theme) => seen.push(theme));
		listener.setPreference("parchment");
		expect(matchMedia).not.toHaveBeenCalled();
		listener.setPreference("system");
		listener.setPreference("system");
		expect(matchMedia).toHaveBeenCalledExactlyOnceWith("(prefers-color-scheme: dark)");
		expect(query.listeners.size).toBe(1);
		query.change(false);
		listener.setPreference("dark");
		expect(query.listeners.size).toBe(0);
		query.change(true);
		listener.setPreference("parchment");
		listener.setPreference("system");
		expect(seen).toEqual(["parchment", "dark", "parchment", "dark", "parchment", "dark"]);
		listener.dispose();
	});

	it("removes its own listener and ignores further updates after teardown", () => {
		const query = makeQuery();
		const apply = vi.fn();
		const first = createThemeListener(apply, () => query);
		const second = createThemeListener(vi.fn(), () => query);
		first.setPreference("system");
		second.setPreference("system");
		first.dispose();
		first.dispose();
		expect(query.listeners.size).toBe(1);
		query.change(false);
		first.setPreference("parchment");
		expect(apply).toHaveBeenCalledExactlyOnceWith("dark");
		second.dispose();
		expect(query.listeners.size).toBe(0);
	});

	it.each([undefined, {}, { matchMedia: () => { throw new Error("unavailable"); } }])(
		"uses Parchment when media queries are unavailable (%j)",
		(browser) => {
			vi.stubGlobal("window", browser);
			const seen: ResolvedTheme[] = [];
			const listener = createThemeListener((theme) => seen.push(theme));
			listener.setPreference("system");
			listener.setPreference("dark");
			expect(seen).toEqual(["parchment", "dark"]);
			listener.dispose();
		},
	);
});
