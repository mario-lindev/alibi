/**
 * SIMULATION ONLY: a small HTTP server that answers the handful of SonarQube Web API calls the
 * crew makes, by analysing the simulation's bare git remote with the rules in `rules.ts`.
 *
 * It lets the real SonarQube client, the scout and the gate step run end to end with no account
 * and no network. Rule keys start with `sim:` and every answer is computed from the actual code on
 * the branch, so a "fix" that adds a problem really does fail the gate.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { exec } from "../src/util/exec.ts";
import { readJson } from "../src/util/fsx.ts";
import { analyse, ruleByKey, type SimFinding } from "./rules.ts";

interface SimPr { number: number; branch: string; state: string; headSha: string }

export interface MiniSonar {
  readonly url: string;
  close(): Promise<void>;
}

export interface MiniSonarOptions {
  readonly simDir: string;
  readonly projectKey: string;
  readonly gitBin: string;
  /** How long after a commit first appears before its analysis is "ready". */
  readonly analysisDelayMs?: number;
}

export async function startMiniSonar(options: MiniSonarOptions): Promise<MiniSonar> {
  const remote = join(options.simDir, "remote.git");
  const firstSeen = new Map<string, number>();

  const git = async (args: string[]): Promise<string> => (await exec(options.gitBin, ["--git-dir", remote, ...args])).stdout;

  async function filesAt(ref: string): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    const listing = await git(["ls-tree", "-r", "--name-only", ref, "--", "src"]);
    for (const file of listing.split("\n").filter((name) => name.endsWith(".js"))) files.set(file, await git(["show", `${ref}:${file}`]));
    return files;
  }

  const findingsAt = async (ref: string): Promise<SimFinding[]> => analyse(await filesAt(ref));

  function openPrs(): SimPr[] {
    return readJson<{ prs: SimPr[] }>(join(options.simDir, "github.json"), { prs: [] }).prs;
  }

  async function headOf(pr: SimPr): Promise<string> {
    if (pr.state !== "OPEN") return pr.headSha;
    return (await git(["rev-parse", `refs/heads/${pr.branch}`])).trim();
  }

  /** Findings on the pull request's head that the base branch does not have. */
  async function newFindings(prNumber: string): Promise<SimFinding[]> {
    const pr = openPrs().find((item) => String(item.number) === prNumber);
    if (pr === undefined) return [];
    const base = new Set((await findingsAt("refs/heads/main")).map((finding) => `${finding.rule}|${finding.file}|${finding.text}`));
    return (await findingsAt(await headOf(pr))).filter((finding) => !base.has(`${finding.rule}|${finding.file}|${finding.text}`));
  }

  function toIssue(finding: SimFinding): Record<string, unknown> {
    const rule = ruleByKey(finding.rule);
    return {
      key: finding.key, rule: finding.rule, severity: rule?.severity ?? "MAJOR", type: rule?.type ?? "CODE_SMELL",
      message: finding.message, component: `${options.projectKey}:${finding.file}`, line: finding.line, effort: rule?.effort ?? "5min"
    };
  }

  async function analysed(sha: string): Promise<boolean> {
    const seen = firstSeen.get(sha) ?? Date.now();
    firstSeen.set(sha, seen);
    return Date.now() - seen >= (options.analysisDelayMs ?? 0);
  }

  async function route(path: string, query: URLSearchParams): Promise<unknown> {
    const prNumber = query.get("pullRequest");
    if (path === "/api/issues/search") {
      const findings = prNumber === null ? await findingsAt("refs/heads/main") : await newFindings(prNumber);
      return { total: findings.length, issues: findings.map(toIssue) };
    }
    if (path === "/api/rules/show") {
      const rule = ruleByKey(query.get("key") ?? "");
      return { rule: { key: rule?.key, name: rule?.name ?? "Unknown rule", htmlDesc: `<p>${rule?.description ?? ""}</p>` } };
    }
    if (path === "/api/project_pull_requests/list") {
      const pullRequests = [];
      for (const pr of openPrs()) {
        const sha = await headOf(pr);
        if (await analysed(sha)) pullRequests.push({ key: String(pr.number), branch: pr.branch, commit: { sha } });
      }
      return { pullRequests };
    }
    if (path === "/api/qualitygates/project_status") {
      const count = prNumber === null ? 0 : (await newFindings(prNumber)).length;
      const status = count === 0 ? "OK" : "ERROR";
      return { projectStatus: { status, conditions: [{ metricKey: "new_violations", status, actualValue: String(count), errorThreshold: "0" }] } };
    }
    return undefined;
  }

  const server: Server = createServer((request, response) => {
    const [path = "/", query = ""] = (request.url ?? "/").split("?");
    route(path, new URLSearchParams(query))
      .then((body) => {
        response.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" });
        response.end(JSON.stringify(body ?? { errors: [{ msg: "unknown endpoint" }] }));
      })
      .catch((error: unknown) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ errors: [{ msg: String(error) }] }));
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })
  };
}
