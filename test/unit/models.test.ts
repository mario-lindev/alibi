/**
 * What the crew's agents think with: the prompt a request is flattened into, Tirion asked one
 * question in its read-only ask mode, and the wrapper that turns a model that fails or says nothing
 * into "no answer" instead of a failed shift.
 *
 * Nothing here talks to a real model. Tirion is played by a small program in a scratch directory
 * that records how it was run, and by the simulated world's stand-in.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Message, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import type { SimWorld } from "../../sim/world.ts";
import { defineCrew, extractJson, readAssessment, readNarration, readOrder, readTriage, readVerdict, type Role } from "../../src/agents/crew.ts";
import { buildBrain, createTirionBrain, neverFailing, NO_ANSWER, requestToPrompt, TIRION_BRAIN_ID, tirionAskArgs } from "../../src/agents/models.ts";
import { DEFAULTS, mergeConfig } from "../../src/config.ts";
import { exec } from "../../src/util/exec.ts";
import { scratch, type Scratch } from "../helpers/fixtures.ts";
import { closeSim, simWorld } from "../helpers/world.ts";

const crew = defineCrew("test-model");

/** What a provider is sent when the agent `role` is asked about `input`. */
function requestOf(role: Role, input: string, between: Message[] = []): ModelRequest {
  const { spec } = crew[role];
  return { agent: spec, messages: [{ role: "system", content: spec.instructions }, ...between, { role: "user", content: input }], tools: [], modalities: ["text"] };
}

/** The value that follows `flag` on a command line. */
function flagValue(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

interface Failure { agent: string; error: string }

/** `inner` wrapped so that it never fails, with every failure the wrapper reports. */
function guarded(inner: ModelProvider): { brain: ModelProvider; failures: Failure[] } {
  const failures: Failure[] = [];
  return { brain: neverFailing(inner, (agent, error) => failures.push({ agent, error })), failures };
}

/** A provider that answers every request with whatever `answer` returns or throws. */
function providerOf(answer: (request: ModelRequest) => ModelResponse | Promise<ModelResponse>): ModelProvider {
  return { id: "stub-model", supports: ["text"], generate: async (request) => answer(request) };
}

/** What the stand-in Tirion does on its next run: the result it writes, how it exits, what it prints. */
interface Plan { result?: Record<string, unknown>; exit?: number; stderr?: string }

/** How the stand-in Tirion was run. */
interface Seen { argv: string[]; stdin: string; cwd: string; env: Record<string, string> }

interface StandIn {
  readonly bin: string;
  plan(next: Plan): void;
  /** The last run since the last plan, or undefined when the program was not run. */
  seen(): Seen | undefined;
}

const STAND_IN_SOURCE = `
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
let stdin = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) stdin += chunk;
const plan = JSON.parse(readFileSync(join(here, "plan.json"), "utf8"));
writeFileSync(join(here, "seen.json"), JSON.stringify({ argv, stdin, cwd: process.cwd(), env: process.env }));
if (plan.result !== undefined) writeFileSync(argv[argv.indexOf("--result-file") + 1], JSON.stringify(plan.result));
process.stderr.write(plan.stderr ?? "");
process.exitCode = plan.exit ?? 0;
`;

/** `text` as one word of a shell command line. */
function shellQuote(text: string): string {
  const escaped = text.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}

/** Writes a program into `dir` that plays Tirion: it does what it was last planned to do and records how it was run. */
function standInTirion(dir: string): StandIn {
  const bin = join(dir, "tirion");
  const script = join(dir, "stand-in.mjs");
  const seenFile = join(dir, "seen.json");
  writeFileSync(script, STAND_IN_SOURCE);
  writeFileSync(bin, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`);
  chmodSync(bin, 0o755);
  return {
    bin,
    plan(next: Plan): void {
      rmSync(seenFile, { force: true });
      writeFileSync(join(dir, "plan.json"), JSON.stringify(next));
    },
    seen: () => (existsSync(seenFile) ? (JSON.parse(readFileSync(seenFile, "utf8")) as Seen) : undefined)
  };
}

/** The last run of the stand-in; fails the test when it was not run. */
function lastRun(standIn: StandIn): Seen {
  const seen = standIn.seen();
  assert.ok(seen !== undefined, "Tirion was not run");
  return seen;
}

describe("requestToPrompt", () => {
  const input = "Issue #7: the digest crashes on an empty feed";

  test("the instructions come first, then the conversation, then the order to answer without tools", () => {
    const prompt = requestToPrompt(requestOf("clerk", input));
    const instructionsAt = prompt.indexOf(crew.clerk.spec.instructions);
    const inputAt = prompt.indexOf(input);
    assert.ok(instructionsAt !== -1, "the instructions are in the prompt");
    assert.ok(inputAt > instructionsAt, "the input follows the instructions");
    const ending = prompt.slice(inputAt + input.length);
    assert.match(ending, /answer now/i);
    assert.match(ending, /do not use tools/i);
    assert.match(ending, /do not edit files/i);
  });

  test("each part of the prompt is labelled with who wrote it", () => {
    const prompt = requestToPrompt(requestOf("clerk", input, [{ role: "assistant", content: "An earlier answer." }]));
    assert.match(prompt, /^INSTRUCTIONS:\nROLE: clerk$/m);
    assert.match(prompt, /^ASSISTANT:\nAn earlier answer\.$/m);
    assert.ok(prompt.includes(`USER:\n${input}`), "the input is labelled as the user's");
  });

  test("a developer message counts as instructions", () => {
    const prompt = requestToPrompt(requestOf("clerk", input, [{ role: "developer", content: "Answer in English." }]));
    assert.match(prompt, /^INSTRUCTIONS:\nAnswer in English\.$/m);
    assert.doesNotMatch(prompt, /DEVELOPER/);
  });

  test("a message made of parts contributes its text and nothing else", () => {
    const parts: Message = { role: "user", content: [{ type: "text", text: "first half, " }, { type: "image", url: "https://images.invalid/screenshot.png" }, { type: "text", text: "second half" }] };
    const prompt = requestToPrompt(requestOf("clerk", input, [parts]));
    assert.match(prompt, /first half, second half/);
    assert.doesNotMatch(prompt, /images\.invalid/);
  });

  test("a request without any message is still a prompt that asks for an answer", () => {
    assert.match(requestToPrompt({ ...requestOf("clerk", input), messages: [] }), /answer now/i);
  });
});

describe("tirionAskArgs", () => {
  const args = tirionAskArgs("/run/brain/answer.json", 45);

  test("the question is asked in ask mode, with the prompt on standard input", () => {
    assert.equal(flagValue(args, "--mode"), "ask");
    assert.equal(flagValue(args, "--prompt"), "-");
  });

  test("the answer is asked for as a JSON result in the given file, within the given time", () => {
    assert.equal(flagValue(args, "--format"), "result-json");
    assert.equal(flagValue(args, "--result-file"), "/run/brain/answer.json");
    assert.equal(flagValue(args, "--timeout"), "45");
  });

  test("the question leaves nothing behind: no session, no sub-agents, no saved memory", () => {
    for (const flag of ["--ephemeral", "--no-subagents", "--no-memory-auto-save"]) assert.ok(args.includes(flag), `${flag} is missing`);
  });
});

describe("createTirionBrain", () => {
  let work: Scratch;
  let standIn: StandIn;
  let brain: ModelProvider;
  let answersDir: string;
  const request = requestOf("clerk", "Issue #7: the digest crashes on an empty feed");
  const answered = (text: string): Plan => ({ result: { exit_code: 0, final_text: text } });

  before(() => {
    work = scratch();
    standIn = standInTirion(work.dir);
    answersDir = join(work.dir, "answers", "brain");
    brain = createTirionBrain({ bin: standIn.bin, cwd: work.dir, scratchDir: answersDir, env: { ALIBI_TEST_GIVEN: "given to Tirion" }, timeoutSec: 45 });
  });
  after(() => work.dispose());

  test("it is a text model known as tirion", () => {
    assert.equal(brain.id, TIRION_BRAIN_ID);
    assert.ok(brain.supports.includes("text"));
  });

  test("Tirion's final text comes back as the model's answer", async () => {
    standIn.plan(answered('{"labels":["bug"],"reason":"it crashes"}'));
    assert.equal((await brain.generate(request)).content, '{"labels":["bug"],"reason":"it crashes"}');
  });

  test("an answer that names files by where the checkout is on this machine comes back naming them from the checkout", async () => {
    standIn.plan(answered(`{"brief":"Fix ${work.dir}/src/digest.js, then check ${realpathSync(work.dir)}/test/digest.test.js"}`));
    assert.equal((await brain.generate(request)).content, '{"brief":"Fix ./src/digest.js, then check ./test/digest.test.js"}');
  });

  test("the prompt goes to Tirion on standard input, never on the command line", async () => {
    standIn.plan(answered("{}"));
    await brain.generate(request);
    const seen = lastRun(standIn);
    assert.equal(seen.stdin, requestToPrompt(request));
    assert.equal(flagValue(seen.argv, "--prompt"), "-");
    assert.ok(!seen.argv.join("\n").includes("digest crashes"), "the question is on the command line");
  });

  test("Tirion is run in ask mode, in the directory it was given, within the time limit", async () => {
    standIn.plan(answered("{}"));
    await brain.generate(request);
    const seen = lastRun(standIn);
    assert.equal(flagValue(seen.argv, "--mode"), "ask");
    assert.equal(flagValue(seen.argv, "--timeout"), "45");
    assert.equal(seen.cwd, realpathSync(work.dir));
  });

  test("Tirion sees the environment it was given and not the crew's own", async () => {
    const crewOnly = "ALIBI_TEST_CREW_ONLY";
    process.env[crewOnly] = "held by the crew";
    try {
      standIn.plan(answered("{}"));
      await brain.generate(request);
    } finally {
      delete process.env[crewOnly];
    }
    const { env } = lastRun(standIn);
    assert.equal(env.ALIBI_TEST_GIVEN, "given to Tirion");
    assert.equal(env[crewOnly], undefined);
  });

  test("the answer is written into the scratch directory, which is made when it is missing", async () => {
    standIn.plan(answered("{}"));
    await brain.generate(request);
    const resultFile = flagValue(lastRun(standIn).argv, "--result-file") ?? "";
    assert.ok(resultFile.startsWith(answersDir + sep), `${resultFile} is outside ${answersDir}`);
    assert.ok(existsSync(resultFile));
  });

  test("an earlier answer is never mistaken for the answer to a later question", async () => {
    standIn.plan(answered("the first answer"));
    assert.equal((await brain.generate(request)).content, "the first answer");
    standIn.plan({ exit: 0 });
    await assert.rejects(brain.generate(request));
    standIn.plan(answered("the third answer"));
    assert.equal((await brain.generate(request)).content, "the third answer");
  });

  test("a Tirion that exits with an error fails the question, with the error it reported", async () => {
    standIn.plan({ result: { exit_code: 1, final_text: "", error: "The model provider is unreachable." }, exit: 1 });
    await assert.rejects(brain.generate(request), /model provider is unreachable/);
  });

  test("a run that Tirion reports as failed fails the question, even when the program exits cleanly", async () => {
    standIn.plan({ result: { exit_code: 3, final_text: "half an answer", error: "the run timed out" }, exit: 0 });
    await assert.rejects(brain.generate(request), /timed out/);
  });

  test("a Tirion that dies without writing a result fails the question with the last thing it printed", async () => {
    standIn.plan({ exit: 2, stderr: "starting up\nfatal: no model is connected\n" });
    await assert.rejects(brain.generate(request), /no model is connected/);
  });

  test("a Tirion program that does not exist fails the question", async () => {
    const missing = createTirionBrain({ bin: join(work.dir, "no-such-tirion"), cwd: work.dir, scratchDir: answersDir, env: {}, timeoutSec: 45 });
    await assert.rejects(missing.generate(request));
  });

  test("a Tirion that finishes without saying anything counts as a model that gave no answer", async () => {
    standIn.plan({ result: { exit_code: 0 } });
    const { brain: safe, failures } = guarded(brain);
    assert.equal((await safe.generate(request)).content, NO_ANSWER);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.agent, "clerk");
  });
});

describe("neverFailing", () => {
  const request = requestOf("inspector", "Tests: PASS");

  test("a good answer passes through untouched, and no failure is reported", async () => {
    const given: ModelResponse = { content: '{"decision":"merge","reason":"all green","note":""}', usage: { inputTokens: 120, outputTokens: 18 } };
    const { brain, failures } = guarded(providerOf(() => given));
    assert.deepEqual(await brain.generate(request), given);
    assert.deepEqual(failures, []);
  });

  test("an answer made of parts passes through untouched", async () => {
    const given: ModelResponse = { content: [{ type: "text", text: '{"decision":"park"}' }] };
    const { brain, failures } = guarded(providerOf(() => given));
    assert.deepEqual(await brain.generate(request), given);
    assert.deepEqual(failures, []);
  });

  test("the provider inside is asked once, with the request the wrapper was given", async () => {
    const asked: ModelRequest[] = [];
    const { brain } = guarded(providerOf((received) => {
      asked.push(received);
      return { content: "{}" };
    }));
    await brain.generate(request);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], request);
  });

  test("a provider that fails becomes the no-answer text, and the failure is reported with the agent's id", async () => {
    for (const role of ["inspector", "scribe"] as const) {
      const { brain, failures } = guarded(providerOf(() => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:11434"))));
      assert.deepEqual(await brain.generate(requestOf(role, "anything")), { content: NO_ANSWER });
      assert.equal(failures.length, 1);
      assert.equal(failures[0]?.agent, role);
      assert.match(failures[0]?.error ?? "", /ECONNREFUSED/);
    }
  });

  test("a failure that is not an Error is still reported in words", async () => {
    const { brain, failures } = guarded(providerOf(() => Promise.reject("rate limit reached")));
    assert.deepEqual(await brain.generate(request), { content: NO_ANSWER });
    assert.deepEqual(failures, [{ agent: "inspector", error: "rate limit reached" }]);
  });

  test("a provider that throws before it returns a promise is caught as well", async () => {
    const throwing: ModelProvider = {
      id: "stub-model",
      supports: ["text"],
      generate: () => {
        throw new Error("no API key");
      }
    };
    const { brain, failures } = guarded(throwing);
    assert.deepEqual(await brain.generate(request), { content: NO_ANSWER });
    assert.equal(failures.length, 1);
    assert.match(failures[0]?.error ?? "", /no API key/);
  });

  test("an empty answer becomes the no-answer text, and is reported as an empty answer", async () => {
    for (const content of ["", "   \n\t ", []]) {
      const { brain, failures } = guarded(providerOf(() => ({ content })));
      assert.deepEqual(await brain.generate(request), { content: NO_ANSWER }, `content: ${JSON.stringify(content)}`);
      assert.equal(failures.length, 1);
      assert.equal(failures[0]?.agent, "inspector");
      assert.match(failures[0]?.error ?? "", /empty/i);
    }
  });

  test("one failure does not spoil the next answer", async () => {
    let calls = 0;
    const { brain, failures } = guarded(providerOf(() => {
      calls += 1;
      if (calls === 1) throw new Error("a hiccup");
      return { content: '{"decision":"retry"}' };
    }));
    assert.equal((await brain.generate(request)).content, NO_ANSWER);
    assert.equal((await brain.generate(request)).content, '{"decision":"retry"}');
    assert.equal(failures.length, 1);
  });

  test("the wrapped provider is known by the same id and supports the same content", () => {
    const inner = providerOf(() => ({ content: "{}" }));
    const { brain } = guarded(inner);
    assert.equal(brain.id, inner.id);
    assert.deepEqual(brain.supports, inner.supports);
  });

  test("the no-answer text is not JSON, so every reader of the crew falls back to its default", () => {
    assert.notEqual(NO_ANSWER.trim(), "");
    assert.equal(extractJson(NO_ANSWER), undefined);
    assert.equal(readAssessment(NO_ANSWER, { safe: true, risk: "low", reason: "default", brief: "default", acceptance: [] }).by, "fallback");
    assert.equal(readVerdict(NO_ANSWER, { decision: "park", reason: "default", note: "" }).by, "fallback");
    assert.equal(readOrder(NO_ANSWER, ["a", "b"]).by, "fallback");
    assert.equal(readTriage(NO_ANSWER, ["bug"]).by, "fallback");
    assert.equal(readNarration(NO_ANSWER, { lede: "default", signoff: "default" }).by, "fallback");
  });
});

describe("buildBrain, configured on a stand-in Tirion", () => {
  let work: Scratch;
  let standIn: StandIn;
  const request = requestOf("counsel", "Finding: strict equality should be used");

  before(() => {
    work = scratch();
    standIn = standInTirion(work.dir);
  });
  after(() => work.dispose());

  /** The default configuration, pointed at the scratch directory, with `override` on top. */
  const configOf = (override: unknown = {}): typeof DEFAULTS => mergeConfig(mergeConfig(DEFAULTS, { target: { path: work.dir }, model: { timeoutSec: 33 }, tirion: { timeoutSec: 999 } }), override);

  test("the default configuration thinks with Tirion", () => {
    const brain = buildBrain(configOf(), standIn.bin, join(work.dir, "run"));
    assert.equal(brain.id, TIRION_BRAIN_ID);
    assert.ok(brain.supports.includes("text"));
  });

  test("a question runs the given Tirion program in the target repository, within the model's time limit", async () => {
    standIn.plan({ result: { exit_code: 0, final_text: '{"safe":true}' } });
    const response = await buildBrain(configOf(), standIn.bin, join(work.dir, "run")).generate(request);
    assert.equal(response.content, '{"safe":true}');
    const seen = lastRun(standIn);
    assert.equal(seen.cwd, realpathSync(work.dir));
    assert.equal(seen.stdin, requestToPrompt(request));
    assert.equal(flagValue(seen.argv, "--mode"), "ask");
    assert.equal(flagValue(seen.argv, "--timeout"), "33");
  });

  test("the answer file is kept under the working directory it is given, which is never published", async () => {
    const workDir = join(work.dir, "state", "shifts", "another-shift");
    standIn.plan({ result: { exit_code: 0, final_text: "{}" } });
    await buildBrain(configOf(), standIn.bin, workDir).generate(request);
    const resultFile = flagValue(lastRun(standIn).argv, "--result-file") ?? "";
    assert.ok(resultFile.startsWith(join(workDir, "brain") + sep), `${resultFile} is outside ${workDir}`);
  });

  test("Tirion is shown only the environment variables the configuration lets through", async () => {
    const [passed, withheld] = ["ALIBI_TEST_PASSED", "ALIBI_TEST_SONAR_TOKEN"];
    process.env[passed] = "let through";
    process.env[withheld] = "held by the crew";
    try {
      standIn.plan({ result: { exit_code: 0, final_text: "{}" } });
      await buildBrain(configOf({ tirion: { passEnv: ["PATH", passed] } }), standIn.bin, join(work.dir, "run")).generate(request);
    } finally {
      delete process.env[passed];
      delete process.env[withheld];
    }
    const { env } = lastRun(standIn);
    assert.equal(env[passed], "let through");
    assert.equal(env[withheld], undefined);
  });

  test("another model spec gives that model's provider, and building it runs nothing", () => {
    standIn.plan({});
    const brain = buildBrain(configOf({ model: { spec: "ollama:qwen3:8b" } }), standIn.bin, join(work.dir, "run"));
    assert.notEqual(brain.id, TIRION_BRAIN_ID);
    assert.equal(typeof brain.generate, "function");
    assert.equal(standIn.seen(), undefined);
  });

  test("an empty model spec is refused", () => {
    assert.throws(() => buildBrain(configOf({ model: { spec: "" } }), standIn.bin, join(work.dir, "run")));
  });
});

describe("buildBrain, in the simulated world", () => {
  let sim: SimWorld;
  let down: SimWorld;
  const question = requestOf("clerk", "Labels you may use: bug, enhancement, documentation, question\n\nIssue #101: Digest crashes when the feed is empty\n\nCalling buildDigest([]) throws instead of returning an empty digest.");

  before(async () => {
    sim = await simWorld();
    down = await simWorld({ scenario: { brainDown: true } });
  });
  after(async () => {
    await closeSim(sim);
    await closeSim(down);
  });

  const brainOf = (world: SimWorld): ModelProvider => buildBrain(world.config, world.config.tirion.bin, world.runDir);

  test("an agent's question is answered by Tirion, in a form the agent's reader understands", async () => {
    const response = await brainOf(sim).generate(question);
    assert.equal(typeof response.content, "string");
    const read = readTriage(String(response.content), sim.config.law.allowLabels);
    assert.equal(read.by, "agent");
    assert.deepEqual(read.value.labels, ["bug"]);
  });

  test("asking a question leaves the target repository as it was", async () => {
    await brainOf(sim).generate(question);
    const status = await exec(sim.gitBin, ["-C", sim.config.target.path, "status", "--porcelain"]);
    assert.equal(status.code, 0);
    assert.equal(status.stdout.trim(), "");
  });

  test("when the model behind Tirion is unreachable the question fails", async () => {
    await assert.rejects(brainOf(down).generate(question), /unreachable/i);
  });

  test("wrapped, an unreachable model becomes no answer and the outage is reported", async () => {
    const { brain, failures } = guarded(brainOf(down));
    assert.deepEqual(await brain.generate(question), { content: NO_ANSWER });
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.agent, "clerk");
    assert.match(failures[0]?.error ?? "", /unreachable/i);
  });
});
