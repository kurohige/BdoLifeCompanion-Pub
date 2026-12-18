import { describe, it, expect } from "vitest";
import { listSignature, openHighlight, restoreAction, placeToSave } from "./list-place";
import { DEFAULT_FURNITURE_FILTER } from "./furniture-filter";

const base = { search: "", favoritesOnly: false, craftableOnly: false };

describe("restoreAction", () => {
  const saved = { signature: "s", scrollTop: 420 };
  it("same signature restores the offset", () => {
    expect(restoreAction(saved, "s", 3)).toEqual({ kind: "offset", scrollTop: 420 });
    expect(restoreAction(saved, "s", -1)).toEqual({ kind: "offset", scrollTop: 420 });
  });
  it("different signature goes to the selected row or the top", () => {
    expect(restoreAction(saved, "t", 12)).toEqual({ kind: "index", index: 12 });
    expect(restoreAction(saved, "t", -1)).toEqual({ kind: "top" });
  });
  it("nothing saved", () => {
    expect(restoreAction(undefined, "s", 5)).toEqual({ kind: "index", index: 5 });
    expect(restoreAction(undefined, "s", -1)).toEqual({ kind: "top" });
  });
});

describe("listSignature", () => {
  it("is equal for equal parts", () => {
    expect(listSignature({ ...base, furniture: { ...DEFAULT_FURNITURE_FILTER } })).toBe(
      listSignature({ ...base, furniture: { ...DEFAULT_FURNITURE_FILTER } }),
    );
  });
  it("differs when any part differs", () => {
    const s = listSignature(base);
    expect(listSignature({ ...base, search: "a" })).not.toBe(s);
    expect(listSignature({ ...base, favoritesOnly: true })).not.toBe(s);
    expect(listSignature({ ...base, craftableOnly: true })).not.toBe(s);
    const f = listSignature({ ...base, furniture: { ...DEFAULT_FURNITURE_FILTER } });
    expect(f).not.toBe(s);
    expect(
      listSignature({ ...base, furniture: { ...DEFAULT_FURNITURE_FILTER, kind: "chair" } }),
    ).not.toBe(f);
  });
});

describe("placeToSave", () => {
  it("saves the signature the list opened with, under the tab it opened on", () => {
    const open = { category: "cooking", signature: "A" };
    expect(placeToSave(open, 310)).toEqual({
      category: "cooking",
      place: { signature: "A", scrollTop: 310 },
    });
  });
  it("saves nothing when no list was open", () => {
    expect(placeToSave(null, 0)).toBeNull();
  });
});

describe("openHighlight", () => {
  it("starts on the first row when typing opened the list, whatever was highlighted or selected", () => {
    expect(openHighlight(true, -1, 2)).toBe(0);
    expect(openHighlight(true, 4, 2)).toBe(0);
  });
  it("otherwise keeps the place: the selected row, else the last highlighted one", () => {
    expect(openHighlight(false, 4, 2)).toBe(4);
    expect(openHighlight(false, -1, 2)).toBe(2);
  });
});
