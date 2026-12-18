import { afterEach, describe, expect, it } from "vitest";
import { overwriteGetLocale } from "$lib/paraglide/runtime";
import { categoryDeleteText, categoryDeleteWarning, doneMatchesText, notesText, removeItemsText, showDoneText } from "./note-labels";

let locale: "en" | "es" = "en";
overwriteGetLocale(() => locale);
afterEach(() => (locale = "en"));

describe("counts in the notes screens", () => {
	it("English: one thing is singular, none and several are plural", () => {
		expect([0, 1, 2].map(notesText)).toEqual(["0 notes", "1 note", "2 notes"]);
		expect([1, 2].map(doneMatchesText)).toEqual(["DONE · 1 MATCH", "DONE · 2 MATCHES"]);
		expect([1, 2].map(showDoneText)).toEqual(["Show 1 done", "Show 2 done"]);
		expect([1, 2].map(removeItemsText)).toEqual(["Remove 1 item?", "Remove 2 items?"]);
		expect([0, 1, 2].map(categoryDeleteText)).toEqual([
			"Delete category and its 0 notes",
			"Delete category and its note",
			"Delete category and its 2 notes",
		]);
		expect(categoryDeleteWarning(1)).toContain("the one note in it");
		expect(categoryDeleteWarning(2)).toContain("all 2 notes in it");
	});

	it("Spanish", () => {
		locale = "es";
		expect([0, 1, 2].map(notesText)).toEqual(["0 notas", "1 nota", "2 notas"]);
		expect([1, 2].map(doneMatchesText)).toEqual(["HECHAS · 1 COINCIDENCIA", "HECHAS · 2 COINCIDENCIAS"]);
		expect([1, 2].map(showDoneText)).toEqual(["Mostrar 1 hecha", "Mostrar 2 hechas"]);
		expect([1, 2].map(removeItemsText)).toEqual(["¿Eliminar 1 elemento?", "¿Eliminar 2 elementos?"]);
		expect([1, 2].map(categoryDeleteText)).toEqual(["Eliminar la categoría y su nota", "Eliminar la categoría y sus 2 notas"]);
		expect(categoryDeleteWarning(1)).toContain("la única nota que contiene");
		expect(categoryDeleteWarning(2)).toContain("las 2 notas que contiene");
	});
});
