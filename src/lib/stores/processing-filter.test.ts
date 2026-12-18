import { get } from "svelte/store";
import { describe, expect, it } from "vitest";
import { DEFAULT_PROCESSING_FILTER } from "$lib/services/processing-browse";
import { craftingSubTabStore, processingFilterStore } from "./ui-state";

describe("processingFilterStore", () => {
	it("starts at the defaults: all methods, Most used, gear hidden, other ways closed", () => {
		expect(get(processingFilterStore)).toEqual({ method: "all", sort: "used", showGear: false, crystalsOnly: false, otherWaysOpen: false });
	});

	it("is a copy of the defaults, so changing it never changes them", () => {
		processingFilterStore.update((f) => ({ ...f, method: "heating", showGear: true, otherWaysOpen: true }));
		expect(DEFAULT_PROCESSING_FILTER).toEqual({ method: "all", sort: "used", showGear: false, crystalsOnly: false, otherWaysOpen: false });
		processingFilterStore.set({ ...DEFAULT_PROCESSING_FILTER });
	});

	it("remembers the switch and the open list across reads (a store, not component state)", () => {
		processingFilterStore.update((f) => ({ ...f, showGear: true, otherWaysOpen: true }));
		expect(get(processingFilterStore)).toMatchObject({ showGear: true, otherWaysOpen: true });
		processingFilterStore.set({ ...DEFAULT_PROCESSING_FILTER });
	});

	it("Processing is a Crafting sub-tab", () => {
		craftingSubTabStore.set("processing");
		expect(get(craftingSubTabStore)).toBe("processing");
		craftingSubTabStore.set("cooking");
	});
});
