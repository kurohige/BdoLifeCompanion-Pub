import { expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { tickStore } from "./boss-timer";
import {
	craftingSessionDisplay, craftingSessionRate, craftingSessionStore, pauseCraftingSession,
	recordCraftInSession, resumeCraftingSession, startCraftingSession, stopCraftingSession,
} from "./crafting-session";

vi.mock("./boss-timer", async () => {
	const { writable } = await import("svelte/store");
	return { tickStore: writable(0) };
});

it("keeps a completed minute and rate when the shared tick predates resume", () => {
	vi.useFakeTimers();
	try {
		vi.setSystemTime(0);
		startCraftingSession("cooking");
		recordCraftInSession(2, 4);
		vi.setSystemTime(60_000);
		tickStore.set(60_000);
		pauseCraftingSession();
		vi.setSystemTime(60_750);
		resumeCraftingSession();
		expect(get(craftingSessionDisplay)).toBe("00:01:00");
		expect(get(craftingSessionRate)).toBe(120);
		vi.setSystemTime(60_500);
		pauseCraftingSession();
		expect(get(craftingSessionStore)?.accumulatedMs).toBe(60_000);
	} finally {
		stopCraftingSession();
		vi.useRealTimers();
	}
});
