/**
 * Chat notifications: which webhooks are configured, what is sent to them, and how a failure is
 * reported. Nothing here leaves the machine: the only server spoken to is one this file starts
 * on 127.0.0.1, and the other addresses are never dialled.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, test } from "node:test";
import type { ReportConfig } from "../../src/config.ts";
import { postDigest, webhookBody, webhooks, type Webhook } from "../../src/report/notify.ts";

const CONFIG: ReportConfig = { slackWebhookEnv: "NIGHT_SLACK_HOOK", discordWebhookEnv: "NIGHT_DISCORD_HOOK", voice: false };
const SLACK = "https://hooks.slack.example/services/T000/B000/slack-secret";
const DISCORD = "https://discord.example/api/webhooks/1234/discord-secret";
const DIGEST = 'Night shift on acme/web: 2 merged, 1 on your desk, 1 parked.\nWhat went wrong:\n- "Unused imports" <parked> & left on your desk';

/** What the local server heard in one request. */
interface Heard {
  readonly method: string;
  readonly path: string;
  readonly contentType: string;
  readonly body: string;
}

interface Hook {
  readonly heard: Heard[];
  /** A webhook address on the local server that answers with `status`. The last part of its path is the secret. */
  address(status: number): string;
  close(): Promise<void>;
}

/** A server on 127.0.0.1 that plays a chat service: it notes each request and answers with the status its path asks for. */
async function listen(): Promise<Hook> {
  const heard: Heard[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = request.url ?? "";
      heard.push({ method: request.method ?? "", path, contentType: request.headers["content-type"] ?? "", body: Buffer.concat(chunks).toString("utf8") });
      response.statusCode = Number(path.split("/")[1]);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bound = server.address();
  assert.ok(bound !== null && typeof bound === "object", "the server is bound to a port");
  return {
    heard,
    address: (status) => `http://127.0.0.1:${bound.port}/${status}/hooks/local-secret`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

/** The error `attempt` fails with. */
async function failureOf(attempt: Promise<unknown>): Promise<Error> {
  const outcome = await attempt.then(
    () => undefined,
    (error: unknown) => error
  );
  assert.ok(outcome instanceof Error, "the attempt should have failed with an error");
  return outcome;
}

describe("webhooks", () => {
  test("finds the Slack and the Discord webhook in the variables the config names", () => {
    assert.deepEqual(webhooks(CONFIG, { NIGHT_SLACK_HOOK: SLACK, NIGHT_DISCORD_HOOK: DISCORD }), [
      { service: "slack", url: SLACK },
      { service: "discord", url: DISCORD }
    ]);
  });

  test("finds only the webhook that is set", () => {
    assert.deepEqual(webhooks(CONFIG, { NIGHT_SLACK_HOOK: SLACK }), [{ service: "slack", url: SLACK }]);
    assert.deepEqual(webhooks(CONFIG, { NIGHT_DISCORD_HOOK: DISCORD }), [{ service: "discord", url: DISCORD }]);
  });

  test("finds none when neither variable is set", () => {
    assert.deepEqual(webhooks(CONFIG, {}), []);
    assert.deepEqual(webhooks(CONFIG, { NIGHT_SLACK_HOOK: undefined, NIGHT_DISCORD_HOOK: "" }), []);
  });

  test("looks under the names the config gives, whatever they are", () => {
    const renamed: ReportConfig = { ...CONFIG, slackWebhookEnv: "TEAM_CHAT", discordWebhookEnv: "COMMUNITY_CHAT" };
    assert.deepEqual(webhooks(renamed, { NIGHT_SLACK_HOOK: DISCORD, TEAM_CHAT: SLACK }), [{ service: "slack", url: SLACK }]);
  });

  test("reads the environment it is given and not the process's own", () => {
    process.env[CONFIG.slackWebhookEnv] = SLACK;
    process.env[CONFIG.discordWebhookEnv] = DISCORD;
    try {
      assert.deepEqual(webhooks(CONFIG, {}), []);
    } finally {
      delete process.env[CONFIG.slackWebhookEnv];
      delete process.env[CONFIG.discordWebhookEnv];
    }
  });

  test("ignores an address that is not https", () => {
    const refused = ["http://hooks.slack.example/services/T000/B000/slack-secret", "hooks.slack.example/services/T000", "ftp://hooks.slack.example/x", "javascript:alert(1)", "file:///etc/passwd", " https://hooks.slack.example/x", "//hooks.slack.example/x"];
    for (const url of refused) assert.deepEqual(webhooks(CONFIG, { NIGHT_SLACK_HOOK: url, NIGHT_DISCORD_HOOK: url }), [], url);
  });

  test("keeps the https webhook when the other one is not https", () => {
    assert.deepEqual(webhooks(CONFIG, { NIGHT_SLACK_HOOK: "http://hooks.slack.example/x", NIGHT_DISCORD_HOOK: DISCORD }), [{ service: "discord", url: DISCORD }]);
  });
});

describe("webhookBody", () => {
  test("is JSON that carries the digest as Slack's text", () => {
    assert.deepEqual(JSON.parse(webhookBody("slack", DIGEST)), { text: DIGEST });
  });

  test("is JSON that carries the digest as Discord's content", () => {
    assert.deepEqual(JSON.parse(webhookBody("discord", DIGEST)), { content: DIGEST });
  });

  test("cuts a digest that is too long for one Discord message", () => {
    const long = "The crew was killed and came back. ".repeat(100);
    const { content } = JSON.parse(webhookBody("discord", long)) as { content: string };
    assert.ok(content.length <= 2000, `${content.length} characters`);
    assert.ok(content.length > 1900 && long.startsWith(content));
  });
});

describe("postDigest", () => {
  let hook: Hook;

  before(async () => {
    hook = await listen();
  });

  after(() => hook.close());

  test("posts the digest to a Slack webhook as JSON and reports the status it got", async () => {
    const url = hook.address(200);
    assert.deepEqual(await postDigest({ service: "slack", url }, DIGEST), { status: 200 });
    const request = hook.heard.at(-1);
    assert.equal(request?.method, "POST");
    assert.equal(request?.path, new URL(url).pathname);
    assert.match(request?.contentType ?? "", /^application\/json\b/);
    assert.deepEqual(JSON.parse(request?.body ?? ""), { text: DIGEST });
  });

  test("posts the digest to a Discord webhook in the shape Discord reads", async () => {
    assert.deepEqual(await postDigest({ service: "discord", url: hook.address(204) }, DIGEST), { status: 204 });
    const request = hook.heard.at(-1);
    assert.equal(request?.method, "POST");
    assert.deepEqual(JSON.parse(request?.body ?? ""), { content: DIGEST });
  });

  test("posts once", async () => {
    const already = hook.heard.length;
    await postDigest({ service: "slack", url: hook.address(200) }, DIGEST);
    assert.equal(hook.heard.length, already + 1);
  });

  for (const status of [400, 404, 500]) {
    test(`fails when the service answers ${status}, naming the service and the status but not the webhook's address`, async () => {
      const webhook: Webhook = { service: "discord", url: hook.address(status) };
      const error = await failureOf(postDigest(webhook, DIGEST));
      assert.match(error.message, /discord/);
      assert.ok(error.message.includes(String(status)), error.message);
      assert.equal(error.message.includes(webhook.url), false, error.message);
      assert.doesNotMatch(error.message, /local-secret|127\.0\.0\.1/);
    });
  }

  test("fails when nobody is listening, without the webhook's address in the message", async () => {
    const gone = await listen();
    const webhook: Webhook = { service: "slack", url: gone.address(200) };
    await gone.close();
    const error = await failureOf(postDigest(webhook, DIGEST));
    assert.equal(error.message.includes(webhook.url), false, error.message);
    assert.doesNotMatch(error.message, /local-secret/);
  });

  test("sends through the transport it is given: the address, a JSON post and the service's body", async () => {
    const sent: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
    const result = await postDigest({ service: "slack", url: SLACK }, DIGEST, (url, init) => {
      sent.push({ url, ...init });
      return Promise.resolve({ status: 200, ok: true });
    });
    assert.deepEqual(result, { status: 200 });
    assert.deepEqual(sent, [{ url: SLACK, method: "POST", headers: { "content-type": "application/json" }, body: webhookBody("slack", DIGEST) }]);
  });

  test("fails when the transport says the answer was not ok, again without the webhook's address", async () => {
    const error = await failureOf(postDigest({ service: "slack", url: SLACK }, DIGEST, () => Promise.resolve({ status: 403, ok: false })));
    assert.match(error.message, /slack/);
    assert.match(error.message, /403/);
    assert.doesNotMatch(error.message, /slack-secret|hooks\.slack\.example/);
  });
});
