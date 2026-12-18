import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NotesWorld, cat, note, run, type TestWindow } from "./notes-test-windows";
import { survivesClear } from "$lib/services/data-clear-sync";

/**
 * Random edits in three windows, with random delays and failed saves. Each
 * window only does what its UI can do. Nothing the user did may be lost, and
 * every window must end on the file. The seeds are fixed: a failure repeats,
 * and its message names the seed.
 */

const ROUNDS = 120;
const SETTLE = 3000;

/** Small seeded generator (mulberry32). */
function randomFrom(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const items = () => ["a", "b", "c"].map((t) => ({ t, d: false }));
const IDS = ["n0", "n1", "n2", "n3"];

class Round {
	world!: NotesWorld;
	main!: TestWindow;
	pad!: TestWindow;
	editor!: TestWindow;
	random: () => number;
	/** What the file must hold at the end: "<id>.<what>" -> value. */
	want = new Map<string, unknown>();
	deleted = new Set<string>();
	created = new Set<string>();
	step = 0;

	constructor(readonly seed: number) {
		this.random = randomFrom(seed);
	}

	upTo(n: number): number {
		return Math.floor(this.random() * n);
	}
	pick<T>(list: T[]): T | undefined {
		return list[this.upTo(list.length)];
	}

	async open(): Promise<void> {
		this.world = new NotesWorld(
			IDS.map((id) => note(id, { items: items(), when: 500, fired: false, category_key: "c" })),
			[cat("c"), cat("k"), cat("z")],
		);
		this.main = await this.world.open("main");
		this.pad = await this.world.open("scratchpad");
		this.editor = await this.world.open("note-editor");
		const delay = () => 1 + this.upTo(20);
		this.world.delay = { save: delay, event: delay, load: delay };
	}

	get windows(): TestWindow[] {
		return [this.main, this.pad, this.editor];
	}

	/** One thing a user, or the reminder tick, does in one window. */
	act(): void {
		const { main, pad, editor, want } = this;
		const n = ++this.step;
		const ed = this.pick(editor.notes());
		const pd = this.pick(pad.notes());
		const mn = this.pick(main.notes());
		switch (this.upTo(14)) {
			case 0:
				if (!ed) return;
				editor.store.updateNote(ed.id, { title: `t${n}`, body: `b${n}` });
				want.set(`${ed.id}.title`, `t${n}`).set(`${ed.id}.body`, `b${n}`);
				return;
			case 1: {
				if (!ed || (ed.items?.length ?? 99) >= 20) return;
				editor.store.insertTodoItem(ed.id, this.upTo(3) - 1);
				const at = editor.note(ed.id)!.items!.findIndex((i) => i.t === "");
				editor.store.setTodoItemText(ed.id, at, `row${n}`);
				want.set(`${ed.id}.row:row${n}`, true);
				return;
			}
			case 2:
				if (ed?.items) editor.store.moveTodoItem(ed.id, 0, ed.items.length - 1);
				return;
			case 3:
				if (!ed) return;
				editor.store.setNoteWhen(ed.id, 1000 + n);
				want.set(`${ed.id}.when`, 1000 + n).delete(`${ed.id}.rang`);
				return;
			case 4: {
				const to = this.pick(editor.categories());
				if (!ed || !to) return;
				editor.store.updateNote(ed.id, { category_key: to.key });
				want.set(`${ed.id}.category`, to.key);
				return;
			}
			case 5: {
				if (!ed) return;
				const added = editor.store.addCategory(`cat${n}`);
				if (!added) return;
				editor.store.updateNote(ed.id, { category_key: added.key });
				want.set(`${ed.id}.category`, added.key).set(`${added.key}.name`, `cat${n}`);
				return;
			}
			case 6:
			case 7:
				if (!pd) return;
				pad.store.togglePinNote(pd.id);
				want.set(`${pd.id}.pinned`, pad.note(pd.id)!.pinned);
				return;
			case 8: {
				// The row the editor never renames, wherever it moved to.
				const at = pd?.items?.findIndex((i) => i.t === "b") ?? -1;
				if (!pd || at < 0) return;
				pad.store.toggleTodoItem(pd.id, at);
				want.set(`${pd.id}.tick`, pad.note(pd.id)!.items![at].d);
				return;
			}
			case 9: {
				const fresh = note(`new${n}`, { items: items(), category_key: pad.categories()[0].key });
				pad.store.addNote(fresh);
				this.created.add(fresh.id);
				// "+ New note" writes at once, the composer waits for the timer.
				if (this.random() < 0.5) void pad.store.flushNotes();
				return;
			}
			case 10: {
				const w = this.random() < 0.5 ? pad : editor;
				const gone = this.random() < 0.4 ? this.pick(w.notes()) : undefined;
				if (!gone) return;
				w.store.deleteNote(gone.id);
				this.deleted.add(gone.id);
				return;
			}
			case 11:
				// The reminder tick.
				if (!mn || mn.fired || mn.when == null) return;
				main.store.updateNote(mn.id, { fired: true });
				want.set(`${mn.id}.rang`, mn.when);
				return;
			case 12: {
				const c = this.pick(main.categories());
				if (!c) return;
				main.store.renameCategory(c.key, `name${n}`);
				main.store.recolorCategory(c.key, "rose");
				want.set(`${c.key}.name`, `name${n}`).set(`${c.key}.color`, "rose");
				return;
			}
			case 13: {
				const c = this.random() < 0.3 && main.categories().length > 1 ? this.pick(main.categories()) : undefined;
				if (!c) return;
				// Deletes the notes this window shows in it, no others.
				for (const x of main.notes()) if (x.category_key === c.key) this.deleted.add(x.id);
				main.store.deleteCategory(c.key);
				this.deleted.add(c.key);
				return;
			}
		}
	}

	/** Let everything land, then quit-flush for a change whose save failed last. */
	async settle(): Promise<void> {
		this.world.failSaves = 0;
		await run(SETTLE);
		const flush = Promise.all(this.windows.map((w) => w.store.flushNotes()));
		await run(SETTLE);
		await flush;
	}

	check(): void {
		const at = `seed ${this.seed}`;
		const { notes, categories } = this.world.disk!;
		const byId = <T extends { id?: string; key?: string }>(l: T[]) =>
			[...l].sort((a, b) => (a.id ?? a.key ?? "").localeCompare(b.id ?? b.key ?? ""));
		for (const w of this.windows) {
			expect(byId(JSON.parse(JSON.stringify(w.notes()))), `${at}: notes in ${w.label}`).toEqual(byId(notes));
			expect(byId(w.categories()), `${at}: categories in ${w.label}`).toEqual(byId(categories));
			expect(w.pending.pendingSaveKeys(), `${at}: waiting in ${w.label}`).toEqual([]);
		}
		expect(new Set(notes.map((n) => n.id)).size, `${at}: duplicates`).toBe(notes.length);
		for (const id of this.deleted) {
			expect(notes.some((n) => n.id === id) || categories.some((c) => c.key === id), `${at}: ${id} came back`).toBe(false);
		}
		for (const id of [...this.created, ...(this.cleared ? [] : IDS)]) {
			if (!this.deleted.has(id)) expect(this.world.saved(id), `${at}: ${id} is gone`).toBeDefined();
		}
		const keys = new Set(categories.map((c) => c.key));
		for (const n of notes) expect(keys.has(n.category_key), `${at}: ${n.id} has no category`).toBe(true);

		for (const [what, value] of this.want) {
			const dot = what.indexOf(".");
			const id = what.slice(0, dot);
			const field = what.slice(dot + 1);
			if (this.deleted.has(id)) continue;
			const c = categories.find((x) => x.key === id);
			const n = this.world.saved(id);
			const name = `${at}: ${what}`;
			if (field === "name" || field === "color") expect(c?.[field], name).toBe(value);
			else if (field === "category") {
				if (!this.deleted.has(value as string)) expect(n?.category_key, name).toBe(value);
			} else if (field === "tick") expect(n?.items?.find((i) => i.t === "b")?.d, name).toBe(value);
			else if (field.startsWith("row:")) expect(n?.items?.some((i) => i.t === field.slice(4)), name).toBe(true);
			else if (field === "when") {
				expect(n?.when, name).toBe(value);
				if (this.want.get(`${id}.rang`) !== value) expect(n?.fired, `${name}: silenced`).toBe(false);
			} else if (field === "rang") {
				// Rang for the time it still has: it must not ring again.
				if (n?.when === value) expect(n?.fired, `${name}: rings twice`).toBe(true);
			} else expect((n as unknown as Record<string, unknown>)?.[field], name).toBe(value);
		}
	}

	cleared = false;

	/** Clear All Data with notes: everything so far must go, for good. */
	async clear(): Promise<void> {
		// Every window writes what it holds before the delete (services/clear-data).
		for (const w of [this.pad, this.editor, this.main]) {
			const flush = w.pending.flushPendingSaves();
			await run(200);
			await flush;
		}
		for (const w of this.windows) {
			for (const n of w.notes()) this.deleted.add(n.id);
			for (const c of w.categories()) this.deleted.add(c.key);
		}
		this.world.clear();
		this.main.pending.discardPendingSaves((k) => !survivesClear(k, true));
		await run(1 + this.upTo(10)); // the event reaches the other windows
		for (const w of [this.pad, this.editor]) w.pending.discardPendingSaves((k) => !survivesClear(k, true));
		this.created.clear();
		this.want.clear();
		this.cleared = true;
		const reset = this.main.store.resetNotesAfterClear();
		// The user goes on editing what the other windows still show.
		for (let i = 0; i < 4; i++) {
			const stale = this.pick(this.editor.notes());
			if (stale) this.editor.store.updateNote(stale.id, { body: "stale" });
			await run(this.upTo(15));
		}
		await run(SETTLE);
		await reset;
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	vi.spyOn(console, "error").mockImplementation(() => undefined); // the injected save failures
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("random edits in three windows", () => {
	it(`loses nothing in ${ROUNDS} rounds, categories and failed saves included`, async () => {
		let refusals = 0;
		for (let seed = 1; seed <= ROUNDS; seed++) {
			const r = new Round(seed);
			await r.open();
			for (let i = 0; i < 40; i++) {
				r.act();
				if (r.random() < 0.05) r.world.failSaves = 1;
				await run(r.upTo(100));
			}
			await r.settle();
			r.check();
			refusals += r.world.refusals;
		}
		expect(refusals, "the rounds must reach the refused-save path").toBeGreaterThan(ROUNDS / 4);
	}, 60_000);

	it(`Clear All Data in the middle: nothing old returns, nothing new is lost, ${ROUNDS / 2} rounds`, async () => {
		for (let seed = 1001; seed <= 1000 + ROUNDS / 2; seed++) {
			const r = new Round(seed);
			await r.open();
			for (let i = 0; i < 15; i++) {
				r.act();
				await run(r.upTo(120));
			}
			await r.clear();
			expect(r.world.disk!.notes, `seed ${seed}`).toEqual([]);
			expect(r.world.disk!.categories, `seed ${seed}`).toHaveLength(6);
			for (let i = 0; i < 15; i++) {
				r.act();
				await run(r.upTo(120));
			}
			await r.settle();
			r.check();
		}
	}, 60_000);
});
