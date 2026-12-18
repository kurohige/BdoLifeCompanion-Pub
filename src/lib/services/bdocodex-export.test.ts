import { describe, it, expect } from "vitest";
import {
	parseRobots,
	isAllowed,
	robotsViolations,
	pageStarts,
	pageLength,
	extractRows,
	extractTotal,
	fillTemplate,
	robotsPathOf,
	validateEndpointConfig,
	selectExportEndpoint,
	idsFromRows,
	summarizeResponse,
	renderSummaryMarkdown,
	shorten,
	type EndpointConfig,
} from "./bdocodex-export";

const TOKEN = "BdoLifeCompanion-export";

// Hand-written, in the real shape: named agents share one Disallow, then "*" is open.
const REAL_SHAPE = `
# fixture, not fetched from the site
User-agent: Claude-Code
User-agent: ClaudeBot
User-agent: GPTBot
Disallow: /

User-agent: *
Allow: /
Disallow: /admin/
Crawl-delay: 1
`;

describe("robots.txt", () => {
	it("groups consecutive User-agent lines under one rule set", () => {
		const groups = parseRobots(REAL_SHAPE);
		expect(groups).toHaveLength(2);
		expect(groups[0].agents).toEqual(["claude-code", "claudebot", "gptbot"]);
		expect(groups[0].rules).toEqual([{ allow: false, path: "/" }]);
		expect(groups[1].agents).toEqual(["*"]);
	});

	it("allows our agent through the * group even though AI agents are denied", () => {
		const groups = parseRobots(REAL_SHAPE);
		const d = isAllowed(groups, TOKEN, "/query.php?a=mrecipes&l=us");
		expect(d.allowed).toBe(true);
		expect(d.group).toBe("*");
	});

	it("denies a named agent and honours the longest rule in *", () => {
		const groups = parseRobots(REAL_SHAPE);
		expect(isAllowed(groups, "Claude-Code/1.0", "/tip.php").allowed).toBe(false);
		expect(isAllowed(groups, TOKEN, "/admin/x").allowed).toBe(false);
	});

	it("denies when our own agent is named", () => {
		const text = "User-agent: BdoLifeCompanion\nDisallow: /\n\nUser-agent: *\nAllow: /\n";
		const v = robotsViolations(text, TOKEN, ["/tip.php?id=x", "/us/mrecipe/1/"]);
		expect(v).toHaveLength(2);
		expect(v[0].decision.group).toBe("bdolifecompanion");
	});

	it("denies everything when * is Disallow: / and allows when there is no group or empty Disallow", () => {
		expect(isAllowed(parseRobots("User-agent: *\nDisallow: /"), TOKEN, "/a").allowed).toBe(false);
		expect(isAllowed(parseRobots(""), TOKEN, "/a").allowed).toBe(true);
		expect(isAllowed(parseRobots("User-agent: *\nDisallow:"), TOKEN, "/a").allowed).toBe(true);
	});

	it("Allow wins a tie and wildcards and $ work", () => {
		const g = parseRobots("User-agent: *\nDisallow: /a\nAllow: /a\nDisallow: /*.json$");
		expect(isAllowed(g, TOKEN, "/abc").allowed).toBe(true);
		expect(isAllowed(g, TOKEN, "/x/list.json").allowed).toBe(false);
		expect(isAllowed(g, TOKEN, "/x/list.json?q=1").allowed).toBe(true);
	});

	it("reports no violations for allowed paths", () => {
		expect(robotsViolations(REAL_SHAPE, TOKEN, ["/query.php?a=items", "/us/mrecipe/1253/"])).toEqual([]);
	});
});

describe("paging", () => {
	it("computes start offsets and the short last page", () => {
		expect(pageStarts(10, 4)).toEqual([0, 4, 8]);
		expect(pageLength(10, 4, 8)).toBe(2);
		expect(pageStarts(8, 4)).toEqual([0, 4]);
		expect(pageLength(8, 4, 4)).toBe(4);
		expect(pageStarts(3, 25)).toEqual([0]);
	});
	it("handles empty totals and rejects a bad page size", () => {
		expect(pageStarts(0, 25)).toEqual([]);
		expect(pageStarts(Number.NaN, 25)).toEqual([]);
		expect(() => pageStarts(10, 0)).toThrow();
	});
	it("reads rows and totals from both DataTables shapes", () => {
		expect(extractRows({ aaData: [[1]] })).toEqual([[1]]);
		expect(extractRows({ data: [[2]] })).toEqual([[2]]);
		expect(extractRows({ x: 1 })).toBeNull();
		expect(extractTotal({ iTotalRecords: "120" })).toBe(120);
		expect(extractTotal({ recordsTotal: 7 })).toBe(7);
		expect(extractTotal({})).toBeNull();
	});
});

describe("urls", () => {
	it("fills templates and rejects a missing value", () => {
		expect(fillTemplate("a?s={start}&l={lang}", { start: 0, lang: "us" })).toBe("a?s=0&l=us");
		expect(() => fillTemplate("a?s={start}", {})).toThrow(/start/);
	});
	it("takes path and query for robots matching", () => {
		expect(robotsPathOf("https://bdocodex.com/query.php?a=items&l=us")).toBe("/query.php?a=items&l=us");
	});
});

const goodConfig = (): EndpointConfig => ({
	endpoints: [
		{
			name: "mrecipes",
			confirmed: false,
			probeUrl: "https://bdocodex.com/query.php?a=mrecipes&l=us&iDisplayStart=0&iDisplayLength=25",
			listUrlTemplate: "https://bdocodex.com/query.php?a=mrecipes&l={lang}&iDisplayStart={start}&iDisplayLength={length}",
			pageSize: 500,
			detail: { idIndex: 0, urlTemplate: "https://bdocodex.com/tip.php?id=mrecipe--{id}&l={lang}&nf=on", ext: "html" },
		},
	],
});

describe("endpoint config", () => {
	it("accepts a good config", () => {
		expect(validateEndpointConfig(goodConfig())).toEqual([]);
	});
	it("reports problems", () => {
		expect(validateEndpointConfig({})).toHaveLength(1);
		const c = goodConfig();
		c.endpoints[0].listUrlTemplate = "https://bdocodex.com/q?s={start}";
		c.endpoints[0].probeUrl = "http://elsewhere.test/x";
		c.endpoints.push({ ...c.endpoints[0] });
		const p = validateEndpointConfig(c).join("\n");
		expect(p).toMatch(/lacks \{length\}/);
		expect(p).toMatch(/lacks \{lang\}/);
		expect(p).toMatch(/probeUrl/);
		expect(p).toMatch(/duplicate/);
	});
	it("refuses to export an unconfirmed endpoint", () => {
		expect(() => selectExportEndpoint(goodConfig(), "mrecipes")).toThrow(/not confirmed/);
	});
	it("refuses an unknown name and accepts a confirmed list", () => {
		expect(() => selectExportEndpoint(goodConfig(), "nope")).toThrow(/no endpoint/);
		const c = goodConfig();
		c.endpoints[0].confirmed = true;
		expect(selectExportEndpoint(c, "mrecipes").name).toBe("mrecipes");
	});
	it("refuses a confirmed endpoint that is not a list", () => {
		const c = goodConfig();
		c.endpoints[0].confirmed = true;
		delete c.endpoints[0].listUrlTemplate;
		expect(() => selectExportEndpoint(c, "mrecipes")).toThrow(/cannot be exported/);
	});
	it("pulls unique ids out of rows", () => {
		const rows = [[1253, "<a>x</a>"], ["<a href='/us/mrecipe/77/'>77</a>"], [1253], [null], "bad"];
		expect(idsFromRows(rows, 0)).toEqual(["1253", "77"]);
	});
});

describe("probe summary", () => {
	it("summarises a DataTables response", () => {
		const body = JSON.stringify({ iTotalRecords: 321, aaData: [[1, "<i>a</i>", "One"], [2, "", "Two"], [3, "", "Three"], [4, "", "Four"]] });
		const s = summarizeResponse({ name: "l", url: "u", status: 200, contentType: "application/json", body });
		expect(s.kind).toBe("json");
		expect(s.keys).toEqual(["iTotalRecords", "aaData"]);
		expect(s.rowCount).toBe(4);
		expect(s.totalRecords).toBe(321);
		expect(s.firstRows).toHaveLength(3);
	});
	it("summarises HTML with its title", () => {
		const body = "<html><head><title>Recipe Processing/Heating</title></head><body><script>x()</script><div>Hello</div></body></html>";
		const s = summarizeResponse({ name: "p", url: "u", status: 200, contentType: "text/html", body });
		expect(s.kind).toBe("html");
		expect(s.htmlTitle).toBe("Recipe Processing/Heating");
		expect(s.firstRows[0]).not.toContain("x()");
	});
	it("treats broken JSON, plain text and errors honestly", () => {
		expect(summarizeResponse({ name: "a", url: "u", status: 200, contentType: "", body: "{oops" }).kind).toBe("text");
		expect(summarizeResponse({ name: "a", url: "u", status: 404, contentType: "", body: "Not found" }).kind).toBe("text");
		const e = summarizeResponse({ name: "a", url: "u", status: null, contentType: "", body: "", error: "timeout" });
		expect(e.kind).toBe("error");
		expect(e.error).toBe("timeout");
	});
	it("truncates long cells", () => {
		const s = shorten("x".repeat(500), 50);
		expect(s).toHaveLength(50);
		expect(s.endsWith("…")).toBe(true);
	});
	it("renders markdown with the key facts", () => {
		const body = JSON.stringify({ iTotalRecords: 5, aaData: [[1]] });
		const md = renderSummaryMarkdown("2026-12-13", [summarizeResponse({ name: "mrecipes", url: "https://x/y", status: 200, contentType: "application/json", body })]);
		expect(md).toContain("## mrecipes");
		expect(md).toContain("iTotalRecords: 5");
		expect(md).toContain("Status: 200");
	});
});
