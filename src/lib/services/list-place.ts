/**
 * Where the user was in a long result list, so coming back puts them there.
 * Pure helpers; the per-tab state lives in `craftingListPlaceStore` (stores/ui-state.ts).
 */

export interface ListPlace {
  /** Fingerprint of the result set the offset belongs to. */
  signature: string;
  scrollTop: number;
}

export type RestoreAction =
  | { kind: "offset"; scrollTop: number }
  | { kind: "index"; index: number }
  | { kind: "top" };

/** Same inputs give the same string; any differing part gives a different one. */
export function listSignature(parts: {
  search: string;
  favoritesOnly: boolean;
  craftableOnly: boolean;
  furniture?: unknown;
}): string {
  return JSON.stringify([
    parts.search,
    parts.favoritesOnly,
    parts.craftableOnly,
    parts.furniture ?? null,
  ]);
}

/**
 * Same result set as when the list closed: the saved pixel offset.
 * A different one: the selected row if it is in the list, else the top.
 */
export function restoreAction(
  saved: ListPlace | undefined,
  signature: string,
  selectedIndex: number,
): RestoreAction {
  if (saved && saved.signature === signature) {
    return { kind: "offset", scrollTop: saved.scrollTop };
  }
  return selectedIndex >= 0 ? { kind: "index", index: selectedIndex } : { kind: "top" };
}

/**
 * The row to highlight when the list opens. Opened by typing: the rows are new ones, so the first
 * (what Enter picks). Opened any other way: the selected row when it is listed, else the last one.
 */
export function openHighlight(typed: boolean, selectedIndex: number, current: number): number {
  if (typed) return 0;
  return selectedIndex >= 0 ? selectedIndex : current;
}

/**
 * The list is open on one tab with one result set. Remember both when it opens, and save THOSE when it
 * closes: the close can run after the user moved on (another sub-tab, another filter), so it must never
 * read live state.
 */
export interface OpenList {
  category: string;
  signature: string;
}

export function placeToSave(
  open: OpenList | null,
  scrollTop: number,
): { category: string; place: ListPlace } | null {
  if (!open) return null;
  return { category: open.category, place: { signature: open.signature, scrollTop } };
}
