export type ThemePreference = "parchment" | "dark" | "system";
export type ResolvedTheme = Exclude<ThemePreference, "system">;

export function normalizeThemePreference(value: unknown): ThemePreference {
	return value === "dark" || value === "system" ? value : "parchment";
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
	return preference === "system" ? (systemDark ? "dark" : "parchment") : preference;
}

interface ThemeQuery {
	readonly matches: boolean;
	addEventListener(type: "change", listener: () => void): void;
	removeEventListener(type: "change", listener: () => void): void;
}

function browserQuery(): ThemeQuery | undefined {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
	return window.matchMedia("(prefers-color-scheme: dark)");
}

/** Mount in a secondary window before loading its settings or map snapshot. */
export function mountWindowTheme() {
	const root = document.documentElement;
	root.dataset.theme = "boot";
	const listener = createThemeListener((theme) => { root.dataset.theme = theme; });
	return {
		setPreference: listener.setPreference,
		dispose() {
			listener.dispose();
			delete root.dataset.theme;
		},
	};
}

/** One per window. Feed preferences from settings and dispose when the window unmounts. */
export function createThemeListener(
	apply: (theme: ResolvedTheme) => void,
	getQuery: () => ThemeQuery | undefined = browserQuery,
) {
	let preference: ThemePreference | undefined;
	let query: ThemeQuery | undefined;
	let disposed = false;

	function onChange() {
		if (query) apply(resolveTheme("system", query.matches));
	}

	function detach() {
		query?.removeEventListener("change", onChange);
		query = undefined;
	}

	function setPreference(next: ThemePreference) {
		if (disposed || next === preference) return;
		detach();
		preference = next;
		if (next === "system") {
			try {
				const candidate = getQuery();
				if (candidate && typeof candidate.removeEventListener === "function") {
					candidate.addEventListener("change", onChange);
					query = candidate;
				}
			} catch {
				// A WebView without usable media query support falls back to Parchment.
			}
		}
		apply(resolveTheme(next, query?.matches ?? false));
	}

	function dispose() {
		disposed = true;
		detach();
	}

	return { setPreference, dispose };
}
