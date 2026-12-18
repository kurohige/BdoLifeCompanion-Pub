/** setTradeQty: the - and + on a ledger row. `invoke` is mocked; no real data is touched. */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { addTrade, setTradeQty, currentRouteStore } from "./bartering-routes";
import { flushPendingSaves, discardPendingSaves } from "$lib/services/pending-saves";

const add = (qty: number) =>
	addTrade({ nodeId: "n", receiveName: "Thing", receiveTier: 2, qty, silverPerUnit: 100 });

beforeEach(() => {
	invoke.mockReset();
	invoke.mockResolvedValue(undefined);
	discardPendingSaves();
	currentRouteStore.set(null);
});

describe("setTradeQty", () => {
	it("changes only that trade's amount and saves the route", async () => {
		add(3);
		add(5);
		const [a, b] = get(currentRouteStore)!.trades;
		invoke.mockClear();
		setTradeQty(a.id, 4);
		const after = get(currentRouteStore)!.trades;
		expect(after[0].qty).toBe(4);
		expect(after[1].qty).toBe(5);
		expect(after[0].silverPerUnit).toBe(100);
		expect(after[1].id).toBe(b.id);
		await flushPendingSaves();
		expect(invoke).toHaveBeenCalledWith("save_barter_route_current", expect.anything());
	});

	it("never goes below 1 and keeps whole numbers", () => {
		add(2);
		const id = get(currentRouteStore)!.trades[0].id;
		setTradeQty(id, 0);
		expect(get(currentRouteStore)!.trades[0].qty).toBe(1);
		setTradeQty(id, -4);
		expect(get(currentRouteStore)!.trades[0].qty).toBe(1);
		setTradeQty(id, 7.9);
		expect(get(currentRouteStore)!.trades[0].qty).toBe(7);
	});

	it("ignores an unknown trade and an empty route", async () => {
		setTradeQty("nope", 3);
		expect(get(currentRouteStore)).toBeNull();
		add(2);
		invoke.mockClear();
		discardPendingSaves();
		setTradeQty("nope", 3);
		await flushPendingSaves();
		expect(invoke).not.toHaveBeenCalled();
		expect(get(currentRouteStore)!.trades[0].qty).toBe(2);
	});
});
