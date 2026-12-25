import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * An animation that never ends makes the window repaint on every frame, for as long as it is on
 * screen. On 2026-12-25 the click-through border alone used about 25% of a processor core while the
 * player was in the game, against 1.7% standing still.
 */
const ALLOWED = [
	// Open only while the player draws the scan area.
	"routes/loot-picker/+page.svelte",
];

const src = fileURLToPath(new URL("../..", import.meta.url));

it("has no endless animation in a window that stays open", () => {
	const endless = readdirSync(src, { recursive: true, encoding: "utf8" })
		.map((file) => file.replaceAll("\\", "/"))
		.filter((file) => /\.(svelte|css)$/.test(file) && !ALLOWED.includes(file))
		.filter((file) => {
			const css = readFileSync(join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
			return /animation[\w-]*\s*:[^;}]*\binfinite\b/.test(css) || /\banimate-(spin|ping|pulse|bounce)\b/.test(css);
		});
	expect(endless).toEqual([]);
});
