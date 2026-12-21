import { describe, it, expect } from "vitest";
import {
	createSyncState,
	markLoaded,
	markDirty,
	beginSave,
	endSave,
	applyRemote,
	hasPending,
	endSaveKeyed,
	isRejection,
	splitPatch,
	type SettingsRecord,
} from "./settings-sync";

function loaded(rev = 0) {
	const s = createSyncState();
	markLoaded(s, rev);
	return s;
}

describe("settings-sync: what a window saves", () => {
	it("saves only the keys it changed, never the rest of its snapshot", () => {
		const s = loaded();
		const local: SettingsRecord = { font_size: "large", ui_scale: 100, note_editing_id: null };
		markDirty(s, "font_size");
		expect(beginSave(s, local)).toEqual({ font_size: "large" });
	});

	it("does nothing when nothing changed", () => {
		const s = loaded();
		expect(beginSave(s, { a: 1 })).toBeNull();
		expect(hasPending(s)).toBe(false);
	});

	it("does not save before the initial load", () => {
		const s = createSyncState();
		markDirty(s, "a");
		expect(beginSave(s, { a: 1 })).toBeNull();
		markLoaded(s, 3);
		expect(beginSave(s, { a: 1 })).toEqual({ a: 1 });
	});

	it("runs one save at a time; keys changed meanwhile wait for the next", () => {
		const s = loaded();
		markDirty(s, "a");
		expect(beginSave(s, { a: 1, b: 2 })).toEqual({ a: 1 });
		markDirty(s, "b");
		expect(beginSave(s, { a: 1, b: 2 })).toBeNull();
		endSave(s, 1);
		expect(beginSave(s, { a: 1, b: 2 })).toEqual({ b: 2 });
	});

	it("a failed save puts its keys back to dirty", () => {
		const s = loaded();
		markDirty(s, "a");
		beginSave(s, { a: 1 });
		endSave(s, null);
		expect(hasPending(s)).toBe(true);
		expect(beginSave(s, { a: 1 })).toEqual({ a: 1 });
	});
});

describe("settings-sync: what a window receives", () => {
	it("accepts a remote theme while saving another key and ignores stale theme events", () => {
		const s = loaded(2);
		const local = { theme: "parchment", font_bold: true };
		markDirty(s, "font_bold");
		expect(beginSave(s, local)).toEqual({ font_bold: true });
		const remote = { revision: 4, patch: { theme: "system" } };
		expect(applyRemote(s, local, remote).changed).toBe(false);
		const held = endSave(s, 5);
		expect(held).toEqual([remote]);
		const { next } = applyRemote(s, local, held[0]);
		expect(next).toEqual({ theme: "system", font_bold: true });
		const stale = applyRemote(s, next, { revision: 3, patch: { theme: "dark" } });
		expect(stale.changed).toBe(false);
		expect(beginSave(s, stale.next)).toBeNull();
	});

	it("applies a newer remote change and marks nothing dirty (no save loop)", () => {
		const s = loaded(0);
		const { next, changed } = applyRemote(s, { note_editing_id: "A" }, { revision: 1, patch: { note_editing_id: "B" } });
		expect(changed).toBe(true);
		expect(next.note_editing_id).toBe("B");
		expect(beginSave(s, next)).toBeNull();
		expect(hasPending(s)).toBe(false);
	});

	it("does not mutate the current object", () => {
		const s = loaded(0);
		const current = { a: 1 };
		applyRemote(s, current, { revision: 1, patch: { a: 2 } });
		expect(current.a).toBe(1);
	});

	it("ignores a change the loaded file already reflected", () => {
		const s = loaded(5);
		const { changed } = applyRemote(s, { a: 1 }, { revision: 5, patch: { a: 2 } });
		expect(changed).toBe(false);
	});

	it("keeps a key changed here and not saved yet; our later save wins everywhere", () => {
		const s = loaded(0);
		markDirty(s, "font_size");
		const { next, changed } = applyRemote(
			s,
			{ font_size: "large", ui_scale: 100 },
			{ revision: 1, patch: { font_size: "small", ui_scale: 125 } },
		);
		expect(changed).toBe(true);
		expect(next).toEqual({ font_size: "large", ui_scale: 125 });
		expect(beginSave(s, next)).toEqual({ font_size: "large" });
	});

	it("holds remote changes during a save and replays them against its revision", () => {
		const s = loaded(0);
		markDirty(s, "a");
		const local = { a: "mine", b: 0 };
		beginSave(s, local);
		// Arrives while our save is in flight: held.
		const older = { revision: 1, patch: { a: "theirs-older", b: 1 } };
		const newer = { revision: 3, patch: { a: "theirs-newer" } };
		expect(applyRemote(s, local, older).changed).toBe(false);
		expect(applyRemote(s, local, newer).changed).toBe(false);
		// Our save landed at revision 2.
		const held = endSave(s, 2);
		expect(held).toHaveLength(2);
		let cur: SettingsRecord = local;
		for (const c of held) cur = applyRemote(s, cur, c).next;
		// Revision 1 lost to ours for `a` but still brings `b`; revision 3 beats ours.
		expect(cur).toEqual({ a: "theirs-newer", b: 1 });
	});

	it("holds changes that arrive before the initial load and drops the stale ones", () => {
		const s = createSyncState();
		applyRemote(s, {}, { revision: 1, patch: { a: 1 } });
		applyRemote(s, {}, { revision: 4, patch: { b: 2 } });
		const held = markLoaded(s, 2);
		let cur: SettingsRecord = { a: 0, b: 0 };
		for (const c of held) cur = applyRemote(s, cur, c).next;
		expect(cur).toEqual({ a: 0, b: 2 });
	});

	it("out-of-order delivery cannot roll a key back", () => {
		const s = loaded(0);
		let cur: SettingsRecord = { a: 0 };
		cur = applyRemote(s, cur, { revision: 4, patch: { a: 4 } }).next;
		cur = applyRemote(s, cur, { revision: 3, patch: { a: 3 } }).next;
		expect(cur.a).toBe(4);
	});

	it("an applied null clears a field (editor closed elsewhere)", () => {
		const s = loaded(0);
		const { next } = applyRemote(s, { note_editing_id: "A" }, { revision: 1, patch: { note_editing_id: null } });
		expect(next.note_editing_id).toBeNull();
	});
});

describe("settings-sync: a patch Rust rejects", () => {
	it("recognises a rejection but not a disk failure", () => {
		expect(isRejection("Invalid settings patch: invalid type")).toBe(true);
		expect(isRejection(new Error("Settings patch must be a JSON object"))).toBe(true);
		expect(isRejection("Failed to write settings: disk full")).toBe(false);
	});

	it("splits a patch into one single-key patch per key", () => {
		expect(splitPatch({ a: 1, b: 2 })).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it("drops a rejected key, reverts it to the last saved value and keeps the others saved", () => {
		const s = createSyncState();
		markLoaded(s, 4, { ui_scale: 100, font_size: "default" });
		markDirty(s, "ui_scale");
		markDirty(s, "font_size");
		beginSave(s, { ui_scale: "bad", font_size: "large" });
		const r = endSaveKeyed(s, { ui_scale: "rejected", font_size: 7 });
		expect(r.rejected).toEqual(["ui_scale"]);
		expect(r.revert).toEqual({ ui_scale: 100 });
		expect(s.dirty.size).toBe(0);
		expect(s.saved.font_size).toBe("large");
		expect(s.keyRev.get("font_size")).toBe(7);
		expect(hasPending(s)).toBe(false);
	});

	it("puts a transiently failed key back to dirty, not dropped", () => {
		const s = createSyncState();
		markLoaded(s, 0, { a: 1 });
		markDirty(s, "a");
		beginSave(s, { a: 2 });
		const r = endSaveKeyed(s, { a: "failed" });
		expect(r.rejected).toEqual([]);
		expect(s.dirty.has("a")).toBe(true);
	});

	it("has no revert value for a key the state never saw, and replays held remotes", () => {
		const s = createSyncState();
		markLoaded(s, 0);
		markDirty(s, "x");
		beginSave(s, { x: 1 });
		applyRemote(s, {}, { revision: 3, patch: { y: 9 } });
		const r = endSaveKeyed(s, { x: "rejected" });
		expect(r.revert).toEqual({});
		expect(r.held).toHaveLength(1);
	});
});
