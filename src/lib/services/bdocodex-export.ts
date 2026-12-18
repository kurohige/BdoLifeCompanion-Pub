/**
 * Pure logic for scripts/export_bdocodex_recipes.mjs (docs/WORKSHOP_CRAFTING_DESIGN.md, phase P).
 * No network, no file access: the script does the I/O, this file decides. Node runs it directly
 * (type stripping), so only erasable TypeScript syntax is used here (no enums, no parameter properties).
 */

// ---- robots.txt ---------------------------------------------------------------

export interface RobotsRule {
	allow: boolean;
	path: string;
}
export interface RobotsGroup {
	agents: string[];
	rules: RobotsRule[];
}
export interface RobotsDecision {
	allowed: boolean;
	/** The agent line the decision came from ("*" when no named group matched, "" when no group applies). */
	group: string;
	/** The rule that decided it, or null when nothing matched (allowed by default). */
	rule: RobotsRule | null;
}

/** Parse robots.txt into groups. Consecutive User-agent lines share the rules that follow them. */
export function parseRobots(text: string): RobotsGroup[] {
	const groups: RobotsGroup[] = [];
	let current: RobotsGroup | null = null;
	let lastWasAgent = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/#.*$/, "").trim();
		if (!line) continue;
		const colon = line.indexOf(":");
		if (colon < 0) continue;
		const field = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (field === "user-agent") {
			if (!current || !lastWasAgent) {
				current = { agents: [], rules: [] };
				groups.push(current);
			}
			current.agents.push(value.toLowerCase());
			lastWasAgent = true;
		} else if (field === "allow" || field === "disallow") {
			lastWasAgent = false;
			if (!current) continue;
			// An empty Disallow means "nothing is disallowed": keep it out of the rule list.
			if (value === "") continue;
			current.rules.push({ allow: field === "allow", path: value });
		} else {
			lastWasAgent = false;
		}
	}
	return groups;
}

function ruleMatches(rulePath: string, path: string): boolean {
	// "*" matches any run of characters, a trailing "$" anchors the end.
	const anchored = rulePath.endsWith("$");
	const body = anchored ? rulePath.slice(0, -1) : rulePath;
	const re = new RegExp("^" + body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
	return re.test(path);
}

/**
 * Decide whether `path` (with query string) may be fetched.
 * `agentToken` is the product token of our user agent, e.g. "BdoLifeCompanion-export".
 * A group applies when one of its agent names is contained in the token (case-insensitive);
 * if none does, the "*" group applies. The longest matching rule wins, Allow wins a tie.
 */
export function isAllowed(groups: RobotsGroup[], agentToken: string, path: string): RobotsDecision {
	const token = agentToken.toLowerCase();
	let chosen = groups.filter((g) => g.agents.some((a) => a !== "*" && a !== "" && token.includes(a)));
	let label = "";
	if (chosen.length > 0) {
		label = chosen.flatMap((g) => g.agents).find((a) => a !== "*" && token.includes(a)) ?? "";
	} else {
		chosen = groups.filter((g) => g.agents.includes("*"));
		label = chosen.length > 0 ? "*" : "";
	}
	let best: RobotsRule | null = null;
	for (const g of chosen) {
		for (const r of g.rules) {
			if (!ruleMatches(r.path, path)) continue;
			if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) best = r;
		}
	}
	return { allowed: best ? best.allow : true, group: label, rule: best };
}

/** Check every path; returns the ones that are denied (empty array means go ahead). */
export function robotsViolations(robotsText: string, agentToken: string, paths: string[]): Array<{ path: string; decision: RobotsDecision }> {
	const groups = parseRobots(robotsText);
	const out: Array<{ path: string; decision: RobotsDecision }> = [];
	for (const path of paths) {
		const decision = isAllowed(groups, agentToken, path);
		if (!decision.allowed) out.push({ path, decision });
	}
	return out;
}

// ---- DataTables paging --------------------------------------------------------

/** Start offsets (iDisplayStart) needed to read `total` rows in pages of `pageSize`. */
export function pageStarts(total: number, pageSize: number): number[] {
	if (!Number.isFinite(total) || total <= 0) return [];
	if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error(`page size must be a positive integer, got ${pageSize}`);
	const starts: number[] = [];
	for (let s = 0; s < total; s += pageSize) starts.push(s);
	return starts;
}

/** Rows in the page that starts at `start` (the last page is shorter). */
export function pageLength(total: number, pageSize: number, start: number): number {
	return Math.max(0, Math.min(pageSize, total - start));
}

/** Rows of a DataTables response: `aaData` (classic) or `data` (newer). Null when neither is an array. */
export function extractRows(json: unknown): unknown[] | null {
	if (!json || typeof json !== "object") return null;
	const o = json as Record<string, unknown>;
	if (Array.isArray(o.aaData)) return o.aaData;
	if (Array.isArray(o.data)) return o.data;
	return null;
}

/** The total a DataTables response reports (iTotalRecords, else recordsTotal), or null. */
export function extractTotal(json: unknown): number | null {
	if (!json || typeof json !== "object") return null;
	const o = json as Record<string, unknown>;
	for (const k of ["iTotalRecords", "recordsTotal"]) {
		const v = o[k];
		const n = typeof v === "string" ? Number(v) : v;
		if (typeof n === "number" && Number.isFinite(n)) return n;
	}
	return null;
}

// ---- URLs ----------------------------------------------------------------------

/** Replace {name} placeholders. Throws when a placeholder has no value. */
export function fillTemplate(template: string, vars: Record<string, string | number>): string {
	return template.replace(/\{(\w+)\}/g, (_m, key: string) => {
		if (!(key in vars)) throw new Error(`template "${template}" needs {${key}}`);
		return String(vars[key]);
	});
}

/** Path plus query of a URL, which is what robots.txt rules are matched against. */
export function robotsPathOf(url: string): string {
	const u = new URL(url);
	return u.pathname + u.search;
}

// ---- endpoint config -----------------------------------------------------------

export interface EndpointDetail {
	/** Row index holding the id, e.g. 0 for [id, icon, name, ...]. */
	idIndex: number;
	/** e.g. "https://bdocodex.com/tip.php?id=mrecipe--{id}&l={lang}&nf=on" */
	urlTemplate: string;
	ext: string;
}
export interface Endpoint {
	name: string;
	confirmed: boolean;
	/** The URL fetched by --probe (small page for a list). */
	probeUrl: string;
	/** Full-list URL with {start}, {length}, {lang}. Present on list endpoints. */
	listUrlTemplate?: string;
	pageSize?: number;
	detail?: EndpointDetail;
	notes?: string;
}
export interface EndpointConfig {
	endpoints: Endpoint[];
}

/** Returns a list of problems (empty when the config is usable). */
export function validateEndpointConfig(config: unknown): string[] {
	const problems: string[] = [];
	if (!config || typeof config !== "object" || !Array.isArray((config as EndpointConfig).endpoints)) {
		return ["config needs an \"endpoints\" array"];
	}
	const seen = new Set<string>();
	for (const [i, e] of (config as EndpointConfig).endpoints.entries()) {
		const at = `endpoints[${i}]`;
		if (!e || typeof e.name !== "string" || !e.name) {
			problems.push(`${at}: name missing`);
			continue;
		}
		if (seen.has(e.name)) problems.push(`${at}: duplicate name "${e.name}"`);
		seen.add(e.name);
		if (typeof e.confirmed !== "boolean") problems.push(`${e.name}: "confirmed" must be true or false`);
		if (typeof e.probeUrl !== "string" || !/^https:\/\/bdocodex\.com\//.test(e.probeUrl)) problems.push(`${e.name}: probeUrl must be an https://bdocodex.com/ URL`);
		if (e.listUrlTemplate !== undefined) {
			for (const k of ["start", "length", "lang"]) {
				if (!e.listUrlTemplate.includes(`{${k}}`)) problems.push(`${e.name}: listUrlTemplate lacks {${k}}`);
			}
			if (!e.pageSize || e.pageSize <= 0) problems.push(`${e.name}: pageSize needed with listUrlTemplate`);
		}
		if (e.detail) {
			if (!Number.isInteger(e.detail.idIndex) || e.detail.idIndex < 0) problems.push(`${e.name}: detail.idIndex must be a row index`);
			if (!e.detail.urlTemplate?.includes("{id}")) problems.push(`${e.name}: detail.urlTemplate lacks {id}`);
		}
	}
	return problems;
}

/** The endpoint to export, or an Error explaining why not (unknown, unconfirmed, or not a list). */
export function selectExportEndpoint(config: EndpointConfig, name: string): Endpoint {
	const e = config.endpoints.find((x) => x.name === name);
	if (!e) throw new Error(`no endpoint named "${name}". Known: ${config.endpoints.map((x) => x.name).join(", ")}`);
	if (!e.confirmed) {
		throw new Error(`endpoint "${name}" is not confirmed. Run --probe, then ask the main session to confirm it in scripts/bdocodex-endpoints.json.`);
	}
	if (!e.listUrlTemplate || !e.pageSize) throw new Error(`endpoint "${name}" has no listUrlTemplate/pageSize, so it cannot be exported as a list`);
	return e;
}

/** Ids from list rows, using the detail idIndex. Skips rows without a usable id; keeps order, drops duplicates. */
export function idsFromRows(rows: unknown[], idIndex: number): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const row of rows) {
		const cell = Array.isArray(row) ? row[idIndex] : (row as Record<string, unknown> | null)?.[String(idIndex)];
		if (cell === undefined || cell === null) continue;
		// A cell may be a bare id or HTML containing one; take the first run of digits.
		const m = String(cell).match(/\d+/);
		if (!m || seen.has(m[0])) continue;
		seen.add(m[0]);
		out.push(m[0]);
	}
	return out;
}

// ---- probe summary -------------------------------------------------------------

export interface ProbeInput {
	name: string;
	url: string;
	status: number | null;
	contentType: string;
	body: string;
	error?: string;
}
export interface ProbeSummary {
	name: string;
	url: string;
	status: number | null;
	contentType: string;
	bytes: number;
	kind: "json" | "html" | "text" | "error";
	keys: string[];
	rowCount: number | null;
	totalRecords: number | null;
	firstRows: string[];
	htmlTitle: string | null;
	error?: string;
}

export function shorten(text: string, max = 160): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

export function summarizeResponse(input: ProbeInput): ProbeSummary {
	const base = {
		name: input.name,
		url: input.url,
		status: input.status,
		contentType: input.contentType,
		bytes: new TextEncoder().encode(input.body).length,
		keys: [] as string[],
		rowCount: null as number | null,
		totalRecords: null as number | null,
		firstRows: [] as string[],
		htmlTitle: null as string | null,
	};
	if (input.error) return { ...base, kind: "error", error: input.error };
	const trimmed = input.body.trimStart();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			const json: unknown = JSON.parse(trimmed);
			const rows = extractRows(json) ?? (Array.isArray(json) ? json : null);
			return {
				...base,
				kind: "json",
				keys: json && typeof json === "object" && !Array.isArray(json) ? Object.keys(json) : [],
				rowCount: rows ? rows.length : null,
				totalRecords: extractTotal(json),
				firstRows: rows ? rows.slice(0, 3).map((r) => shorten(JSON.stringify(r))) : [],
			};
		} catch {
			// fall through: looked like JSON but is not
		}
	}
	if (/<html|<!doctype|<body|<table|<div/i.test(trimmed)) {
		const title = input.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
		return { ...base, kind: "html", htmlTitle: title ? shorten(title[1]) : null, firstRows: [shorten(input.body.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " "), 240)] };
	}
	return { ...base, kind: "text", firstRows: [shorten(input.body, 240)] };
}

export function renderSummaryMarkdown(date: string, summaries: ProbeSummary[], notes: string[] = []): string {
	const lines: string[] = [`# bdocodex probe, ${date}`, ""];
	for (const n of notes) lines.push(n, "");
	for (const s of summaries) {
		lines.push(`## ${s.name}`, "");
		lines.push(`- URL: ${s.url}`);
		lines.push(`- Status: ${s.status ?? "no response"}`);
		lines.push(`- Content type: ${s.contentType || "(none)"}`);
		lines.push(`- Bytes: ${s.bytes}`);
		lines.push(`- Parsed as: ${s.kind}${s.kind === "json" ? " (valid JSON)" : ""}`);
		if (s.error) lines.push(`- Error: ${s.error}`);
		if (s.kind === "json") {
			lines.push(`- Top-level keys: ${s.keys.length ? s.keys.join(", ") : "(none, not an object)"}`);
			lines.push(`- Row count: ${s.rowCount ?? "n/a"}`);
			lines.push(`- iTotalRecords: ${s.totalRecords ?? "n/a"}`);
		}
		if (s.htmlTitle) lines.push(`- HTML title: ${s.htmlTitle}`);
		if (s.firstRows.length) {
			lines.push(s.kind === "json" ? "- First rows:" : "- Start of content:");
			for (const r of s.firstRows) lines.push(`  - \`${r.replace(/`/g, "'")}\``);
		}
		lines.push("");
	}
	return lines.join("\n");
}
