/**
 * Save guard for a file that failed to load.
 *
 * A store whose load threw falls back to an empty or seeded state. If a later
 * edit then auto-saves, that fallback overwrites the file that could not be
 * read. A store calls `blockSaves(key)` in its load catch and checks
 * `savesBlocked(key)` before writing; a clean load calls `allowSaves(key)`.
 */

const blocked = new Set<string>();

export function blockSaves(key: string): void {
	blocked.add(key);
}

export function allowSaves(key: string): void {
	blocked.delete(key);
}

export function savesBlocked(key: string): boolean {
	return blocked.has(key);
}
