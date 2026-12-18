/**
 * The exit's list of saves. The page and the error page (+error.svelte) both run
 * it: after an error took the page away, closing must still save everything.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { order, record } = vi.hoisted(() => {
	const order: string[] = [];
	return { order, record: (what: string) => vi.fn(async () => void order.push(what)) };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined, emit: async () => undefined }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
	WebviewWindow: { getByLabel: async (l: string) => (order.push(`look for ${l}`), null) },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ destroy: vi.fn() }) }));
vi.mock("@tauri-apps/plugin-process", () => ({ exit: record("exit") }));
vi.mock("./save-failure", () => ({ clearQuitWarning: vi.fn(), showQuitWarning: vi.fn() }));
vi.mock("./unsaved-notes", () => ({
	notesSaveIsStuck: () => false,
	onNextNoteEdit: () => () => undefined,
	saveNotes: async () => "saved",
	whenNotesSaved: vi.fn(),
	within: (p: Promise<unknown>) => p,
}));
vi.mock("./pending-saves", () => ({ flushPendingSaves: record("pending saves") }));
vi.mock("./note-window", () => ({
	releaseNoteEditorForExit: record("release editor"),
	saveNoteEditorBoundsNow: vi.fn(),
	teardownNoteEditorForExit: record("teardown editor"),
}));
vi.mock("./scratchpad-window", () => ({
	releaseScratchpadWindowForExit: record("release pad"),
	teardownScratchpadWindowForExit: record("teardown pad"),
}));
vi.mock("$lib/stores/settings", () => ({ flushSettings: record("settings") }));
vi.mock("$lib/stores/notes", () => ({ flushNotes: record("notes") }));

import { exitTask, setShutdownTask, shutdownApp } from "./app-exit";
import { flushPendingSaves } from "./pending-saves";

const SHARED = [
	"release pad",
	"release editor",
	"look for scratchpad",
	"look for note-editor",
	"pending saves",
	"settings",
	"notes",
];
const TEARDOWN = ["teardown pad", "teardown editor"];

beforeEach(() => void (order.length = 0));

describe("exitTask", () => {
	it("saves the page's own things too, and takes the windows down last", async () => {
		await exitTask({ windowState: record("window state"), loot: record("loot") });
		expect(order).toEqual(["window state", ...SHARED, "loot", ...TEARDOWN]);
	});

	it("goes on after a step that fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.mocked(flushPendingSaves).mockRejectedValueOnce(new Error("disk full"));
		await exitTask();
		expect(order).toEqual([...SHARED.filter((s) => s !== "pending saves"), ...TEARDOWN]);
		expect(error).toHaveBeenCalledOnce();
		error.mockRestore();
	});

	it("saves everything before the exit when the error page registers it", async () => {
		setShutdownTask(exitTask);
		await shutdownApp();
		expect(order.slice(-SHARED.length - 3)).toEqual([...SHARED, ...TEARDOWN, "exit"]);
	});
});
