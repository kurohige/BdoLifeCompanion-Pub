import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));

import { craftQueueStore, setQueueQuantity, removeFromQueue } from "./craft-queue";

const batch = (quantity: number) => ({ id: "b1", recipeId: "beer", recipeName: "Beer", category: "cooking" as const, quantity });

describe("setQueueQuantity", () => {
	beforeEach(() => craftQueueStore.set([batch(100)]));

	it("sets a valid amount", () => {
		setQueueQuantity("b1", 500);
		expect(get(craftQueueStore)[0].quantity).toBe(500);
	});

	it("never removes the row for 0 or a negative amount, and keeps the last valid amount", () => {
		setQueueQuantity("b1", 0);
		expect(get(craftQueueStore)).toHaveLength(1);
		expect(get(craftQueueStore)[0].quantity).toBe(100);
		setQueueQuantity("b1", -3);
		expect(get(craftQueueStore)[0].quantity).toBe(100);
	});

	it("removeFromQueue still removes", () => {
		removeFromQueue("b1");
		expect(get(craftQueueStore)).toHaveLength(0);
	});
});
