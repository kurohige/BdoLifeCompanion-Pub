import { describe, expect, it } from "vitest";
import type { DashboardSession } from "./dashboard-data";
import { canCompare, compareSessions, sessionKeys, togglePick } from "./session-compare";

function session(over: Partial<DashboardSession> = {}): DashboardSession {
	return {
		activity: "grinding", at: 1000, groupKey: "Gyfin", name: "Gyfin", durationSeconds: 3600,
		silver: 100, amount: 0, items: [], tiers: [], ...over,
	};
}

describe("canCompare", () => {
	it("needs a logged time and leaves crafts out", () => {
		expect(canCompare(session())).toBe(true);
		expect(canCompare(session({ activity: "bartering" }))).toBe(true);
		expect(canCompare(session({ durationSeconds: 0 }))).toBe(false);
		expect(canCompare(session({ activity: "crafting" }))).toBe(false);
	});
});

describe("sessionKeys", () => {
	it("gives twins their own keys and the same keys on the next read", () => {
		const read = () => sessionKeys([session(), session(), session({ at: 2000 })]);
		expect(read().size).toBe(3);
		expect([...read().keys()]).toEqual([...read().keys()]);
	});
});

describe("togglePick", () => {
	it("adds, removes, and drops the first pick for a third", () => {
		expect(togglePick([], "a")).toEqual(["a"]);
		expect(togglePick(["a", "b"], "a")).toEqual(["b"]);
		expect(togglePick(["a", "b"], "c")).toEqual(["b", "c"]);
	});
});

describe("compareSessions", () => {
	const old = session({ at: 1000, silver: 100, durationSeconds: 3600, items: [{ name: "Dust", count: 10 }, { name: "Stone", count: 4 }] });
	const recent = session({ at: 2000, silver: 300, durationSeconds: 7200, items: [{ name: "Dust", count: 30 }, { name: "Ring", count: 1 }] });

	it("puts the older session first, whichever was picked first", () => {
		expect(compareSessions(recent, old).older).toBe(old);
		expect(compareSessions(old, recent).older).toBe(old);
	});
	it("subtracts older from newer", () => {
		const c = compareSessions(old, recent);
		expect(c.silver).toEqual({ older: 100, newer: 300, change: 200 });
		expect(c.seconds.change).toBe(3600);
		expect(c.rate).toEqual({ older: 100, newer: 150, change: 50 });
	});
	it("lists the items of both, the largest first, with 0 where one has none", () => {
		expect(compareSessions(old, recent).items).toEqual([
			{ name: "Dust", older: 10, newer: 30, change: 20 },
			{ name: "Stone", older: 4, newer: 0, change: -4 },
			{ name: "Ring", older: 0, newer: 1, change: 1 },
		]);
	});
	it("evens out the length per hour", () => {
		expect(compareSessions(old, recent).itemsPerHour?.[0]).toEqual({ name: "Dust", older: 10, newer: 15, change: 5 });
	});
	it("gives no hourly figures for a session under five minutes", () => {
		const c = compareSessions(old, session({ at: 2000, durationSeconds: 299 }));
		expect(c.itemsPerHour).toBeNull();
		expect(c.rate).toEqual({ older: 100, newer: null, change: null });
	});
	it("treats missing silver as unknown, not as zero", () => {
		expect(compareSessions(old, session({ at: 2000, silver: 0 })).silver).toEqual({ older: 100, newer: null, change: null });
	});
	it("adds up an item listed twice in a session", () => {
		const twice = session({ at: 2000, items: [{ name: "Dust", count: 1 }, { name: "dust", count: 2 }] });
		expect(compareSessions(old, twice).items[0]).toMatchObject({ older: 10, newer: 3 });
	});
	it("keeps the order of the picks when a date is missing", () => {
		const undated = session({ at: NaN });
		expect(compareSessions(undated, recent).older).toBe(undated);
	});
});
