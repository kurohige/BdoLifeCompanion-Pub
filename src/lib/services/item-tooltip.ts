/**
 * Parser for a cached bdocodex item tooltip (`tip.php?id=item--<id>&l=us|es`), Phase C2 of
 * docs/ITEM_DATA_DESIGN.md. Pure and offline: it reads the saved HTML, never the network, and
 * `scripts/build_item_text.mjs` runs this file directly under Node (type stripping), so it keeps
 * to erasable TypeScript and imports types only.
 *
 * Settled against ten real pages (ids 9213, 9205, 708, 9059, 5194; en + es; 2026-12-15). The saved
 * answer is the whole page: the tooltip is the first `card item_info`, everything from
 * `addon_info` on (comments, tabs, ads) is cut before parsing. Inside the card, blocks are
 * separated by `<hr class="tooltiphr">`:
 *   0  header: `ID: n`, the name (grade class `item_grade_N`), then the `titles_cell` with the
 *      type (first line), "Weight: n LT" and "Warehouse Capacity: n VT"
 *   1  binding ("Bound when obtained") and "- Personal transaction available/unavailable"
 *   2  optional: a `gradient_header` "Possible substitution" and a `materialgroup--N` link
 *   3  the labelled block: "- Description:", "- Effect:", "- Usage:", "- Duration:", "- Cooldown:",
 *      "- How to Obtain:", "- Ingredients:" ... plus "※" notes ("•" in Spanish)
 *   4  optional: a one-line ingredient summary (dropped) and the lore
 *   5  optional: "Usage effect:" (the buff name and its effect; reported, not stored)
 *   6  optional: "Knowledge:", an exchange list (skipped), `<div id="real_price">` (the market block; filled only when `real_item_prices` follows), then buy/sell price
 * Colour spans are dropped to plain text. The labelled block is handed to `parseGameDescription`
 * (the C1 splitter), so both phases share their rules. Any labelled line the table does not know
 * lands in `notes` verbatim, and its label is counted.
 * Not seen yet (no sample): an item with no "- Description:" label, a market block without a price.
 */
import type { ItemText } from "../models/item-info.ts";
/** The C1 splitter (`parseGameDescription` in item-text.ts), passed in: Node cannot resolve a sibling import without an extension and svelte-check rejects one with it. */
export type GameDescriptionSplitter = (raw: string) => { text: ItemText; skipped: number; unknownLabels: string[] };

export type TooltipLang = "us" | "es";

export interface SubstitutionOption {
	name: string;
	amount: number;
}

export interface TooltipFacts {
	type?: string;
	weight?: number;
	tradeable?: boolean;
	onMarket?: boolean;
	substitutionGroup?: number;
}

export interface TooltipParse {
	/** False when the page is not an item tooltip (error page, empty answer): nothing else is set. */
	ok: boolean;
	reason?: string;
	id?: number;
	name?: string;
	grade?: number;
	facts: TooltipFacts;
	text: ItemText;
	/** Separate from prose so the importer can mirror a list retained from the gathering dump. */
	obtainIngredients?: string[];
	/** Each "A xN OR B xM" line found in the labelled block, as its options. */
	substitutions: SubstitutionOption[][];
	/** Labels the table does not know (their lines are in `text.notes`). */
	unknownLabels: string[];
	/** The "Usage effect:" block (buff name and its effect). Not part of `ItemText`: reported for the owner, never stored. */
	usageEffect: string[];
}

// ── Labels ──

type Canonical =
	| "description"
	| "usage"
	| "effect"
	| "duration"
	| "cooldown"
	| "obtain"
	| "ingredients"
	| "materials"
	| "special function"
	| "how to use"
	| "crafting method"
	| "capture method"
	| "alternative"
	| "mass"
	| "exchange";

/** The English label the C1 splitter knows for each canonical one (null = handled here). */
const ENGLISH_LABEL: Record<Canonical, string | null> = {
	description: null,
	usage: "Usage",
	effect: "Effects",
	duration: "Duration",
	cooldown: "Cooldown",
	obtain: "How to Obtain",
	ingredients: "Ingredients",
	materials: "Crafting Materials",
	"special function": "Special Function",
	"how to use": "How to Use",
	"crafting method": "Crafting Method",
	"capture method": "Capture Method",
	alternative: "Alternative Ingredient",
	mass: "For Mass Processing",
	exchange: null,
};

/** Lower-cased, accent-free label -> canonical. Observed on real pages: description, usage, effect(s), duration, cooldown, how to obtain, ingredients, and the Spanish equivalents. The rest is kept from the C1 dump (English only): a Spanish label not listed lands in notes and is counted. */
const LABEL_TABLE: Record<TooltipLang, Record<string, Canonical>> = {
	us: {
		description: "description",
		usage: "usage",
		effect: "effect",
		effects: "effect",
		duration: "duration",
		cooldown: "cooldown",
		"how to obtain": "obtain",
		ingredients: "ingredients",
		"crafting materials": "materials",
		"special function": "special function",
		"how to use": "how to use",
		"crafting method": "crafting method",
		"capture method": "capture method",
	},
	es: {
		descripcion: "description",
		uso: "usage",
		efecto: "effect",
		efectos: "effect",
		duracion: "duration",
		"tiempo de reutilizacion": "cooldown",
		"como obtener": "obtain",
		ingredientes: "ingredients",
		componente: "ingredients",
		componentes: "materials",
	},
};

/** A number after a label: "#1", "1", "I", "2-1", and a Spanish qualifier in brackets ("(común)", "(armas)"). */
const NUM = String.raw`(?:\s*#?\s*(?:\d+(?:-\d+)?|[ivx]+))?(?:\s*\([^)]*\))?`;
const re = (body: string): RegExp => new RegExp(`^${body}$`);
const SET_EFFECT_LABEL: Record<TooltipLang, RegExp> = {
	us: re(String.raw`(?:(?:[\w'’ -]+ )?\d+-)?set effect`),
	es: re(String.raw`efecto (?:de|del) conjunto(?: \(\d+ piezas?\))?`),
};

/** A set-effect heading, optionally followed by its effect on the same line. */
export function isSetEffectLine(line: string, lang: TooltipLang): boolean {
	const label = line.replace(/^\s*-\s*/, "").split(":", 1)[0];
	return SET_EFFECT_LABEL[lang].test(strip(label));
}

/** Numbered and variant labels, tested on the accent-free lower-case label after the exact table. Only sections the parser already has: no new section. */
const LABEL_PATTERNS: Record<TooltipLang, Array<[RegExp, Canonical]>> = {
	us: [
		[re(`materials?${NUM}`), "materials"],
		[re(`ingredients${NUM}`), "ingredients"],
		[re(`how to obtain${NUM}`), "obtain"],
		[re(`usage${NUM}`), "usage"],
		[re(String.raw`materials for \d+(?: scrolls)?`), "materials"],
		[re(String.raw`.+ draught ingredients`), "ingredients"],
		[re("exchange npc"), "exchange"],
		// Set bonuses and bare exchange quantities are shown as uses with their labels.
		[SET_EFFECT_LABEL.us, "exchange"],
		[re(String.raw`x\d+`), "exchange"],
	],
	es: [
		[re(`uso${NUM}`), "usage"],
		[re(`como fabrica(?:r)?${NUM}`), "crafting method"],
		[re("como capturar"), "capture method"],
		[re(`como obtener${NUM}`), "obtain"],
		[re("como usar|metodo de uso"), "how to use"],
		[re(`componentes${NUM}`), "materials"],
		[re(`componen?te${NUM}|componete${NUM}`), "ingredients"],
		[re(String.raw`componentes para \d+ unidades|material para fabricar \d+ pergaminos`), "materials"],
		[re("componentes de produccion en masa"), "mass"],
		[re("material sustituible|tipos de jarabes"), "alternative"],
		[re(String.raw`intercambiar \d+|pnj de intercambio|exchange npc|trueques disponibles|rango de intercambio`), "exchange"],
		[re("reutilizacion"), "cooldown"],
		[SET_EFFECT_LABEL.es, "exchange"],
		[re(String.raw`x\d+`), "exchange"],
		[re("efecto especial"), "special function"],
	],
};

/** The section a label means: the exact table first, then the numbered and variant patterns. */
function canonicalOf(label: string, lang: TooltipLang): Canonical | undefined {
	const key = strip(label);
	const exact = LABEL_TABLE[lang][key];
	if (exact) return exact;
	for (const [pattern, canonical] of LABEL_PATTERNS[lang]) if (pattern.test(key)) return canonical;
	return undefined;
}

const strip = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** The transaction line, one per page ("- Personal transaction available"; Spanish says "privada"). "no" is tested first: the "yes" text is inside it. */
const TRADEABLE: Record<TooltipLang, { no: RegExp; yes: RegExp }> = {
	us: { no: /^-?\s*personal transaction unavailable/i, yes: /^-?\s*personal transaction available/i },
	es: { no: /^-?\s*transacci[oó]n privada no disponible/i, yes: /^-?\s*transacci[oó]n privada disponible/i },
};

/** The header weight ("Weight: 3,225.60 LT"). A "Weight Limit +50 LT" effect has no digit right after the word, so it never matches. */
const WEIGHT = /\b(?:weight|peso)\s*:?\s*(\d[\d.,]*)\s*LT/i;

/**
 * "3,225.60" and "3.225,60" and "25,5" and "1,234" -> a number. The last separator is the decimal one when two kinds
 * appear, or when it is followed by one or two digits; a lone separator followed by exactly three digits is thousands.
 */
export function parseWeightNumber(raw: string): number | undefined {
	const t = raw.trim().replace(/[.,]+$/, "");
	if (!/^\d[\d.,]*$/.test(t)) return undefined;
	const lastSep = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
	if (lastSep === -1) return Number(t);
	const tail = t.slice(lastSep + 1);
	const sepKinds = new Set(t.match(/[.,]/g));
	const decimal = sepKinds.size > 1 || tail.length !== 3;
	const n = decimal ? Number(t.slice(0, lastSep).replace(/[.,]/g, "") + "." + tail) : Number(t.replace(/[.,]/g, ""));
	return Number.isFinite(n) ? n : undefined;
}

// ── HTML to blocks of lines ──

const BLOCK_MARK = "\u0002";
const QTY_MARK = "\u0001";
const SECTION_MARK = "\u0004";

function decodeEntities(s: string): string {
	return s
		// The semicolon is optional: the page prints "doesn&#39t" for an apostrophe (decimal only; a hex run cannot be told from text).
		.replace(/&#(\d+);?/g,(_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&");
}

/**
 * Turns the tooltip HTML into blocks (split on `<hr>`) of plain lines. An icon with a quantity
 * badge followed by " - Name" (the recipe tooltip's markup) becomes "Name xN".
 */
export function htmlToBlocks(html: string): string[][] {
	return readBlocks(html).map((block) => block.lines);
}

interface TooltipBlock {
	lines: string[];
	sectionBreaks: Set<number>;
}

function readBlocks(html: string): TooltipBlock[] {
	let s = html
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<script[\s\S]*?<\/script>/gi, "")
		.replace(/<style[\s\S]*?<\/style>/gi, "");
	// Icon + quantity badge -> a marker the line pass turns into "Name xN".
	s = s.replace(
		/<div class="iconset_wrapper[^>]*>(?:(?!iconset_wrapper)[\s\S])*?class="quantity_small[^>]*>\s*(\d+)\s*<\/div>(?:(?!iconset_wrapper)[\s\S])*?<\/a>\s*<\/div>/gi,
		`${QTY_MARK}$1${QTY_MARK}`,
	);
	s = s
		.replace(/<hr[^>]*>/gi, `\n${BLOCK_MARK}\n`)
		.replace(/<br\s*\/?>\s*<br\s*\/?>(?:\s*<br\s*\/?>)*/gi, `\n${SECTION_MARK}`)
		.replace(/<br\s*\/?>|<\/tr>|<\/p>|<\/div>|<\/li>/gi, "\n")
		.replace(/<[^>]+>/g, "");
	s = decodeEntities(s);

	let block: TooltipBlock = { lines: [], sectionBreaks: new Set() };
	const blocks = [block];
	let sectionBreak = false;
	for (const raw of s.split("\n")) {
		if (raw.includes(BLOCK_MARK)) {
			block = { lines: [], sectionBreaks: new Set() };
			blocks.push(block);
			sectionBreak = false;
			continue;
		}
		if (raw.startsWith(SECTION_MARK)) sectionBreak = true;
		let line = raw.replace(SECTION_MARK, "").replace(/\s+/g, " ").trim();
		if (!line) continue;
		// The marker can follow an arrow ("→ <badge> - Name x1" in an exchange list): match it anywhere, drop what precedes it.
		const q = line.match(new RegExp(`${QTY_MARK}(\\d+)${QTY_MARK}\\s*-?\\s*(.+)$`));
		if (q) line = `${q[2].trim()} x${q[1]}`;
		line = line.replaceAll(QTY_MARK, "").trim();
		if (sectionBreak) block.sectionBreaks.add(block.lines.length);
		block.lines.push(line);
		sectionBreak = false;
	}
	return blocks.filter((b) => b.lines.length > 0);
}

// ── Pieces ──

const LABELLED = /^-\s*([^:]{1,40}?)\s*:\s*(.*)$/;
/** A note line printed outside the labelled block ("※ Crafts 10 Draughts.", Spanish "• ..."). */
const NOTE_LINE = /^[※•]\s*(.+)$/;
/** The fairy-food line (owner 2026-12-15: not crafting data, dropped, no note), printed in English on every page ("Used as Fairy growth item (EXP: 203)"). */
const FAIRY_LINE = /^Used as Fairy growth item \(EXP:[^)]*\)$/i;

/** Between two "Name xN" options: "OR" or a lower-case "or" in English, a lower-case "o" in Spanish; the amount may carry thousands commas ("x1,000"). Only after an amount, so a name holding "o" ("Pan o queso") is not split. */
const OR_CONNECTOR = /(?<=\bx\s*[\d,]*\d)\s+(?:OR|or|o)\s+/;
const INGREDIENT_LINE = /^(?:\[[^\]]+\]|[^:\[\]]+?)\s+x\s*[\d,]*\d(?:\s+(?:OR|or|o)\s+(?:\[[^\]]+\]|[^:\[\]]+?)\s+x\s*[\d,]*\d)*$/;
/** The one-line ingredient summary above the lore ("Cooking Ingredients: Grain x5 + ...", Spanish "Ingredientes: [A] x5, ..."). */
const SUMMARY_LABEL = "(?:cooking ingredients|ingredients|crafting materials|materials|ingredientes|componentes|materiales)";
const SUMMARY_LINE = new RegExp(String.raw`^${SUMMARY_LABEL}\s*:\s*.+\bx\s*\d+`, "i");

/** The dashed summary lists bracketed item names with quantities joined by "+". */
const SUMMARY_ITEM = String.raw`\[[^\]]+\]\s+x\s*\d+(?:[.,]\d{3})*`;
const DASHED_SUMMARY_LINE = new RegExp(String.raw`^-\s*${SUMMARY_LABEL}\s*:\s*${SUMMARY_ITEM}(?:\s*\+\s*${SUMMARY_ITEM})+$`, "i");

/** A leading "Crafting Method: Simple Alchemy" (Spanish "Cómo obtener: Alquimia simple") above the lore: the method is already a note. */
const METHOD_MARK = "\u0003";
const METHOD_LINE = /^(?:crafting method|capture method|como fabricar|como capturar|como obtener)\s*:/i;

/** "Mineral Water x6 OR Purified Water x3" -> two options; null when the line is not such a list. */
export function parseSubstitutionLine(line: string): SubstitutionOption[] | null {
	let body = line.replace(/^-\s*/, "");
	const labelled = body.match(/^[^:]{1,40}:\s*(.*)$/);
	if (labelled) body = labelled[1];
	const parts = body.split(OR_CONNECTOR);
	if (parts.length < 2) return null;
	const options: SubstitutionOption[] = [];
	for (const part of parts) {
		const m = part.trim().match(/^(.+?)\s*x\s*(\d[\d,]*)$/i);
		if (!m) return null;
		options.push({ name: m[1].replace(/^\[(.*)\]$/, "$1").trim(), amount: Number(m[2].replaceAll(",", "")) });
	}
	return options;
}

/** The tooltip card only: the saved answer is a whole page, the comments and tabs start at `addon_info`. */
export function cardOf(html: string): string {
	const end = html.indexOf('<div class="addon_info');
	return end === -1 ? html : html.slice(0, end);
}

function headerFacts(card: string, blocks: string[][], lang: TooltipLang): TooltipFacts {
	const facts: TooltipFacts = {};
	// The type is the first line of the cell beside the icon ("Consumable"); a design shows "- Crafting Materials".
	const type = card.match(/<td class="titles_cell">\s*([^<]*?)\s*<br/i) ?? card.match(/<span class="category_text">([^<]*)<\/span>/i);
	if (type) {
		const t = decodeEntities(type[1]).replace(/^-\s*/, "").trim();
		if (t) facts.type = t;
	}
	const header = (blocks[0] ?? []).join("\n");
	const w = header.match(WEIGHT)?.[1];
	const weight = w === undefined ? undefined : parseWeightNumber(w);
	if (weight !== undefined) facts.weight = weight;
	const lines = blocks.flat();
	const t = TRADEABLE[lang];
	if (lines.some((l) => t.no.test(l))) facts.tradeable = false;
	else if (lines.some((l) => t.yes.test(l))) facts.tradeable = true;
	// `<div id="real_price">` is an empty template on an item that is not sold on the market; the filled one comes with the
	// price data the page ships as `real_item_prices={"prices"...` (the visible price text is worded differently in some Spanish pages, the data is not).
	if (/real_item_prices\s*=\s*\{"prices"/.test(card)) facts.onMarket = true;
	// "Possible substitution" shows a link `data-id="materialgroup--6507"`: the group number.
	const group = card.match(/materialgroup--(\d+)/);
	if (group) facts.substitutionGroup = Number(group[1]);
	return facts;
}

/** A label printed without its dash ("How to Obtain: ..." after "- Cooldown: 30 min"). */
const BARE_LABEL = /^([^\s:-][^:]{0,39}?)\s*:\s*(.*)$/;
const LABEL_ONLY = /^-\s*([^:]{1,40})$/;
type OriginalLabels = { duration?: string; cooldown?: string; notes: Record<string, string[]> };
/** The labels kept as a note: the splitter prints the English one, the text keeps the page's own words. */
const NOTE_LABELS: Partial<Record<Canonical, string>> = { "crafting method": "Crafting Method", "capture method": "Capture Method" };

/**
 * Rewrites a block's labels to the English ones `parseGameDescription` knows and collects the
 * "Description" lines. Also: a "•" note (Spanish) becomes "※"; a label with no colon ("- Efecto")
 * counts as a label; so does a known one without its dash. Within a description, generic labels
 * need an HTML section break. A set-effect heading is specific enough to stand on its own.
 * Ingredient lines under "How to Obtain" are dropped (the recipe files hold
 * them); the Spanish "Duration"/"Cooldown" labels are remembered so the text keeps them.
 */
function normaliseLabels(block: TooltipBlock, lang: TooltipLang, obtainIngredients: string[]): { lines: string[]; description: string[]; originals: OriginalLabels } {
	const out: string[] = [];
	const description: string[] = [];
	const originals: OriginalLabels = { notes: {} };
	let current: Canonical | null = null;
	for (let i = 0; i < block.lines.length; i++) {
		let line = block.lines[i];
		if (line.startsWith("•")) line = `※ ${line.slice(1).trim()}`;
		if (line.startsWith("※")) {
			current = null;
			out.push(line);
			continue;
		}
		// A one-line quest reward can interrupt a description. The next paragraph
		// resumes the weapon's upgrade instructions, outside the acquisition text.
		if (current === "description" && !block.sectionBreaks.has(i) && block.sectionBreaks.has(i + 2) && !block.sectionBreaks.has(i + 1)) {
			const heading = line.match(BARE_LABEL);
			if (heading && !heading[2] && canonicalOf(heading[1], lang) === "obtain") {
				out.push(`- How to Obtain: ${block.lines[++i]}`);
				continue;
			}
		}
		const allowsBare: boolean = current !== "description" || block.sectionBreaks.has(i) || isSetEffectLine(line, lang);
		const bare: RegExpMatchArray | null = allowsBare ? line.match(BARE_LABEL) : null;
		const m: RegExpMatchArray | null = line.match(LABELLED) ?? line.match(LABEL_ONLY) ?? (bare && canonicalOf(bare[1], lang) ? bare : null);
		const canonical: Canonical | undefined = m ? canonicalOf(m[1], lang) : undefined;
		if (m && canonical) {
			current = canonical;
			if (canonical === "description") {
				if (m[2]) description.push(m[2]);
				continue;
			}
			if (canonical === "exchange") {
				// An exchange line (also a set bonus or a bare "xN" quantity line) is a use of the item: it goes under Usage with its own label ("Intercambiar 100: ...").
				current = "usage";
				out.push(`- Usage: ${m[1]}${m[2] ? `: ${m[2]}` : ""}`);
				continue;
			}
			if (canonical === "duration" || canonical === "cooldown") originals[canonical] = m[1];
			const noteLabel = NOTE_LABELS[canonical];
			if (noteLabel) (originals.notes[noteLabel] ??= []).push(m[1]);
			out.push(`- ${ENGLISH_LABEL[canonical]}: ${m[2] ?? ""}`.trimEnd());
			continue;
		}
		if (line.startsWith("- ")) {
			current = null;
			out.push(line);
		} else if (current === "description") description.push(line);
		else if (current === "obtain" && INGREDIENT_LINE.test(line)) obtainIngredients.push(lang === "es" ? unbracket(line) : line);
		else out.push(line);
	}
	return { lines: out, description, originals };
}

/** Blocks that carry no item text: binding and transaction, substitution, knowledge, market, buy/sell price. */
const SKIPPED_BLOCK =
	/^(?:caphras enhancement|mejora de caphras|-\s*(?:enhancement type|tipo de refuerzo)\s*:|normal enhance|perfect enhance|next level|mejora normal|mejora perfecta|siguiente nivel|-\s*(?:durability|durabilidad)$|item exchange list|lista de intercambios|using the item will apply|el efecto se activa al usarlo|bound when|objeto\(s\) ligado|possible substitution|posible sustituci|knowledge|conocimientos?|related knowledge|in-game market price|precio de mercado|buy price|precio de compra)/i;
const USAGE_EFFECT = /^(?:usage effect|efecto de uso)\s*:?$/i;
/**
 * The effect blocks an equipment page prints after its description: "Item Effect" (Spanish "Efecto de objeto"),
 * a set bonus ("Efecto de conjunto (2 piezas)") or an enhancement list ("- Enhancement Effect" / "- Efecto de mejora").
 * Their lines are effect text, not story: they go to the effect list.
 */
const ITEM_EFFECT_HEAD = /^(?:item effect|efecto de objeto)\s*:?$/i;
const EFFECT_BLOCK = /^(?:item effect|efecto de objeto|-\s*(?:enhancement effect|efecto de mejora))/i;
/** An "NPC:" title over one line that is the item's own name (an installable object: the NPC it spawns is itself). */
const NPC_TITLE = /^npc\s*:?$/i;
/** An equipment page's enhancement slots: a title ("Enhancement", "Reforzar") over "- Empty Slot" lines. */
const isSlotBlock = (lines: string[]): boolean => lines.length > 1 && lines.slice(1).every((l) => /^-\s*(?:empty slot|ranura vac[ií]a)/i.test(l));
const isSkippedBlock = (lines: string[], lang: TooltipLang): boolean =>
	SKIPPED_BLOCK.test(lines[0]) || isSlotBlock(lines) || lines.some((l) => TRADEABLE[lang].no.test(l) || TRADEABLE[lang].yes.test(l));
const labelOf = (l: string): string | undefined => (l.match(LABELLED) ?? l.match(LABEL_ONLY))?.[1];
const hasLabels = (lines: string[]): boolean => lines.some((l) => labelOf(l) !== undefined);
/** A block holding a label the table knows. An enhancement-slot block ("- Empty Slot") has labelled-looking lines but no known label. */
const hasKnownLabel = (lines: string[], lang: TooltipLang): boolean => lines.some((l) => { const k = labelOf(l); return k !== undefined && canonicalOf(k, lang) !== undefined; });

/**
 * Strips the square brackets the Spanish pages put round item names. A name that itself starts with a bracket
 * ("[[Elección] Evento - X]") keeps its inner pair. A bracket the page forgot to close is closed by the next
 * name's opening one (or the line's end); a stray closing bracket is dropped. Every bracket pair is removed, so no lone bracket is left.
 */
export function unbracket(line: string): string {
	let out = "";
	let open = false;
	let inner = 0;
	let justOpened = false;
	for (const c of line) {
		const wasJustOpened = justOpened;
		justOpened = false;
		if (c === "[") {
			if (open && (inner > 0 || wasJustOpened)) {
				inner++;
				out += c;
			} else {
				open = true;
				inner = 0;
				justOpened = true;
			}
		} else if (c === "]") {
			if (inner > 0) {
				inner--;
				out += c;
			} else open = false;
		} else out += c;
	}
	return out;
}

// ── The parser ──

export function parseTooltip(fullHtml: string, lang: TooltipLang, split: GameDescriptionSplitter): TooltipParse {
	const empty: TooltipParse = { ok: false, facts: {}, text: {}, substitutions: [], unknownLabels: [], usageEffect: [] };
	if (fullHtml.length < 40) return { ...empty, reason: "empty answer" };
	const html = cardOf(fullHtml);
	const idMatch = html.match(/ID:\s*(\d+)/);
	const nameMatch = html.match(/id="item_name"[^>]*>([\s\S]*?)<\/div>/i);
	if (!idMatch || !nameMatch) return { ...empty, reason: "no item header (not a tooltip)" };

	const name = decodeEntities(nameMatch[1].replace(/<[^>]+>/g, "")).trim();
	const gradeMatch = html.match(/class="item_title\s+item_grade_(\d+)"/i);
	const blocks = readBlocks(html);
	const facts = headerFacts(html, blocks.map((block) => block.lines), lang);

	const usageEffect: string[] = [];
	const body: TooltipBlock[] = [];
	const effectBlocks: string[] = [];
	const npcNotes: string[] = [];
	const bareName = (s: string): string => strip(s.replace(/^-\s*/, "").replace(/[\[\]]/g, ""));
	for (const block of blocks.slice(1)) {
		const b = block.lines;
		if (isSkippedBlock(b, lang)) continue;
		if (USAGE_EFFECT.test(b[0])) usageEffect.push(...b.slice(1));
		else if (NPC_TITLE.test(b[0]) && b.length > 1) {
			// A title over the item's own name repeats the header: dropped. A different name (the placed object's own name)
			// is said nowhere else on the page: it stays, as a note in the page's own words.
			for (const l of b.slice(1)) if (bareName(l) !== bareName(name)) npcNotes.push(`${b[0].replace(/\s*:?$/, "")}: ${l.replace(/^-\s*/, "")}`);
		}
		else if (EFFECT_BLOCK.test(b[0]) || isSetEffectLine(b[0], lang)) effectBlocks.push(...b.map((l, k) => (k === 0 && ITEM_EFFECT_HEAD.test(l) ? "" : l.replace(/^-\s*/, ""))).filter((l) => l !== ""));
		else body.push(block);
	}
	// The first block with a known label; a page with none keeps the first block that merely looks labelled.
	const known = body.findIndex((b) => hasKnownLabel(b.lines, lang));
	const labelledAt = known !== -1 ? known : body.findIndex((b) => hasLabels(b.lines));
	const text: ItemText = {};
	const unknownLabels: string[] = [];
	const substitutions: SubstitutionOption[][] = [];
	const obtainIngredients: string[] = [];
	const leadParts: string[] = [];
	const loreParts: string[] = [];
	const looseNotes: string[] = [];

	body.forEach((block, i) => {
		const { lines } = block;
		if (i === labelledAt) {
			const { lines: normalised, description, originals } = normaliseLabels(block, lang, obtainIngredients);
			const parsed = split(normalised.join("\n"));
			unknownLabels.push(...parsed.unknownLabels);
			if (parsed.text.description) leadParts.push(parsed.text.description);
			leadParts.push(...description);
			if (parsed.text.effect) {
				text.effect = parsed.text.effect.map((l) =>
					l.replace(/^(Duration|Cooldown):/, (_, k: string) => `${originals[k === "Duration" ? "duration" : "cooldown"] ?? k}:`),
				);
			}
			if (parsed.text.obtain) {
				text.obtain = parsed.text.obtain;
				// Jar of Plenty repeats the same method for two recipes whose ingredients live in processing.json.
				if (idMatch[1] === "821474") text.obtain = text.obtain.replace(/^(.+) \1$/, "$1");
			}
			if (parsed.text.notes) {
				text.notes = parsed.text.notes.map((n) => {
					for (const [english, queue] of Object.entries(originals.notes)) {
						if (n.startsWith(`${english}: `) && queue.length > 0) return `${queue.shift()}: ${n.slice(english.length + 2)}`;
					}
					return n;
				});
			}
			for (const l of lines) {
				const options = parseSubstitutionLine(l);
				if (options) substitutions.push(options);
			}
		} else {
			// A leading method line is marked: it is dropped below only when its value is already in the parsed text.
			// A "※" / "•" line outside the labelled block is a note the page printed again under the summary (or for the first time): it moves to the notes.
			// The fairy-food line is dropped (owner, 2026-12-15): not story, not crafting data, and no note.
			for (const l of lines) {
				const note = l.match(NOTE_LINE);
				if (note) looseNotes.push(note[1].trim());
			}
			const kept = lines.filter((l) => !SUMMARY_LINE.test(l) && !DASHED_SUMMARY_LINE.test(l) && !NOTE_LINE.test(l) && !FAIRY_LINE.test(l)).map((l, k) => (k === 0 && METHOD_LINE.test(strip(l)) ? `${METHOD_MARK}${l}` : l));
			if (kept.length === 0) return;
			if (labelledAt === -1 ? i === 0 : i < labelledAt) leadParts.push(kept.join("\n"));
			else loreParts.push(kept.join("\n"));
		}
	});

	// A method line ("Crafting Method: Simple Alchemy") is a duplicate when its value is already in the notes, description,
	// effect or obtain text: drop it. Otherwise it is the only place the page says it, so it stays in the lore as it was.
	const haystack = strip(
		[...leadParts, ...(text.notes ?? []), ...(text.effect ?? []), text.obtain ?? ""]
			.join("\n")
			.split("\n")
			.filter((l) => !l.startsWith(METHOD_MARK))
			.join("\n")
			.replace(/[\[\]]/g, ""),
	);
	const settleMethod = (part: string): string =>
		part
			.split("\n")
			.filter((l) => {
				if (!l.startsWith(METHOD_MARK)) return true;
				const value = strip(l.slice(METHOD_MARK.length).replace(/^[^:]*:/, "").replace(/[\[\]]/g, ""));
				return value !== "" && !haystack.includes(value);
			})
			.map((l) => (l.startsWith(METHOD_MARK) ? l.slice(METHOD_MARK.length) : l))
			.join("\n");
	const settled = (parts: string[]): string[] => parts.map(settleMethod).filter((p) => p !== "");
	const leadSettled = settled(leadParts);
	const loreSettled = settled(loreParts);
	if (leadSettled.length > 0) text.description = leadSettled.join("\n");
	if (loreSettled.length > 0) text.lore = loreSettled.join("\n\n");

	// The "Usage effect" block goes after the main effect lines. Its first line is usually the buff
	// name, which repeats the item's name ("Beer", "[Party] Elixir of Life"): that line is dropped.
	const lowerName = name.toLowerCase();
	const usageLines = usageEffect.filter((l) => !l.toLowerCase().includes(lowerName));
	if (usageLines.length > 0) text.effect = [...(text.effect ?? []), ...usageLines];
	if (effectBlocks.length > 0) text.effect = [...(text.effect ?? []), ...effectBlocks];
	// A loose note is added unless the notes already say it (same words, ignoring case, accents and punctuation).
	const sameWords = (s: string): string => strip(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const said = new Set((text.notes ?? []).map(sameWords));
	const addedNotes: string[] = [];
	for (const n of looseNotes) {
		if (said.has(sameWords(n))) continue;
		said.add(sameWords(n));
		addedNotes.push(n);
	}
	if (addedNotes.length > 0) text.notes = [...(text.notes ?? []), ...addedNotes];
	if (npcNotes.length > 0) text.notes = [...(text.notes ?? []), ...npcNotes];

	// Spanish text shows the game's item names in square brackets ("[Name]"): the panel shows them bare.
	if (lang === "es") {
		// The page sometimes drops a bracket: an opening one ("Pendiente de ballena]", put back at the line start) or a closing one
		// ("[Lingote de plomo (Fundir), [Disolvente]": the next "[" closes the open name). `unbracket` strips the pairs and tolerates both.
		const bare = (s: string): string =>
			s
				.split("\n")
				.map((l) => unbracket(l.replace(/^([^\[\]]+\])/, "[$1")))
				.join("\n");
		if (text.description) text.description = bare(text.description);
		if (text.effect) text.effect = text.effect.map(bare);
		if (text.obtain) text.obtain = bare(text.obtain);
		if (text.notes) text.notes = text.notes.map(bare);
		if (text.lore) text.lore = bare(text.lore);
	}

	// A lore that only repeats the description says nothing more.
	if (text.lore !== undefined && text.lore === text.description) delete text.lore;

	return {
		ok: true,
		id: Number(idMatch[1]),
		name,
		grade: gradeMatch ? Number(gradeMatch[1]) : undefined,
		facts,
		text,
		substitutions,
		obtainIngredients,
		unknownLabels,
		usageEffect,
	};
}
