import { describe, it, expect } from "vitest";
import { buildRecoveredMessage, baseName } from "./recovered-files-message";

const messages = {
	one: ({ label, file }: { label: string; file: string }) => `ONE ${label} ${file}`,
	many: ({ list }: { list: string }) => `MANY ${list}`,
};
const labels = { "barter log": "Barter log", "ship progress": "Ship progress" };

describe("buildRecoveredMessage", () => {
	it("returns null when nothing was recovered", () => {
		expect(buildRecoveredMessage([], labels, messages)).toBeNull();
	});

	it("names one file with its localized label and basename", () => {
		const out = buildRecoveredMessage(
			[{ label: "barter log", backup: "C:\\data\\barter_log.json.corrupt-1" }],
			labels,
			messages,
		);
		expect(out).toBe("ONE Barter log barter_log.json.corrupt-1");
	});

	it("lists several files", () => {
		const out = buildRecoveredMessage(
			[
				{ label: "barter log", backup: "/d/a.json.corrupt-1" },
				{ label: "ship progress", backup: "/d/b.json.corrupt-2" },
			],
			labels,
			messages,
		);
		expect(out).toBe("MANY Barter log (a.json.corrupt-1), Ship progress (b.json.corrupt-2)");
	});

	it("falls back to the raw label when unknown", () => {
		const out = buildRecoveredMessage([{ label: "mystery", backup: "x/y.corrupt-3" }], labels, messages);
		expect(out).toBe("ONE mystery y.corrupt-3");
	});

	it("baseName handles both separators and bare names", () => {
		expect(baseName("a\\b\\c.txt")).toBe("c.txt");
		expect(baseName("a/b/c.txt")).toBe("c.txt");
		expect(baseName("c.txt")).toBe("c.txt");
	});
});
