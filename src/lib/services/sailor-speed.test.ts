import { describe, expect, it } from "vitest";
import { SAILOR_SPEED_TABLE } from "$lib/models/bartering";
import { projectSpeed } from "./sailor-speed";

describe("sailor speed projection", () => {
	it.each(SAILOR_SPEED_TABLE)("projects average and maximum speed from level $level", ({ level, median, max }) => {
		expect(projectSpeed(level, median, "average").likely).toBe(3.2);
		expect(projectSpeed(level, max, "average").max).toBe(4.3);
	});

	it("applies status multipliers to the outgoing rolls", () => {
		expect(projectSpeed(9, 2.9, "below_average")).toEqual({ likely: 3.11, max: 3.4 });
		expect(projectSpeed(9, 2.9, "average")).toEqual({ likely: 3.2, max: 3.4 });
		expect(projectSpeed(9, 2.9, "above_average")).toEqual({ likely: 3.3, max: 3.4 });
	});

	it("preserves the entered speed and precision at level 10", () => {
		expect(projectSpeed(10, 4.321, "above_average")).toEqual({ likely: 4.321, max: 4.321 });
	});
});
