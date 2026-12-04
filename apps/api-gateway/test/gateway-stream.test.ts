// HTTP-level tests: the real gateway + real router on a random port, with a
// scripted fake provider, fake auth and fake billing. The official OpenAI SDK
// is the reference client: if it can't consume our output, we're not compatible.
import { describe, test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "net";
import type { Server } from "http";
import type { RequestHandler } from "express";
import OpenAI from "openai";
import { ApiGateway } from "../src/gateway.ts";
import {
  ScriptedProvider,
  makeRouter,
  httpError,
  type RecordingTracker,
  type ScriptStep,
} from "./helpers.ts";

// ─── Harness ─────────────────────────────────────────────────
interface Charge {
  userId: number;
  apiKeyId: number;
  costMicros: bigint;
}

let server: Server;
let baseURL: string;
let charges: Charge[];
let trackers: RecordingTracker[];
let alpha: ScriptedProvider;
let beta: ScriptedProvider;

// the gateway is built once; each test swaps in a fresh scripted router
let current: ReturnType<typeof makeRouter>;
const routerProxy = {
  callLlm: (...args: Parameters<ReturnType<typeof makeRouter>["router"]["callLlm"]>) =>
    current.router.callLlm(...args),
};

function script(alphaSteps: ScriptStep[], betaSteps: ScriptStep[] = []) {
  alpha = new ScriptedProvider("alpha", alphaSteps);
  beta = new ScriptedProvider("beta", betaSteps);
  current = makeRouter([alpha, beta]);
  trackers = current.trackers;
}

const fakeAuth: RequestHandler = (req, _res, next) => {
  req.user = { id: 7, clerkUserId: "user_test" };
  req.apiKey = {
    id: 9,
    userId: 7,
    name: "test",
    rateLimitRPM: 0,
    rateLimitTPM: 0,
    creditsUsed: 0n,
    isActive: true,
  };
  next();
};

before(async () => {
  const gateway = new ApiGateway({
    router: routerProxy,
    auth: [fakeAuth],
    charge: async (userId, apiKeyId, costMicros) => {
      charges.push({ userId, apiKeyId, costMicros });
    },
  });
  server = gateway.app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  charges = [];
});

const client = () => new OpenAI({ baseURL, apiKey: "test-key", maxRetries: 0 });

const body = (overrides: Record<string, unknown> = {}) => ({
  model: "test/solo",
  messages: [{ role: "user", content: "hi" }],
  stream: true,
  ...overrides,
});

async function rawStream(overrides: Record<string, unknown> = {}) {
  const res = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test-key" },
    body: JSON.stringify(body(overrides)),
  });
  return { res, text: await res.text() };
}

// ids and timestamps change every run; everything else must be byte-exact
const normalize = (s: string) =>
  s.replace(/"id":"chatcmpl-[^"]+"/g, '"id":"ID"').replace(/"created":\d+/g, '"created":0');

// ─── Wire format ─────────────────────────────────────────────
describe("SSE wire format", () => {
  test("golden: exact bytes of a streamed response", async () => {
    script([{ deltas: ["Hel", "lo"] }]);
    const { res, text } = await rawStream();

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
    assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");

    const head = '{"id":"ID","object":"chat.completion.chunk","created":0,"model":"test/solo","choices":[{"index":0,';
    const expected = [
      `data: ${head}"delta":{"role":"assistant","content":""},"finish_reason":null}]}`,
      `data: ${head}"delta":{"content":"Hel"},"finish_reason":null}]}`,
      `data: ${head}"delta":{"content":"lo"},"finish_reason":null}]}`,
      `data: ${head}"delta":{},"finish_reason":"stop"}],` +
        `"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5},"cost_micros":42}`,
      "data: [DONE]",
      "",
    ].join("\n\n");

    assert.equal(normalize(text), expected);
  });

  test("every chunk in one stream shares the same id", async () => {
    script([{ deltas: ["a", "b", "c"] }]);
    const { text } = await rawStream();
    const ids = new Set([...text.matchAll(/"id":"(chatcmpl-[^"]+)"/g)].map((m) => m[1]));
    assert.equal(ids.size, 1);
  });
});

// ─── OpenAI SDK compatibility ────────────────────────────────
describe("OpenAI SDK compatibility", () => {
  test("SDK consumes the stream: text, finish_reason, usage", async () => {
    script([{ deltas: ["Hello", ", ", "world"] }]);

    const stream = await client().chat.completions.create(body() as any);
    let text = "";
    let last: any;
    for await (const chunk of stream as any) {
      text += chunk.choices[0]?.delta?.content ?? "";
      last = chunk;
    }

    assert.equal(text, "Hello, world");
    assert.equal(last.choices[0].finish_reason, "stop");
    assert.deepEqual(last.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
    assert.equal(alpha.calls[0]!.streamed, true);
  });

  test("non-streaming response has the chat.completion shape", async () => {
    script([{ deltas: ["Hi there"] }]);

    const res: any = await client().chat.completions.create(body({ stream: false }) as any);

    assert.equal(res.object, "chat.completion");
    assert.equal(res.choices[0].message.role, "assistant");
    assert.equal(res.choices[0].message.content, "Hi there");
    assert.equal(res.choices[0].finish_reason, "stop");
    assert.equal(res.cost_micros, 42);
    assert.equal(alpha.calls[0]!.streamed, false);
  });

  test("unregistered model → SDK gets a 404 before any stream opens", async () => {
    script([]);
    await assert.rejects(client().chat.completions.create(body({ model: "test/nope" }) as any), {
      status: 404,
    });
  });
});

// ─── Failure handling ────────────────────────────────────────
describe("streaming failures", () => {
  test("failure before the first token → fallback provider streams the answer", async () => {
    script([{ error: httpError(503) }], [{ deltas: ["from beta"] }]);
    const { res, text } = await rawStream({ model: "test/duo" });

    assert.equal(res.status, 200);
    assert.match(text, /"content":"from beta"/);
    assert.equal(alpha.calls.length, 1);
    assert.equal(beta.calls.length, 1);
    assert.equal(charges.length, 1);
  });

  test("failure mid-stream → in-band error event, no fallback, no charge", async () => {
    script([{ deltas: ["partial"], error: httpError(503) }], [{ deltas: ["never"] }]);
    const { res, text } = await rawStream({ model: "test/duo" });

    assert.equal(res.status, 200, "headers were already sent");
    assert.match(text, /"content":"partial"/);
    assert.match(text, /"code":"stream_interrupted"/);
    assert.ok(text.endsWith("data: [DONE]\n\n"));
    assert.doesNotMatch(text, /never/);
    assert.equal(beta.calls.length, 0);
    assert.equal(charges.length, 0);
    assert.equal(trackers[0]!.status, "error");
  });

  test("the SDK surfaces a mid-stream error as an exception", async () => {
    script([{ deltas: ["partial"], error: httpError(503) }]);
    const stream = await client().chat.completions.create(body() as any);

    await assert.rejects(async () => {
      for await (const _ of stream as any) {
        // drain
      }
    }, /Stream interrupted/);
  });

  test("client disconnect aborts the provider call and charges nothing", async () => {
    script([{ deltas: ["first"], waitForAbort: true }]);
    const abort = new AbortController();

    const res = await fetch(`${baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-key" },
      body: JSON.stringify(body()),
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    await reader.read(); // first chunk arrived → stream is live
    abort.abort();

    // wait for the server to notice the disconnect
    const deadline = Date.now() + 2000;
    while (trackers[0]?.status !== "error" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.equal(alpha.calls[0]!.options.signal?.aborted, true, "provider saw the abort");
    assert.equal(trackers[0]!.status, "error");
    assert.equal(charges.length, 0);

    // the gateway is still healthy
    script([{ deltas: ["still up"] }]);
    const after = await rawStream();
    assert.match(after.text, /still up/);
  });
});

// ─── Billing ─────────────────────────────────────────────────
describe("billing", () => {
  test("a completed stream is charged once with the provider's cost", async () => {
    script([{ deltas: ["ok"] }]);
    await rawStream();
    assert.deepEqual(charges, [{ userId: 7, apiKeyId: 9, costMicros: 42n }]);
  });

  test("a non-streaming call is charged once", async () => {
    script([{ deltas: ["ok"] }]);
    await client().chat.completions.create(body({ stream: false }) as any);
    assert.deepEqual(charges, [{ userId: 7, apiKeyId: 9, costMicros: 42n }]);
  });

  test("BYOK calls are never charged", async () => {
    script([{ deltas: ["ok"] }, { deltas: ["ok"] }]);
    await rawStream({ extra: { byok: { alpha: "user-key" } } });
    await client().chat.completions.create(body({ stream: false, extra: { byok: { alpha: "user-key" } } }) as any);
    assert.equal(charges.length, 0);
    assert.equal(alpha.calls[0]!.apiKey, "user-key");
  });

  // regression: user errors (e.g. an invalid BYOK key) used to become a 500
  test("provider 400 error returns 400 to the client, uncharged", async () => {
    script([{ error: httpError(400, "API key not valid") }, { error: httpError(400, "API key not valid") }]);

    const streamed = await rawStream();
    assert.equal(streamed.res.status, 400);
    assert.match(streamed.text, /API key not valid/);

    await assert.rejects(client().chat.completions.create(body({ stream: false }) as any), { status: 400 });
    assert.equal(charges.length, 0);
  });
});

// ─── max_tokens ──────────────────────────────────────────────
// regression: max_tokens was dropped, so providers reserved their full output
// limit (OpenRouter then refused low-balance requests with 402)
describe("max_tokens", () => {
  test("max_tokens and max_completion_tokens reach the provider", async () => {
    script([{ deltas: ["ok"] }, { deltas: ["ok"] }, { deltas: ["ok"] }]);
    await rawStream({ max_tokens: 50 });
    await client().chat.completions.create(body({ stream: false, max_completion_tokens: 60 }) as any);
    await client().chat.completions.create(body({ stream: false }) as any);
    assert.equal(alpha.calls[0]!.options.maxTokens, 50);
    assert.equal(alpha.calls[1]!.options.maxTokens, 60);
    assert.equal(alpha.calls[2]!.options.maxTokens, undefined);
  });

  test("invalid max_tokens → 400, provider never called", async () => {
    script([]);
    for (const bad of [0, -5, 1.5, "100"]) {
      const { res } = await rawStream({ max_tokens: bad });
      assert.equal(res.status, 400, `max_tokens=${JSON.stringify(bad)}`);
    }
    assert.equal(alpha.calls.length, 0);
  });
});
