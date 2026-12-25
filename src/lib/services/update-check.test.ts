import { describe, expect, it } from "vitest";
import {
	isNewerVersion,
	isUpdateCheckDue,
	parseVersion,
	releasePageUrl,
	updateToShow,
	UPDATE_CHECK_INTERVAL_MS as DAY,
} from "./update-check";

describe("versions", () => {
	it("reads only a plain X.Y.Z", () => {
		expect(parseVersion("2.12.0")).toEqual([2, 12, 0]);
		for (const text of ["", "unknown", "...", "v2.12.0", "2.12", "2.12.0.1", "2.12.0-beta", " 2.12.0", "2.12.0\n"])
			expect(parseVersion(text), text).toBeNull();
	});

	it("compares as numbers, not as text", () => {
		expect(isNewerVersion("2.12.0", "2.11.1")).toBe(true);
		expect(isNewerVersion("2.11.10", "2.11.9")).toBe(true);
		expect(isNewerVersion("3.0.0", "2.99.99")).toBe(true);
		expect(isNewerVersion("2.11.1", "2.11.1")).toBe(false);
		expect(isNewerVersion("2.9.0", "2.11.1")).toBe(false);
		expect(isNewerVersion("2.12.0", "unknown")).toBe(false);
	});
});

it("asks at most once a day, and a clock set back does not block it", () => {
	const now = 1_798_200_000_000;
	expect(isUpdateCheckDue(0, now)).toBe(true);
	expect(isUpdateCheckDue(now - DAY + 1, now)).toBe(false);
	expect(isUpdateCheckDue(now - DAY, now)).toBe(true);
	expect(isUpdateCheckDue(now + 1000, now)).toBe(true);
});

describe("updateToShow", () => {
	const show = (update_latest: string, update_dismissed = "", update_check = true, installed = "2.11.1") =>
		updateToShow({ update_check, update_latest, update_dismissed }, installed);

	it("names a newer version only", () => {
		expect(show("2.12.0")).toBe("2.12.0");
		expect(show("2.11.1")).toBeNull();
		expect(show("2.11.0")).toBeNull();
		expect(show("")).toBeNull();
	});
	it("goes away once the user has updated, with the old data folder", () => {
		expect(show("2.12.0", "", true, "2.12.0")).toBeNull();
	});
	it("stays hidden after ✕ until a newer one is out", () => {
		expect(show("2.12.0", "2.12.0")).toBeNull();
		expect(show("2.12.1", "2.12.0")).toBe("2.12.1");
		expect(show("2.12.0", "broken")).toBe("2.12.0");
	});
	it("shows nothing with the switch off", () => {
		expect(show("2.12.0", "", false)).toBeNull();
	});
	it("shows nothing when the installed version is unknown", () => {
		expect(show("2.12.0", "", true, "unknown")).toBeNull();
	});
});

it("builds the page address from the numbers only", () => {
	expect(releasePageUrl("2.12.0")).toBe("https://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v2.12.0");
	expect(releasePageUrl("2.12.0/../../../evil")).toBeNull();
});
