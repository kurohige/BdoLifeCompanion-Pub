import { describe, expect, it } from "vitest";
import { clampRectToArea, pickWorkArea } from "./window-bounds";

// Work area of a 1920x1080 monitor with a 48px taskbar at the bottom.
const area = { x: 0, y: 0, w: 1920, h: 1032 };

describe("clampRectToArea", () => {
	it("leaves a window that already fits untouched", () => {
		expect(clampRectToArea({ x: 100, y: 100, w: 320, h: 480 }, area)).toEqual({ x: 100, y: 100, w: 320, h: 480 });
	});

	it("lifts a window out from behind the taskbar", () => {
		const r = clampRectToArea({ x: 1576, y: 576, w: 320, h: 480 }, area);
		expect(r.y + r.h).toBe(1032);
		expect(r.x).toBe(1576);
	});

	it("pulls a window hanging off the right and left edges back inside", () => {
		expect(clampRectToArea({ x: 1800, y: 0, w: 320, h: 480 }, area).x).toBe(1600);
		expect(clampRectToArea({ x: -200, y: 0, w: 320, h: 480 }, area).x).toBe(0);
	});

	it("shrinks a window larger than the area", () => {
		expect(clampRectToArea({ x: 0, y: 0, w: 3000, h: 2000 }, area)).toEqual({ x: 0, y: 0, w: 1920, h: 1032 });
	});

	it("respects a work area that does not start at the origin", () => {
		const second = { x: 1920, y: 40, w: 1280, h: 960 };
		const r = clampRectToArea({ x: 1900, y: 0, w: 320, h: 480 }, second);
		expect(r).toEqual({ x: 1920, y: 40, w: 320, h: 480 });
	});

	// The docked scratchpad (Scratchpad.svelte) uses it too, in CSS px.
	it("keeps a docked pad placed in a wide window inside a narrow one", () => {
		const r = clampRectToArea({ x: 389, y: 79.55, w: 300, h: 332 }, { x: 0, y: 0, w: 384, h: 760 });
		expect(r).toEqual({ x: 84, y: 80, w: 300, h: 332 });
	});
});

describe("pickWorkArea", () => {
	const second = { x: 1920, y: 0, w: 1280, h: 1000 };
	it("picks the area the rect mostly overlaps", () => {
		expect(pickWorkArea({ x: 1800, y: 100, w: 600, h: 400 }, [area, second])).toBe(second);
		expect(pickWorkArea({ x: 100, y: 100, w: 600, h: 400 }, [area, second])).toBe(area);
	});
	it("returns null for no areas and the first area when nothing overlaps", () => {
		expect(pickWorkArea({ x: 0, y: 0, w: 10, h: 10 }, [])).toBeNull();
		expect(pickWorkArea({ x: 9000, y: 9000, w: 10, h: 10 }, [area, second])).toBe(area);
	});
});
