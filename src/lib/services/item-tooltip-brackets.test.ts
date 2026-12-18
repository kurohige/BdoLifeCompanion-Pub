import { describe, it, expect } from "vitest";
import { parseGameDescription } from "./item-text";
import { parseTooltip, unbracket } from "./item-tooltip";

/** Made-up strings with the shape of the Spanish pages: item names in brackets, a bracket sometimes lost, box lists with xN amounts. */

describe("unbracket", () => {
	it("strips ordinary pairs", () => {
		expect(unbracket("[Aaa] x2, [Bbb (xx)] x1 y [Ccc]")).toBe("Aaa x2, Bbb (xx) x1 y Ccc");
	});
	it("closes a name the page left open at the next opening bracket", () => {
		expect(unbracket("Hecho de [Aaa (Fundir), [Bbb] (Alquimia).")).toBe("Hecho de Aaa (Fundir), Bbb (Alquimia).");
	});
	it("closes a name left open at the end of the line", () => {
		expect(unbracket("Una posibilidad de obtener [Aaa bbb")).toBe("Una posibilidad de obtener Aaa bbb");
	});
	it("keeps the inner pair of a name that starts with a bracket", () => {
		expect(unbracket("[[Elec] Evento - Aaa] x1, [Bbb] x2")).toBe("[Elec] Evento - Aaa x1, Bbb x2");
	});
	it("drops a stray closing bracket", () => {
		expect(unbracket("Aaa] y [Bbb]")).toBe("Aaa y Bbb");
	});
	it("leaves no bracket in a shape without a nested name", () => {
		for (const l of ["[A], [B (x), [C", "A] [B"]) expect(unbracket(l)).not.toMatch(/[\[\]]/);
	});
});

const page = (body: string): string =>
	`<div class="card item_info me-3 mb-3 grade_frame_1"><div class="card-header">ID: 99001<div class="item_title item_grade_1" id="item_name"><b>Objeto de prueba</b></div></div>
<div class="card-body"><table><tr><td class="titles_cell">Especial<br>Peso: 0.10 LT</td></tr><tr><td colspan="2"><hr class="tooltiphr">
- Descripción:<br>${body}<hr class="tooltiphr"></td></tr></table></div></div>`;
const parse = (html: string) => parseTooltip(html, "es", parseGameDescription);

describe("a Spanish page with lost brackets and an xN box list", () => {
	const html = page("Sirve para [Aaa (Fundir), [Bbb] (Alquimia).<br>Obtendrás uno de los siguientes objetos:<br>[Ccc] x1<br>[[Elec] Ddd] x2<br>[Eee");
	const textOf = (): string => {
		const r = parse(html);
		return [r.text.description, r.text.lore, ...(r.text.notes ?? []), ...(r.text.effect ?? [])].join("\n");
	};
	it("reads the broken names without a lone bracket", () => {
		const all = textOf();
		expect(all).toContain("Aaa (Fundir), Bbb (Alquimia)");
		expect(all.replace("[Elec]", "")).not.toMatch(/[\[\]]/);
	});
	it("keeps the box list with its quantities", () => {
		const all = textOf();
		expect(all).toContain("Obtendrás uno de los siguientes objetos:");
		expect(all).toContain("Ccc x1");
		expect(all).toContain("[Elec] Ddd x2");
		expect(all).toContain("Eee");
	});
});
