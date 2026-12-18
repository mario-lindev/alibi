/**
 * The SonarQube adapter, against a small HTTP server on 127.0.0.1 that answers the Web API paths
 * the adapter calls the way SonarQube does: it filters, sorts and pages issues, refuses a page
 * size it does not allow, and knows a project, its rules and the analyses of its pull requests.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, test } from "node:test";
import { inspect } from "node:util";
import { DEFAULTS, type SonarConfig } from "../../src/config.ts";
import type { Clock, GateReading } from "../../src/types.ts";
import { effortToMinutes, htmlToText, Sonar, type FetchLike } from "../../src/world/sonar.ts";
import { steppingClock } from "../helpers/fixtures.ts";

const PROJECT = "acme_paperboy";
const TOKEN = "sqp_test_0123456789abcdef";
const SHA = "4f2a9c1d".repeat(5);
const EARLIER_SHA = "0b7e55aa".repeat(5);

const disposals: Array<() => Promise<void>> = [];
after(async () => {
  for (const dispose of disposals) await dispose();
});

/** An issue as SonarQube stores it. `pullRequest` and `resolved` say where it lives; they are not part of an answer. */
interface StoredIssue {
  readonly key: string;
  readonly rule: string;
  readonly component: string;
  readonly severity: string;
  readonly type: string;
  readonly message: string;
  readonly line?: number;
  readonly effort?: string;
  readonly pullRequest?: number;
  readonly resolved?: boolean;
}

interface Analysis {
  readonly sha: string;
  /** Whether the analysis has landed yet, asked on every request; it has when left out. */
  readonly landed?: () => boolean;
}

/** A rule as SonarQube describes it: in one piece, or in sections, or by its name alone. */
interface StoredRule {
  readonly name?: string;
  readonly htmlDesc?: string;
  readonly mdDesc?: string;
  readonly descriptionSections?: ReadonlyArray<{ key: string; content: string }>;
}

interface Gate {
  readonly status?: string;
  readonly conditions?: ReadonlyArray<{ metricKey: string; status: string; comparator?: string; actualValue?: string; errorThreshold?: string }>;
}

interface Answer {
  readonly status: number;
  readonly body: string;
}

/** What the fake SonarQube holds. Tests change it while the server runs. */
interface Project {
  issues: StoredIssue[];
  rules: Record<string, StoredRule>;
  /** The latest analysis of each pull request, by its number. */
  analyses: Record<string, Analysis>;
  /** Quality gates by pull request number, and `main` for the main branch. */
  gates: Record<string, Gate>;
  /** API paths that answer with exactly this, whatever is asked. */
  canned: Record<string, Answer>;
  /** When set, rules are only found within this organization, as on SonarQube Cloud. */
  organization: string;
}

interface Request {
  readonly path: string;
  readonly query: URLSearchParams;
  /** The request line's address, as sent. */
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

interface FakeSonar {
  readonly url: string;
  readonly project: Project;
  /** Every request received so far, in order. */
  readonly requests: Request[];
}

const json = (value: unknown): Answer => ({ status: 200, body: JSON.stringify(value) });
const refuse = (status: number, msg: string): Answer => ({ status, body: JSON.stringify({ errors: [{ msg }] }) });
const listed = (query: URLSearchParams, name: string): string[] | undefined => (query.get(name) === null ? undefined : (query.get(name) ?? "").split(","));

/** An issue as an answer shows it: without the fake's own notes on where it lives. */
const shown = ({ key, rule, component, severity, type, message, line, effort }: StoredIssue): unknown => ({ key, rule, component, severity, type, message, line, effort });

/** `api/issues/search`: the project's issues on main or on one pull request, filtered, sorted and paged. */
function searchIssues(project: Project, query: URLSearchParams): Answer {
  const pageSize = Number(query.get("ps") ?? "100");
  const page = Number(query.get("p") ?? "1");
  if (query.get("componentKeys") !== PROJECT) return refuse(404, "Component key not found");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) return refuse(400, "'ps' value must be between 1 and 500");
  const types = listed(query, "types");
  const severities = listed(query, "severities");
  const matching = project.issues
    .filter((issue) => String(issue.pullRequest ?? "") === (query.get("pullRequest") ?? ""))
    .filter((issue) => query.get("resolved") !== "false" || issue.resolved !== true)
    .filter((issue) => (types === undefined || types.includes(issue.type)) && (severities === undefined || severities.includes(issue.severity)));
  if (query.get("s") === "FILE_LINE") matching.sort((a, b) => a.component.localeCompare(b.component) || (a.line ?? 0) - (b.line ?? 0));
  return json({ paging: { pageIndex: page, pageSize, total: matching.length }, issues: matching.slice((page - 1) * pageSize, page * pageSize).map(shown) });
}

function answer(project: Project, path: string, query: URLSearchParams): Answer {
  const canned = project.canned[path];
  if (canned !== undefined) return canned;
  if (path === "/api/issues/search") return searchIssues(project, query);
  if (path === "/api/rules/show") {
    if (project.organization !== "" && query.get("organization") !== project.organization) return refuse(404, "No organization with that key");
    const rule = project.rules[query.get("key") ?? ""];
    return rule === undefined ? refuse(404, "Rule not found") : json({ rule: { key: query.get("key"), ...rule }, actives: [] });
  }
  if (path === "/api/project_pull_requests/list") {
    if (query.get("project") !== PROJECT) return refuse(404, "Project not found");
    const landed = Object.entries(project.analyses).filter(([, analysis]) => analysis.landed?.() ?? true);
    return json({ pullRequests: landed.map(([key, analysis]) => ({ key, branch: `alibi/job-${key}`, base: "main", status: { qualityGateStatus: project.gates[key]?.status }, commit: { sha: analysis.sha }, analysisDate: "2026-12-18T02:00:00+0000" })) });
  }
  if (path === "/api/qualitygates/project_status") {
    if (query.get("projectKey") !== PROJECT) return refuse(404, "Project not found");
    return json({ projectStatus: project.gates[query.get("pullRequest") ?? "main"] ?? { status: "NONE", conditions: [] } });
  }
  return refuse(404, "Unknown url");
}

/** Starts a fake SonarQube that holds `holds` (and nothing else). Closed when the file is done. */
async function fakeSonar(holds: Partial<Project> = {}): Promise<FakeSonar> {
  const project: Project = { issues: [], rules: {}, analyses: {}, gates: {}, canned: {}, organization: "", ...holds };
  const requests: Request[] = [];
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push({ path: pathname, query: searchParams, url: request.url ?? "", headers: request.headers });
    const { status, body } = answer(project, pathname, searchParams);
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  disposals.push(() => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, project, requests };
}

/** The address of a server that is not there: a port that was free a moment ago. */
async function nobodyHome(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

const configFor = (hostUrl: string, overrides: Partial<SonarConfig> = {}): SonarConfig => ({ ...DEFAULTS.sonar, hostUrl, projectKey: PROJECT, organization: "", ...overrides });

/** The adapter and a fake SonarQube for it to talk to. */
async function sonarWith(holds: Partial<Project> = {}, token?: string): Promise<FakeSonar & { sonar: Sonar }> {
  const server = await fakeSonar(holds);
  return { ...server, sonar: new Sonar(configFor(server.url, { organization: holds.organization ?? "" }), token) };
}

let issueCount = 0;

/** A stored issue: a minor code smell with a five-minute fix unless told otherwise. */
function issue(fields: Partial<StoredIssue> = {}): StoredIssue {
  issueCount += 1;
  return { key: `ISSUE-${String(issueCount).padStart(4, "0")}`, rule: "javascript:S1440", component: `${PROJECT}:src/digest.js`, severity: "MINOR", type: "CODE_SMELL", message: "Use === here.", line: 8, effort: "5min", ...fields };
}

const ALL = { types: ["CODE_SMELL", "BUG", "VULNERABILITY"], severities: ["INFO", "MINOR", "MAJOR", "CRITICAL", "BLOCKER"], limit: 100 };
/** The keys of some issues, in alphabetical order: for comparing sets of issues. */
const keysOf = (issues: ReadonlyArray<{ key: string }>): string[] => issues.map((found) => found.key).sort((a, b) => a.localeCompare(b));

/** Everything about an error a log line or a receipt could end up showing. */
const everythingIn = (error: unknown): string => `${String(error)}\n${inspect(error, { depth: 12, showHidden: true, getters: true })}\n${JSON.stringify(error)}`;

/** The error `promise` rejects with; fails the test when it does not reject. */
async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return assert.fail("expected a rejection");
}

describe("an effort, as SonarQube writes it", () => {
  test("is counted in minutes, with eight working hours to the day", () => {
    const minutes = { "5min": 5, "45min": 45, "1h": 60, "1h30min": 90, "2d": 960, "1d2h3min": 603 };
    for (const [effort, expected] of Object.entries(minutes)) assert.equal(effortToMinutes(effort), expected, effort);
  });

  test("is no minutes at all when SonarQube gives none, or nothing that reads as an effort", () => {
    for (const effort of [undefined, "", "soon", "3weeks"]) assert.equal(effortToMinutes(effort), 0, String(effort));
  });
});

describe("a rule's HTML description, as text for a brief", () => {
  test("loses its tags and keeps its words", () => {
    assert.equal(htmlToText('<p>Use <code>===</code> instead.</p><ul class="rules"><li>one</li><li>two</li></ul>'), "Use === instead. one two");
  });

  test("has its entities decoded, once", () => {
    assert.equal(htmlToText("a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;"), "a <b> & \"c\" 'd'");
    assert.equal(htmlToText("write &amp;lt; for a less-than sign"), "write &lt; for a less-than sign");
  });

  test("has its whitespace squeezed and its ends trimmed", () => {
    assert.equal(htmlToText("\n  <h2>Why</h2>\n\n   Because   it\tmatters.\n<br/>\n"), "Why Because it matters.");
  });

  test("is cut to the length asked for, and to 1200 characters when none is", () => {
    const long = "<p>" + "word ".repeat(1000) + "</p>";
    assert.equal(htmlToText(long, 14), "word word word");
    assert.equal(htmlToText(long).length, 1200);
    assert.equal(htmlToText("<p>short</p>"), "short");
  });
});

describe("links to the SonarQube dashboard", () => {
  const sonar = new Sonar(configFor("https://sonar.example", { projectKey: "acme:paper boy&co" }), undefined);

  test("lead to the pull request's new code, on the configured server", () => {
    const link = new URL(sonar.pullRequestUrl(12));
    assert.equal(link.origin, "https://sonar.example");
    assert.equal(link.pathname, "/summary/new_code");
    assert.equal(link.searchParams.get("id"), "acme:paper boy&co");
    assert.equal(link.searchParams.get("pullRequest"), "12");
  });

  test("lead to one issue of the project, however its key is spelled", () => {
    const link = new URL(sonar.issueUrl("AZ k/9+x&y=z"));
    assert.equal(link.origin, "https://sonar.example");
    assert.equal(link.pathname, "/project/issues");
    assert.equal(link.searchParams.get("id"), "acme:paper boy&co");
    assert.equal(link.searchParams.get("open"), "AZ k/9+x&y=z");
  });
});

describe("the open issues of the main branch", () => {
  test("are the project's unresolved issues of the types and severities asked for", async () => {
    const wanted = [issue({ type: "BUG", severity: "MAJOR" }), issue({ type: "CODE_SMELL", severity: "CRITICAL" })];
    const others = [issue({ type: "VULNERABILITY", severity: "MAJOR" }), issue({ type: "BUG", severity: "MINOR" }), issue({ type: "BUG", severity: "MAJOR", resolved: true }), issue({ type: "BUG", severity: "MAJOR", pullRequest: 12 })];
    const { sonar } = await sonarWith({ issues: [...others, ...wanted] });
    const found = await sonar.openIssues({ types: ["BUG", "CODE_SMELL"], severities: ["MAJOR", "CRITICAL"], limit: 100 });
    assert.deepEqual(keysOf(found), keysOf(wanted));
  });

  test("come cheapest first, and in the order of their keys where the effort is the same", async () => {
    const stored = [issue({ key: "C", effort: "30min" }), issue({ key: "D", effort: "5min" }), issue({ key: "A", effort: "1h" }), issue({ key: "B", effort: "5min" }), issue({ key: "E", effort: "1d" })];
    const { sonar } = await sonarWith({ issues: stored });
    assert.deepEqual((await sonar.openIssues(ALL)).map((found) => found.key), ["B", "D", "C", "A", "E"]);
  });

  test("are read with their rule, type, severity and message, the file inside the project, the line, and the effort in minutes", async () => {
    const stored = issue({ key: "AZ-1", rule: "javascript:S1440", component: `${PROJECT}:src/digest.js`, severity: "MAJOR", type: "BUG", message: 'Unexpected "==".', line: 18, effort: "1h30min" });
    const { sonar } = await sonarWith({ issues: [stored] });
    assert.deepEqual(await sonar.openIssues(ALL), [{ key: "AZ-1", rule: "javascript:S1440", severity: "MAJOR", type: "BUG", message: 'Unexpected "==".', file: "src/digest.js", line: 18, effortMin: 90 }]);
  });

  test("do without what SonarQube leaves out: no line for an issue on a whole file, the older debt field for the effort", async () => {
    const sparse = { key: "AZ-2", rule: "javascript:S104", component: `${PROJECT}:src/store.js`, debt: "20min" };
    const { sonar } = await sonarWith({ canned: { "/api/issues/search": json({ issues: [sparse] }) } });
    assert.deepEqual(await sonar.openIssues(ALL), [{ key: "AZ-2", rule: "javascript:S104", severity: "MAJOR", type: "CODE_SMELL", message: "", file: "src/store.js", effortMin: 20 }]);
  });

  test("are none when the project has none, or the answer lists none", async () => {
    const { sonar, project } = await sonarWith();
    assert.deepEqual(await sonar.openIssues(ALL), []);
    project.canned["/api/issues/search"] = json({});
    assert.deepEqual(await sonar.openIssues(ALL), []);
  });

  test("are never more than the limit asked for", async () => {
    const stored = Array.from({ length: 7 }, (_, index) => issue({ effort: `${10 - index}min`, line: index + 1 }));
    const { sonar } = await sonarWith({ issues: stored });
    const found = await sonar.openIssues({ ...ALL, limit: 3 });
    assert.equal(found.length, 3);
    assert.equal(new Set(keysOf(found)).size, 3);
    assert.deepEqual(found.map((one) => one.effortMin), found.map((one) => one.effortMin).sort((a, b) => a - b));
    for (const key of keysOf(found)) assert.ok(keysOf(stored).includes(key), key);
  });

  test("are all there when the project has fewer than the limit", async () => {
    const stored = Array.from({ length: 7 }, () => issue());
    const { sonar } = await sonarWith({ issues: stored });
    assert.deepEqual(keysOf(await sonar.openIssues({ ...ALL, limit: 50 })), keysOf(stored));
  });

  test("are asked for in pages no larger than SonarQube allows, however high the limit", async () => {
    const stored = Array.from({ length: 620 }, (_, index) => issue({ line: index + 1 }));
    const { sonar, requests } = await sonarWith({ issues: stored });
    const found = await sonar.openIssues({ ...ALL, limit: 5000 });
    for (const request of requests) assert.ok(Number(request.query.get("ps")) <= 500, request.url);
    assert.ok(found.length >= 500, `a full page or more came back, saw ${found.length}`);
    assert.equal(new Set(keysOf(found)).size, found.length, "no issue is listed twice");
  });
});

describe("a rule", () => {
  const strictEquality = { name: "Strict equality should be used", htmlDesc: "<p>Use <code>===</code> so the comparison means what it says.</p>\n<h2>Why</h2>\n<p>It converts no types.</p>" };

  test("is described by its name and its description as plain text", async () => {
    const { sonar } = await sonarWith({ rules: { "javascript:S1440": strictEquality } });
    assert.deepEqual(await sonar.rule("javascript:S1440"), { key: "javascript:S1440", name: "Strict equality should be used", description: "Use === so the comparison means what it says. Why It converts no types." });
  });

  test("is found on SonarQube Cloud too, where rules are asked for within the organization", async () => {
    const { sonar } = await sonarWith({ rules: { "javascript:S1440": strictEquality }, organization: "acme" });
    assert.equal((await sonar.rule("javascript:S1440")).name, "Strict equality should be used");
  });

  test("is described from its description sections when SonarQube gives the description in pieces", async () => {
    const sections = [{ key: "root_cause", content: "<p>Loose equality converts types.</p>" }, { key: "how_to_fix", content: "<p>Use <code>===</code> instead.</p>" }];
    const { sonar } = await sonarWith({ rules: { "javascript:S1440": { name: "Strict equality should be used", descriptionSections: sections } } });
    assert.equal((await sonar.rule("javascript:S1440")).description, "Loose equality converts types. Use === instead.");
  });

  test("falls back to its markdown description, to no description, and to its key for a name", async () => {
    const { sonar, project } = await sonarWith({ rules: { "custom:md": { name: "Written in markdown", mdDesc: "Prefer `const`." }, "custom:named": { name: "Only a name, as SonarQube Cloud gives" }, "custom:bare": {} } });
    assert.deepEqual(await sonar.rule("custom:md"), { key: "custom:md", name: "Written in markdown", description: "Prefer `const`." });
    assert.deepEqual(await sonar.rule("custom:named"), { key: "custom:named", name: "Only a name, as SonarQube Cloud gives", description: "" });
    assert.deepEqual(await sonar.rule("custom:bare"), { key: "custom:bare", name: "custom:bare", description: "" });
    project.canned["/api/rules/show"] = json({});
    assert.deepEqual(await sonar.rule("custom:md"), { key: "custom:md", name: "custom:md", description: "" });
  });

  test("that SonarQube does not know is an error", async () => {
    const { sonar } = await sonarWith();
    await assert.rejects(sonar.rule("javascript:S0000"), /404/);
  });
});

describe("the quality gate of a pull request", () => {
  const failing: Gate = {
    status: "ERROR",
    conditions: [
      { metricKey: "new_violations", status: "ERROR", comparator: "GT", actualValue: "2", errorThreshold: "0" },
      { metricKey: "new_coverage", status: "OK", comparator: "LT", actualValue: "91.3", errorThreshold: "80" },
      { metricKey: "new_duplicated_lines_density", status: "NO_VALUE" }
    ]
  };

  test("passes when SonarQube has analysed the commit and its gate is OK", async () => {
    const { sonar } = await sonarWith({ analyses: { 12: { sha: SHA } }, gates: { 12: { status: "OK", conditions: [{ metricKey: "new_violations", status: "OK", actualValue: "0", errorThreshold: "0" }] } } });
    assert.deepEqual(await sonar.pullRequestGate(12, SHA), {
      status: "OK",
      sha: SHA,
      conditions: [{ metric: "new_violations", status: "OK", actual: "0", threshold: "0" }],
      newIssues: [],
      url: sonar.pullRequestUrl(12)
    });
  });

  test("fails with every condition as SonarQube judged it, values and thresholds where it gave them", async () => {
    const { sonar } = await sonarWith({ analyses: { 12: { sha: SHA } }, gates: { 12: failing } });
    const reading = await sonar.pullRequestGate(12, SHA);
    assert.equal(reading?.status, "ERROR");
    assert.deepEqual(reading?.conditions, [
      { metric: "new_violations", status: "ERROR", actual: "2", threshold: "0" },
      { metric: "new_coverage", status: "OK", actual: "91.3", threshold: "80" },
      { metric: "new_duplicated_lines_density", status: "NO_VALUE" }
    ]);
  });

  test("comes with the unresolved issues that pull request adds, and no others", async () => {
    const added = [issue({ key: "NEW-1", pullRequest: 12, component: `${PROJECT}:src/format.js`, line: 5, effort: "10min" }), issue({ key: "NEW-2", pullRequest: 12 })];
    const others = [issue({ key: "ON-MAIN" }), issue({ key: "OTHER-PR", pullRequest: 13 }), issue({ key: "FIXED", pullRequest: 12, resolved: true })];
    const { sonar } = await sonarWith({ issues: [...others, ...added], analyses: { 12: { sha: SHA } }, gates: { 12: failing } });
    const reading = await sonar.pullRequestGate(12, SHA);
    assert.deepEqual(keysOf(reading?.newIssues ?? []), ["NEW-1", "NEW-2"]);
    assert.deepEqual(reading?.newIssues.find((found) => found.key === "NEW-1"), { key: "NEW-1", rule: "javascript:S1440", severity: "MINOR", type: "CODE_SMELL", message: "Use === here.", file: "src/format.js", line: 5, effortMin: 10 });
  });

  test("is not readable yet while SonarQube has not analysed the pull request", async () => {
    const { sonar, project } = await sonarWith({ gates: { 12: { status: "OK" } } });
    assert.equal(await sonar.pullRequestGate(12, SHA), undefined);
    project.canned["/api/project_pull_requests/list"] = json({});
    assert.equal(await sonar.pullRequestGate(12, SHA), undefined);
  });

  test("is not readable yet while the analysis is of an earlier commit, even though that commit passed", async () => {
    const { sonar } = await sonarWith({ analyses: { 12: { sha: EARLIER_SHA } }, gates: { 12: { status: "OK" } } });
    assert.equal(await sonar.pullRequestGate(12, SHA), undefined);
  });

  test("is not taken from another pull request that was analysed at the same commit", async () => {
    const { sonar } = await sonarWith({ analyses: { 13: { sha: SHA }, 112: { sha: SHA } }, gates: { 13: { status: "OK" }, 112: { status: "OK" } } });
    assert.equal(await sonar.pullRequestGate(12, SHA), undefined);
  });

  test("is read afresh on every call, so it shows up as soon as the analysis of the commit lands", async () => {
    const { sonar, project } = await sonarWith({ analyses: { 12: { sha: EARLIER_SHA } }, gates: { 12: { status: "ERROR" } } });
    assert.equal(await sonar.pullRequestGate(12, SHA), undefined);
    project.analyses[12] = { sha: SHA };
    project.gates[12] = { status: "OK" };
    assert.equal((await sonar.pullRequestGate(12, SHA))?.status, "OK");
  });

  test("reads as NONE when SonarQube has analysed the commit but computed no gate", async () => {
    const { sonar, project } = await sonarWith({ analyses: { 12: { sha: SHA } }, gates: { 12: { status: "NONE" } } });
    assert.equal((await sonar.pullRequestGate(12, SHA))?.status, "NONE");
    project.canned["/api/qualitygates/project_status"] = json({});
    project.canned["/api/issues/search"] = json({});
    assert.deepEqual(await sonar.pullRequestGate(12, SHA), { status: "NONE", sha: SHA, conditions: [], newIssues: [], url: sonar.pullRequestUrl(12) });
  });
});

/**
 * Waits for a pull request's gate the way the crew's gate step does: asks, and sleeps on `clock`
 * between askings, until there is a reading or the clock has passed the deadline.
 */
async function waitForGate(sonar: Sonar, clock: Clock, patience: { timeoutSec: number; pollSec: number }): Promise<{ reading: GateReading | undefined; asked: number }> {
  const deadline = clock.now().getTime() + patience.timeoutSec * 1000;
  for (let asked = 1; ; asked += 1) {
    const reading = await sonar.pullRequestGate(12, SHA);
    if (reading !== undefined || clock.now().getTime() >= deadline) return { reading, asked };
    await clock.sleep(patience.pollSec * 1000);
  }
}

describe("a caller that waits for the gate on a clock of its own", () => {
  const START = "2026-12-18T02:00:00.000Z";
  const elapsedSec = (clock: Clock): number => (clock.now().getTime() - new Date(START).getTime()) / 1000;

  test("gets the reading the first time it asks after the analysis has landed, having waited only on its clock", async () => {
    const clock = steppingClock(START, 0);
    const { sonar } = await sonarWith({ analyses: { 12: { sha: SHA, landed: () => elapsedSec(clock) >= 50 } }, gates: { 12: { status: "OK" } } });
    const { reading, asked } = await waitForGate(sonar, clock, { timeoutSec: 900, pollSec: 20 });
    assert.equal(reading?.status, "OK");
    assert.equal(asked, 4);
    assert.equal(elapsedSec(clock), 60);
  });

  test("runs into its deadline without a reading when the analysis never lands, however often it asks", async () => {
    const { sonar } = await sonarWith({ analyses: { 12: { sha: EARLIER_SHA } }, gates: { 12: { status: "OK" } } });
    const clock = steppingClock(START, 0);
    const { reading, asked } = await waitForGate(sonar, clock, { timeoutSec: 900, pollSec: 20 });
    assert.equal(reading, undefined);
    assert.equal(asked, 46);
    assert.equal(elapsedSec(clock), 900);
  });
});

describe("the quality gate of the main branch", () => {
  test("is the status SonarQube reports for the project, not for any pull request", async () => {
    const { sonar, project } = await sonarWith({ gates: { main: { status: "ERROR" }, 12: { status: "OK" } } });
    assert.equal(await sonar.mainGate(), "ERROR");
    project.gates.main = { status: "OK" };
    assert.equal(await sonar.mainGate(), "OK");
  });

  test("is NONE when SonarQube reports none", async () => {
    const { sonar } = await sonarWith({ canned: { "/api/qualitygates/project_status": json({}) } });
    assert.equal(await sonar.mainGate(), "NONE");
  });
});

/** Every reading the adapter offers, each started only when it is called for. */
const readingsOf = (sonar: Sonar): Array<() => Promise<unknown>> => [() => sonar.openIssues(ALL), () => sonar.rule("javascript:S1440"), () => sonar.pullRequestGate(12, SHA), () => sonar.mainGate()];

/** Takes every reading once and returns what came back, with the links the adapter builds. */
async function readEverything(sonar: Sonar): Promise<unknown[]> {
  const read: unknown[] = [sonar.pullRequestUrl(12), sonar.issueUrl("AZ-1")];
  for (const reading of readingsOf(sonar)) read.push(await reading());
  return read;
}

describe("the token", () => {
  const holds: Partial<Project> = { issues: [issue(), issue({ pullRequest: 12 })], rules: { "javascript:S1440": { name: "Strict equality" } }, analyses: { 12: { sha: SHA } }, gates: { 12: { status: "OK" }, main: { status: "OK" } } };

  test("goes out with every request as a bearer Authorization header, and nowhere else in the request", async () => {
    const { sonar, requests } = await sonarWith(holds, TOKEN);
    await readEverything(sonar);
    assert.ok(requests.length >= 4, `a request or more for each reading, saw ${requests.length}`);
    for (const request of requests) {
      assert.equal(request.headers.authorization, `Bearer ${TOKEN}`, request.path);
      assert.equal(request.url.includes(TOKEN), false, "not in the address");
      const otherHeaders = Object.entries(request.headers).filter(([name]) => name !== "authorization");
      assert.equal(JSON.stringify(otherHeaders).includes(TOKEN), false, "not in another header");
    }
  });

  test("is not sent at all when there is none, or an empty one: a public project needs no login", async () => {
    for (const token of [undefined, ""]) {
      const { sonar, requests } = await sonarWith(holds, token);
      await readEverything(sonar);
      for (const request of requests) assert.equal(request.headers.authorization, undefined, request.path);
    }
  });

  test("is in nothing the adapter returns", async () => {
    const { sonar } = await sonarWith(holds, TOKEN);
    assert.equal(inspect(await readEverything(sonar), { depth: 12 }).includes(TOKEN), false);
  });

  test("is in no error, whatever goes wrong: a refusal that repeats it, a broken answer, a dead server", async () => {
    const repeatsIt: Answer = { status: 401, body: JSON.stringify({ errors: [{ msg: `Token ${TOKEN} is not valid. Sent: Authorization: Bearer ${TOKEN}` }] }) };
    const broken: Answer = { status: 200, body: "<html><body>Maintenance</body></html>" };
    for (const canned of [repeatsIt, { status: 500, body: "" }, broken]) {
      const paths = ["/api/issues/search", "/api/rules/show", "/api/project_pull_requests/list", "/api/qualitygates/project_status"];
      const { sonar } = await sonarWith({ canned: Object.fromEntries(paths.map((path) => [path, canned])) }, TOKEN);
      for (const reading of readingsOf(sonar)) assert.equal(everythingIn(await errorOf(reading())).includes(TOKEN), false);
    }
    const unreachable = new Sonar(configFor(await nobodyHome()), TOKEN);
    assert.equal(everythingIn(await errorOf(unreachable.mainGate())).includes(TOKEN), false);
  });
});

describe("when SonarQube cannot answer", () => {
  test("an HTTP error is an error that names the status and the API that failed", async () => {
    const { sonar } = await sonarWith({ canned: { "/api/issues/search": refuse(500, "Internal error") } });
    await assert.rejects(sonar.openIssues(ALL), (error: Error) => {
      assert.match(error.message, /500/);
      assert.match(error.message, /issues\/search/);
      return true;
    });
  });

  test("a refused login is an error for every reading, never an empty answer", async () => {
    const refused = refuse(401, "Unauthorized");
    const { sonar } = await sonarWith({ canned: { "/api/issues/search": refused, "/api/rules/show": refused, "/api/project_pull_requests/list": refused, "/api/qualitygates/project_status": refused } });
    for (const reading of readingsOf(sonar)) await assert.rejects(reading(), /401/);
  });

  test("a gate whose conditions or issues cannot be read is an error, not a gate read by halves", async () => {
    const analysed: Partial<Project> = { analyses: { 12: { sha: SHA } }, gates: { 12: { status: "OK" } } };
    const noStatus = await sonarWith({ ...analysed, canned: { "/api/qualitygates/project_status": refuse(503, "Try again later") } });
    await assert.rejects(noStatus.sonar.pullRequestGate(12, SHA), /503/);
    const noIssues = await sonarWith({ ...analysed, canned: { "/api/issues/search": refuse(503, "Try again later") } });
    await assert.rejects(noIssues.sonar.pullRequestGate(12, SHA), /503/);
  });

  test("an answer that is not JSON is an error", async () => {
    const { sonar } = await sonarWith({ canned: { "/api/qualitygates/project_status": { status: 200, body: "<html><body>Maintenance</body></html>" } } });
    await assert.rejects(sonar.mainGate(), Error);
  });

  test("a server that is not there is an error", async () => {
    const sonar = new Sonar(configFor(await nobodyHome()), undefined);
    await assert.rejects(sonar.mainGate(), Error);
    await assert.rejects(sonar.openIssues(ALL), Error);
  });
});

describe("the HTTP client", () => {
  /** A client that records what it is asked and answers every request the same way. */
  function recording(reply: { ok: boolean; status: number; body: unknown }): { client: FetchLike; asked: Array<{ url: URL; headers: Record<string, string> }> } {
    const asked: Array<{ url: URL; headers: Record<string, string> }> = [];
    const client: FetchLike = (url, init) => {
      asked.push({ url: new URL(url), headers: init?.headers ?? {} });
      return Promise.resolve({ ok: reply.ok, status: reply.status, json: () => Promise.resolve(reply.body), text: () => Promise.resolve(JSON.stringify(reply.body)) });
    };
    return { client, asked };
  }

  test("is the one handed to the adapter, asked for the configured server with the project in the query", async () => {
    const { client, asked } = recording({ ok: true, status: 200, body: { projectStatus: { status: "ERROR" } } });
    assert.equal(await new Sonar(configFor("https://sonar.example"), TOKEN, client).mainGate(), "ERROR");
    assert.equal(asked.length, 1);
    assert.equal(asked[0]?.url.origin, "https://sonar.example");
    assert.equal(asked[0]?.url.pathname, "/api/qualitygates/project_status");
    assert.equal(asked[0]?.url.searchParams.get("projectKey"), PROJECT);
    assert.equal(asked[0]?.headers.authorization, `Bearer ${TOKEN}`);
  });

  test("decides what an error is: an answer it marks as not ok fails the reading with its status", async () => {
    const { client } = recording({ ok: false, status: 429, body: { errors: [{ msg: "Too many requests" }] } });
    await assert.rejects(new Sonar(configFor("https://sonar.example"), undefined, client).mainGate(), /429/);
  });
});
