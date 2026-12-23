/**
 * Splits the game's one-string item description into the parts the panel shows
 * (docs/ITEM_DATA_DESIGN.md, "text.<lang>.json"). Pure; the import script runs this file
 * directly under Node (type stripping), so it imports types only.
 *
 * The gathering dump holds a description and its labelled lines in one string:
 *
 *   An ordinary HP potion.            <- the lead: `description`
 *   - Usage: Recover HP or craft ...  <- `effect` (usage notes go under Effect)
 *   - Effects:                           (label with the text on the next line)
 *   Recover 150 HP                    <- `effect`
 *   - Duration: Instant               <- `effect`, kept with its label
 *   - How to Obtain: Purchase ...     <- `obtain`
 *   ※ Consuming this item ...         <- `notes`
 *
 * Ingredient lists are not stored (the recipe files are the source for those). Every other
 * line, known or not, lands in `notes` verbatim, so nothing is lost silently.
 */
import type { ItemFacts, ItemText } from "../models/item-info.ts";

type Kind = "effect" | "effect-labelled" | "obtain" | "skip" | "note";

// Lower-cased label -> where its text goes. "usage #2" and "materials for x10" are matched by pattern below.
const LABELS: Record<string, Kind> = {
	usage: "effect",
	effects: "effect",
	effect: "effect",
	"special function": "effect",
	"how to use": "effect",
	duration: "effect-labelled",
	cooldown: "effect-labelled",
	"how to obtain": "obtain",
	ingredients: "skip",
	"crafting materials": "skip",
	"alternative ingredient": "skip",
	"for mass processing": "skip",
};

function labelKind(label: string): Kind | null {
	const key = label.toLowerCase();
	if (key in LABELS) return LABELS[key];
	if (/^usage #\d+$/.test(key)) return "effect";
	if (/^materials for x\d+$/.test(key) || /manufacture materials$/.test(key)) return "skip";
	// A shared rate table ("<Currency> Exchange Rates:" and its lines) is the same text on every item of a kind: not the item's own.
	if (/ exchange rates$/.test(key)) return "skip";
	if (key === "crafting method" || key === "capture method" || key === "able to enhance") return "note";
	return null;
}

interface Section {
	kind: Kind;
	label: string;
	lines: string[];
}

export interface ParsedDescription {
	text: ItemText;
	/** Lines in the ingredient-style blocks that were left out on purpose. */
	skipped: number;
	/** "- " lines whose label the table does not know; kept in `notes`. */
	unknownLabels: string[];
}

const ENTITIES: Record<string, string> = { "&lsquo;": "'", "&rsquo;": "'", "&ldquo;": '"', "&rdquo;": '"', "&quot;": '"', "&apos;": "'", "&amp;": "&", "&nbsp;": " " };

/** The dump leaves a few HTML entities in its text ("&lsquo;Queen of Spices&lsquo;"): show the characters. Angle brackets stay: "<Eldest Spirit>" is the game's own text. */
export function decodeGameEntities(s: string): string {
	return s.replace(/&(?:lsquo|rsquo|ldquo|rdquo|quot|apos|amp|nbsp);/g, (m) => ENTITIES[m]);
}

/** `{KeyBind:Manufacture}` is the game's placeholder for a key; show it as `[Manufacture]`. */
export function cleanGameText(raw: string): string {
	return decodeGameEntities(raw.replace(/\{KeyBind:([^}]*)\}/g, "[$1]")).replace(/\s+$/g, "");
}

export function parseGameDescription(raw: string): ParsedDescription {
	const lines = cleanGameText(raw)
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	// Gathering records such as Smoked Food start directly with an undashed effect.
	if (/^Effects?\s*:/i.test(lines[0] ?? "")) lines[0] = "- " + lines[0];

	const lead: string[] = [];
	const sections: Section[] = [];
	const unknownLabels: string[] = [];

	for (const line of lines) {
		if (line.startsWith("※")) {
			sections.push({ kind: "note", label: "", lines: [line.slice(1).trim()] });
			continue;
		}
		if (line.startsWith("- ")) {
			const body = line.slice(2).trim();
			const m = body.match(/^([^:]{1,40}?)\s*:\s*(.*)$/);
			const kind = m ? labelKind(m[1]) : null;
			if (m && kind) {
				sections.push({ kind, label: m[1], lines: m[2] ? [m[2]] : [] });
			} else {
				if (m && !/[{[]/.test(m[1]) && m[1].split(" ").length <= 5) unknownLabels.push(m[1]);
				sections.push({ kind: "note", label: "", lines: [body] });
			}
			continue;
		}
		// A plain line: a continuation of the open section, or part of the lead.
		const open = sections[sections.length - 1];
		if (open) open.lines.push(line);
		else lead.push(line);
	}

	const text: ItemText = {};
	const effect: string[] = [];
	const notes: string[] = [];
	const obtain: string[] = [];
	let skipped = 0;

	for (const s of sections) {
		if (s.kind === "skip") {
			skipped += s.lines.length;
		} else if (s.kind === "effect") {
			effect.push(...s.lines);
		} else if (s.kind === "effect-labelled") {
			// The value is one line; what follows it ("Clover items share a cooldown.") is a line of its own.
			if (s.lines.length > 0) effect.push(`${s.label}: ${s.lines[0]}`, ...s.lines.slice(1));
		} else if (s.kind === "obtain") {
			if (s.lines.length > 0) obtain.push(s.lines.join(" "));
		} else if (s.lines.length > 0) {
			notes.push(s.label ? `${s.label}: ${s.lines.join(" ")}` : s.lines.join(" "));
		}
	}

	if (lead.length > 0) text.description = lead.join("\n");
	if (effect.length > 0) text.effect = effect;
	if (obtain.length > 0) text.obtain = obtain.join(" ");
	if (notes.length > 0) text.notes = notes;
	return { text, skipped, unknownLabels };
}

/** True when a text entry has nothing the panel could show. */
export function isEmptyText(text: ItemText | undefined): boolean {
	return !text || !(text.description || text.effect?.length || text.obtain || text.notes?.length || text.lore);
}

/**
 * The text the panel shows for a game id: the entry of the loaded language file, or null.
 * A file that holds only some ids (a half-finished Spanish crawl) gives null for the rest, so
 * the panel shows its empty box. There is deliberately no fallback to another language.
 */
export function gameTextFor(file: Record<string, ItemText>, id: number | undefined): ItemText | null {
	if (id === undefined) return null;
	const entry = file[String(id)];
	return isEmptyText(entry) ? null : entry;
}

export interface ItemMeta {
	/** Sentence-case type, English only: the tooltip's type is stored in English, so the Spanish build leaves it out. */
	type?: string;
	/** Weight in LT, formatted for the locale; absent when the game states none, or zero. */
	weight?: string;
	tradeable?: boolean;
}

/** What the panel's meta line (type, weight, tradeable) can show for an item's facts. */
export function itemMeta(facts: ItemFacts | null | undefined, locale: string): ItemMeta {
	const meta: ItemMeta = {};
	if (!facts) return meta;
	if (facts.type && locale === "en") meta.type = facts.type.charAt(0).toUpperCase() + facts.type.slice(1).toLowerCase();
	if (typeof facts.weight === "number" && facts.weight > 0) {
		meta.weight = facts.weight.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	}
	if (typeof facts.tradeable === "boolean") meta.tradeable = facts.tradeable;
	return meta;
}

// ---- ingredient lists written inline ----

/** The words that open a list of "Name xN" items (English and Spanish). Matched case-insensitively except the skill name. */
const LIST_HEAD = new RegExp(
	[
		// "with the following materials if at least Alchemy Apprentice 1"
		String.raw`\b(?:with|and) the following (?:materials|ingredients)(?::| if at least [A-Z][A-Za-z]+ [A-Z][A-Za-z]+ \d+)?`,
		String.raw`\bwith the ingredients below\b:?`,
		String.raw`\bcon los siguientes (?:componentes|materiales|ingredientes):?`,
		String.raw`\bfundir los materiales necesarios:?`,
		// "Crafting Ingredients:", "Processing Materials #2", "Piece of Image Crafting Materials"
		String.raw`\b(?:Crafting|Processing) (?:Ingredients|Materials)(?: #\d+)?:?`,
	].join("|"),
	"i",
);

/** An amount ("x5", "x1,000") followed by what starts the next item: not a connector ("OR", "or", "and", "o", "y", "+"). */
const AFTER_AMOUNT = /(\bx\d+(?:,\d{3})*(?: \([^()]*\))?)(?:,)?[ \t]+(?!(?:OR|or|and|o|y)\b)(?=[A-Z\[\d"'¡¿ÁÉÍÓÚÑ])/g;
/** A section label inside a list: "Reform Stone (II):" or "Piedra del cambio II:" keeps the items after it on their own lines. */
const SECTION_LABEL = /(\((?:[IVX]+|\d+)\):|\b[IVX]{1,4}:)[ \t]+(?=[A-Z\[])/g;

/**
 * Puts one ingredient per line in a text that lists them inline ("… with the following materials
 * Fruit of Nature x1 Green Crystal x2 Dwarf Mushroom x3"). The game's tooltip lists them on separate
 * lines; the parsers join the lines with spaces, so the list is one string.
 *
 * Only a text with a list head (see LIST_HEAD) followed by at least two amounts is touched. After
 * the head, a line break goes after every amount that is followed by another name (the comma
 * between two items is dropped at the break). "A xN OR B xM" alternatives, names holding commas or
 * brackets, "x1,000" amounts and prose without a list head are left alone. No word is lost or
 * moved: removing whitespace and commas gives the same string before and after. Safe to run twice.
 */
export function splitIngredientLines(text: string): string {
	const head = LIST_HEAD.exec(text);
	if (!head) return text;
	// A translated introduction can continue past the list head on its own line.
	const [intro, ...rows] = text.split("\n");
	if (!/\bx\d+/.test(intro) && rows.length >= 2 && rows.every((row) => / x[\d,]+$/.test(row) && row.match(/\bx\d+/g)?.length === 1)) return text;
	const cut = head.index + head[0].length;
	const tail = text.slice(cut);
	if ((tail.match(/\bx\d+/g) ?? []).length < 2) return text;
	const items = tail
		.replace(/^[ \t]+/, "")
		.replace(AFTER_AMOUNT, "$1\n")
		// A second head later in the text starts its own list.
		.replace(new RegExp(LIST_HEAD.source, "gi"), (m) => `${m}\n`)
		.replace(SECTION_LABEL, "$1\n")
		// A break the text already holds stays one break.
		.replace(/[ \t]*\n[ \t]*/g, "\n");
	return `${text.slice(0, cut).replace(/[ \t]+$/, "")}\n${items.replace(/^\n+/, "")}`;
}

/** The tidy pass of an entry: entities decoded in every field, then `splitIngredientLines` over the `obtain` text and every note. */
export function splitInlineLists(text: ItemText): ItemText {
	const out: ItemText = { ...text };
	if (out.description) out.description = decodeGameEntities(out.description);
	if (out.lore) out.lore = decodeGameEntities(out.lore);
	if (out.effect) out.effect = out.effect.map(decodeGameEntities);
	if (out.obtain) out.obtain = decodeGameEntities(out.obtain);
	if (out.notes) out.notes = out.notes.map(decodeGameEntities);
	if (out.obtain) out.obtain = splitIngredientLines(out.obtain);
	if (out.notes) out.notes = out.notes.map(splitIngredientLines);
	return out;
}
