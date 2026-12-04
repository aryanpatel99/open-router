import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { modelProvider, modelRegistry } from "@repo/config";
import { costCalculation } from "@repo/utils";
import type { ModelConfigMap } from "@repo/types";
import {
  OpenAICompatibleProvider,
  OPENAI_COMPATIBLE_PROVIDERS,
} from "../src/providers/openai-compatible-provider.ts";
import { LLMRouter, MissingApiKeyError, defaultProviders } from "../src/router/llm-router.ts";
import { GeminiProvider } from "../src/providers/gemini-provider.ts";
import { decide, RouterAction } from "../src/router/decision-engine.ts";
import { classifyErrorUniversal, DecisionBucket } from "../src/errors/index.ts";
import { parseByok } from "../src/router/byok.ts";
import { FAST_RETRY, RecordingTracker, ScriptedProvider, makeRequest } from "./helpers.ts";

// ─── Fake HTTP for the openai SDK ────────────────────────────
interface SeenRequest {
  url: string;
  headers: Headers;
  body: any;
}

function fakeFetch(respond: (req: SeenRequest, init: RequestInit) => Response | Promise<Response>) {
  const seen: SeenRequest[] = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const req = {
      url: String(url),
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    seen.push(req);
    return respond(req, init);
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function sse(events: unknown[]): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const USAGE = {
  prompt_tokens: 1000,
  completion_tokens: 300,
  total_tokens: 1300,
  prompt_tokens_details: { cached_tokens: 200 },
  completion_tokens_details: { reasoning_tokens: 100 },
};

function provider(fetch: typeof globalThis.fetch) {
  return new OpenAICompatibleProvider({
    name: "openai",
    baseURL: "https://api.example.test/v1",
    registryPrefix: "openai/",
    fetch,
  });
}

const messages = [{ role: "user" as const, content: "hi" }];

// ─── OpenAI-compatible provider ──────────────────────────────
describe("OpenAI-compatible provider", () => {
  test("non-streamed: sends the request and maps content, usage and cost", async () => {
    const { fetch, seen } = fakeFetch(() =>
      json({
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "gpt-4o-mini-2024-07-18",
        choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "length" }],
        usage: USAGE,
      }),
    );

    const res = await provider(fetch).generateChat("gpt-4o-mini", messages, { temperature: 0.2 }, "sk-test");

    assert.equal(seen[0]!.url, "https://api.example.test/v1/chat/completions");
    assert.equal(seen[0]!.headers.get("authorization"), "Bearer sk-test");
    assert.deepEqual(seen[0]!.body, { model: "gpt-4o-mini", messages, temperature: 0.2 });

    assert.equal(res.content, "Hello");
    assert.equal(res.finishReason, "length");
    assert.equal(res.modelVersion, "gpt-4o-mini-2024-07-18");
    assert.equal(res.promptTokens, 1000);
    assert.equal(res.cacheReadTokens, 200);
    // reasoning is split out of completion_tokens so it is billed once
    assert.equal(res.thoughtsTokens, 100);
    assert.equal(res.completionTokens, 200);
    assert.equal(res.totalTokens, 1300);

    const expected = costCalculation("openai/gpt-4o-mini", {
      promptTokenCount: 1000,
      candidatesTokenCount: 200,
      thoughtsTokenCount: 100,
      cacheReadTokenCount: 200,
    });
    assert.ok(expected > 0n);
    assert.equal(res.costMicros, expected);
  });

  test("registrySlug overrides the prefix for pricing", async () => {
    const { fetch } = fakeFetch(() =>
      json({
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "llama-3.3-70b-versatile",
        choices: [{ index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
    );
    const res = await provider(fetch).generateChat(
      "llama-3.3-70b-versatile",
      messages,
      { registrySlug: "meta-llama/llama-3.3-70b-instruct" },
      "k",
    );
    const expected = costCalculation("meta-llama/llama-3.3-70b-instruct", {
      promptTokenCount: 10,
      candidatesTokenCount: 10,
    });
    assert.ok(expected > 0n);
    assert.equal(res.costMicros, expected);
  });

  // regression: when the provider served a different (priced) model, we
  // billed the requested model's price
  test("bills the served model when it differs and is priced", async () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 };
    const { fetch } = fakeFetch(() =>
      json({
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "gpt-oss-120b",
        choices: [{ index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" }],
        usage,
      }),
    );
    const res = await provider(fetch).generateChat("gpt-oss-20b", messages, {}, "k");
    const tokens = { promptTokenCount: 1000, candidatesTokenCount: 1000 };
    const served = costCalculation("openai/gpt-oss-120b", tokens);
    assert.notEqual(served, costCalculation("openai/gpt-oss-20b", tokens));
    assert.equal(res.costMicros, served);
  });

  test("Gemini: bills the served model when Google swaps it", () => {
    const gemini = new GeminiProvider() as any;
    const usage = { promptTokenCount: 1000, candidatesTokenCount: 1000, totalTokenCount: 2000 };
    const res = gemini.buildResponse("gemini-3.5-flash", {}, "x", { modelVersion: "gemini-3.5-flash-lite" }, usage, "STOP");
    const tokens = { promptTokenCount: 1000, candidatesTokenCount: 1000 };
    const served = costCalculation("google/gemini-3.5-flash-lite", tokens);
    assert.notEqual(served, costCalculation("google/gemini-3.5-flash", tokens));
    assert.equal(res.costMicros, served);

    // an unpriced served id keeps the requested model's price
    const unknown = gemini.buildResponse("gemini-3.5-flash", {}, "x", { modelVersion: "gemini-9-secret" }, usage, "STOP");
    assert.equal(unknown.costMicros, costCalculation("google/gemini-3.5-flash", tokens));
  });

  test("streamed: forwards deltas in order and reads usage from the final chunk", async () => {
    const chunk = (delta: object, finish: string | null = null) => ({
      id: "s1",
      object: "chat.completion.chunk",
      created: 1,
      model: "gpt-4o-mini",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    const { fetch, seen } = fakeFetch(() =>
      sse([
        chunk({ role: "assistant", content: "" }),
        chunk({ content: "Hel" }),
        chunk({ content: "lo" }),
        chunk({}, "stop"),
        { id: "s1", object: "chat.completion.chunk", created: 1, model: "gpt-4o-mini", choices: [], usage: USAGE },
      ]),
    );

    const deltas: string[] = [];
    const res = await provider(fetch).streamChat("gpt-4o-mini", messages, {}, "k", (t) => deltas.push(t));

    assert.equal(seen[0]!.body.stream, true);
    assert.deepEqual(seen[0]!.body.stream_options, { include_usage: true });
    assert.deepEqual(deltas, ["Hel", "lo"]);
    assert.equal(res.content, "Hello");
    assert.equal(res.finishReason, "stop");
    assert.equal(res.promptTokens, 1000);
    assert.ok(res.costMicros > 0n);
  });

  test("maxTokens is sent as max_tokens by default", async () => {
    const { fetch, seen } = fakeFetch(() => sse([]));
    await provider(fetch).streamChat("m", messages, { maxTokens: 64 }, "k", () => {});
    assert.equal(seen[0]!.body.max_tokens, 64);
    assert.equal(seen[0]!.body.max_completion_tokens, undefined);
  });

  test("OpenAI and Groq get max_completion_tokens instead", async () => {
    for (const name of ["openai", "groq"]) {
      const config = OPENAI_COMPATIBLE_PROVIDERS.find((p) => p.name === name)!;
      const { fetch, seen } = fakeFetch(() =>
        json({ id: "c", object: "chat.completion", created: 1, model: "m", choices: [], usage: null }),
      );
      await new OpenAICompatibleProvider({ ...config, fetch }).generateChat("m", messages, { maxTokens: 64 }, "k");
      assert.equal(seen[0]!.body.max_completion_tokens, 64, name);
      assert.equal(seen[0]!.body.max_tokens, undefined, name);
    }
  });

  test("abort signal stops the request", async () => {
    const { fetch } = fakeFetch(
      (_req, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );
    const controller = new AbortController();
    const call = provider(fetch).streamChat("m", messages, { signal: controller.signal }, "k", () => {});
    setImmediate(() => controller.abort());
    await assert.rejects(call);
  });

  // the router owns retries; SDK retries would multiply every attempt
  test("SDK does not retry on its own", async () => {
    const { fetch, seen } = fakeFetch(() => json({ error: { message: "overloaded" } }, 503));
    const err = await provider(fetch).generateChat("m", messages, {}, "k").catch((e) => e);
    assert.equal(seen.length, 1);
    assert.equal(decide(err, 0, 3), RouterAction.FALLBACK_PROVIDER);
  });

  test("429 from the provider → router retries", async () => {
    const { fetch } = fakeFetch(() => json({ error: { message: "slow down" } }, 429));
    const err = await provider(fetch).generateChat("m", messages, {}, "k").catch((e) => e);
    assert.equal(decide(err, 0, 3), RouterAction.RETRY);
  });

  // regression: the SDK wraps network failures in APIConnectionError, which
  // never sets `name`, so it was classified as an unknown error (no retry)
  test("network failure (SDK APIConnectionError) → router retries", async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const err = await provider(fetch).generateChat("m", messages, {}, "k").catch((e) => e);
    assert.equal(classifyErrorUniversal(err).errorName, "APIConnectionError");
    assert.equal(decide(err, 0, 3), RouterAction.RETRY);
  });
});

// ─── Router: routes, keys and BYOK ───────────────────────────
const metrics = { latency: 1, throughput: 1, reliability: 1 };

const MODELS: ModelConfigMap = {
  alias: {
    max_tokens: 1000,
    streaming: true,
    providers: [
      {
        provider: "alpha",
        provider_model: "alpha-native-id",
        registry_slug: "vendor/alias",
        cost: { input: 1, output: 1 },
        metrics,
      },
      { provider: "beta", provider_model: "beta-native-id", cost: { input: 2, output: 2 }, metrics },
    ],
  },
};

function router(providers: ScriptedProvider[], getApiKey?: (p: string) => string) {
  return new LLMRouter({
    providers: new Map(providers.map((p) => [p.providerName, p])),
    models: MODELS,
    retryPolicy: FAST_RETRY,
    getApiKey,
    createTracker: (input, owner) => new RecordingTracker(input, owner),
  });
}

const request = (overrides = {}) => makeRequest({ model_slug: ["test/alias"], ...overrides });

describe("router (multi-provider)", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  // regression: the router used to send the config key ("alias") instead of
  // the provider's own model id
  test("sends the route's provider_model and registry_slug", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["ok"] }]);
    await router([alpha], () => "k").callLlm(request());
    assert.equal(alpha.calls[0]!.model, "alpha-native-id");
    assert.equal(alpha.calls[0]!.options.registrySlug, "vendor/alias");
    assert.equal(alpha.calls[0]!.options.maxTokens, undefined);
  });

  test("missing platform key → next provider", async () => {
    const alpha = new ScriptedProvider("alpha", []);
    const beta = new ScriptedProvider("beta", [{ deltas: ["from beta"] }]);
    const keys = (p: string) => {
      if (p === "alpha") throw new MissingApiKeyError(p);
      return "beta-key";
    };
    const res = await router([alpha, beta], keys).callLlm(request());
    assert.equal(res.content, "from beta");
    assert.equal(beta.calls[0]!.apiKey, "beta-key");
  });

  test("platform keys are read from each provider's env var", async () => {
    delete process.env.GROQ_API_KEY;
    process.env.OPENAI_API_KEY = "env-openai-key";
    const groq = new ScriptedProvider("groq", []);
    const openai = new ScriptedProvider("openai", [{ deltas: ["ok"] }]);
    const r = new LLMRouter({
      providers: new Map([
        ["groq", groq],
        ["openai", openai],
      ]),
      models: {
        m: {
          max_tokens: 1000,
          streaming: true,
          providers: [
            { provider: "groq", provider_model: "m", cost: { input: 1, output: 1 }, metrics },
            { provider: "openai", provider_model: "m", cost: { input: 2, output: 2 }, metrics },
          ],
        },
      },
      retryPolicy: FAST_RETRY,
      createTracker: (input, owner) => new RecordingTracker(input, owner),
    });
    await r.callLlm(makeRequest({ model_slug: ["x/m"] }));
    assert.equal(groq.calls.length, 0);
    assert.equal(openai.calls[0]!.apiKey, "env-openai-key");
  });

  test("saved user key is used for its provider, platform key elsewhere", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: Object.assign(new Error("down"), { status: 503 }) }]);
    const beta = new ScriptedProvider("beta", [{ deltas: ["ok"] }]);
    const res = await router([alpha, beta], (p) => `platform-${p}`).callLlm(
      request({ user_keys: { alpha: "saved-alpha" } }),
    );
    assert.equal(alpha.calls[0]!.apiKey, "saved-alpha");
    // unlike extra.byok, saved keys don't block providers without one
    assert.equal(beta.calls[0]!.apiKey, "platform-beta");
    assert.equal(res.userKey, false);
  });

  test("response says when the user's own key served it", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["ok"] }]);
    const res = await router([alpha], () => "platform").callLlm(request({ user_keys: { alpha: "saved" } }));
    assert.equal(res.userKey, true);
  });

  // a user's key must never reach a provider that did not issue it
  test("BYOK key is only sent to its own provider", async () => {
    const alpha = new ScriptedProvider("alpha", []);
    const beta = new ScriptedProvider("beta", [{ deltas: ["ok"] }]);
    await router([alpha, beta], () => "platform").callLlm(request({ byok: { beta: "user-beta-key" } }));
    assert.equal(alpha.calls.length, 0);
    assert.equal(beta.calls[0]!.apiKey, "user-beta-key");
  });

  test("BYOK request never falls back to a platform key", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: Object.assign(new Error("down"), { status: 503 }) }]);
    const beta = new ScriptedProvider("beta", []);
    await assert.rejects(
      router([alpha, beta], () => "platform").callLlm(request({ byok: { alpha: "user-key" } })),
    );
    assert.equal(beta.calls.length, 0);
  });

  test("BYOK for a provider no requested model uses → user error", async () => {
    const alpha = new ScriptedProvider("alpha", []);
    const err = await router([alpha], () => "platform")
      .callLlm(request({ byok: { zeta: "k" } }))
      .catch((e) => e);
    assert.equal(classifyErrorUniversal(err).bucket, DecisionBucket.FIX_USER);
    assert.match(err.message, /zeta/);
  });
});

describe("parseByok", () => {
  test("legacy string → Google key", () => assert.deepEqual(parseByok(" AIza "), { google: "AIza" }));
  test("object → per-provider keys, blanks dropped", () =>
    assert.deepEqual(parseByok({ groq: "g", openai: " ", x: 1 }), { groq: "g" }));
  test("empty → undefined", () => {
    assert.equal(parseByok(""), undefined);
    assert.equal(parseByok({}), undefined);
    assert.equal(parseByok(undefined), undefined);
  });
});

// ─── Config sanity: no dead routes, no unpriced routes ───────
describe("model config", () => {
  const registered = defaultProviders();
  const prefixes = Object.fromEntries(OPENAI_COMPATIBLE_PROVIDERS.map((p) => [p.name, p.registryPrefix]));
  prefixes.google = "google/";

  for (const [name, model] of Object.entries(modelProvider)) {
    test(`${name}: every route has a provider and a price`, () => {
      for (const route of model.providers) {
        assert.ok(registered.has(route.provider), `${route.provider} is not implemented`);
        const slug = route.registry_slug ?? `${prefixes[route.provider]}${route.provider_model}`;
        assert.ok(modelRegistry[slug], `${slug} is not in the pricing registry`);
      }
    });
  }
});
