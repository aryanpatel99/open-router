import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { StreamInterruptedError } from "../src/router/llm-router.ts";
import { decide, RouterAction } from "../src/router/decision-engine.ts";
import { RetryHandler } from "../src/router/retry-handler.ts";
import { toOpenAIFinishReason } from "../src/providers/gemini-provider.ts";
import { ScriptedProvider, httpError, makeRequest, makeRouter } from "./helpers.ts";

// ─── Decision engine: error → action ─────────────────────────
describe("decision engine", () => {
  const cases: [string, unknown, RouterAction][] = [
    ["429 rate limit, attempts left → retry", httpError(429), RouterAction.RETRY],
    ["timeout message, attempts left → retry", new Error("socket timeout"), RouterAction.RETRY],
    ["503 → next provider", httpError(503), RouterAction.FALLBACK_PROVIDER],
    ["404 (e.g. retired model) → next provider", httpError(404), RouterAction.FALLBACK_PROVIDER],
    ["400 bad request → user's fault", httpError(400), RouterAction.FAIL_USER],
    ["401 bad platform key → our fault", httpError(401), RouterAction.FAIL_DEV],
    ["TypeError → our bug", new TypeError("x is undefined"), RouterAction.FAIL_DEV],
  ];

  // regression: these used to be misclassified (plain Error skipped the
  // message check; fetch's TypeError was treated as our own bug)
  cases.push(
    ["fetch failed (network drop) → retry", new TypeError("fetch failed"), RouterAction.RETRY],
    [
      "fetch failed with ECONNRESET cause → retry",
      Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }),
      RouterAction.RETRY,
    ],
    ["ETIMEDOUT code → retry", Object.assign(new Error("connect"), { code: "ETIMEDOUT" }), RouterAction.RETRY],
    ["plain 'rate limit' message → retry", new Error("Rate limit reached"), RouterAction.RETRY],
  );

  // regression: 402 and 413 were unmapped (UNKNOWN), and status or network
  // codes nested in `cause` were ignored
  cases.push(
    ["402 (our provider account is out of credit) → next provider", httpError(402), RouterAction.FALLBACK_PROVIDER],
    ["413 prompt too large → user's fault", httpError(413), RouterAction.FAIL_USER],
    ["status inside cause → classified by it", new Error("wrapped", { cause: { status: 429 } }), RouterAction.RETRY],
    ["network code inside cause → retry", new Error("wrapped", { cause: { code: "ECONNRESET" } }), RouterAction.RETRY],
  );

  for (const [name, error, expected] of cases) {
    test(name, () => assert.equal(decide(error, 0, 3), expected));
  }

  test("retryable error on the last attempt → next provider", () => {
    assert.equal(decide(httpError(429), 2, 3), RouterAction.FALLBACK_PROVIDER);
  });
});

describe("retry handler", () => {
  test("exponential backoff, capped, no jitter", () => {
    const h = new RetryHandler({ maxAttempts: 5, baseDelayMs: 100, backoff: 2, maxDelayMs: 500, jitterMs: 0 });
    assert.deepEqual([0, 1, 2, 3].map((a) => h.computeDelay(a)), [100, 200, 400, 500]);
  });

  test("jitter stays within bounds", () => {
    const h = new RetryHandler({ maxAttempts: 3, baseDelayMs: 100, backoff: 2, maxDelayMs: 1000, jitterMs: 50 });
    for (let i = 0; i < 50; i++) {
      const d = h.computeDelay(0);
      assert.ok(d >= 100 && d < 150, `delay ${d} out of range`);
    }
  });
});

describe("finish_reason mapping (Gemini → OpenAI)", () => {
  // regression: Gemini's raw "STOP" used to leak into responses
  test("maps known reasons", () => {
    assert.equal(toOpenAIFinishReason("STOP"), "stop");
    assert.equal(toOpenAIFinishReason(undefined), "stop");
    assert.equal(toOpenAIFinishReason("MAX_TOKENS"), "length");
    assert.equal(toOpenAIFinishReason("SAFETY"), "content_filter");
    assert.equal(toOpenAIFinishReason("OTHER"), "other");
  });
});

// ─── Router: retry, fallback, telemetry ──────────────────────
describe("router (non-streaming)", () => {
  test("success on the first try records one successful step", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["hello"] }]);
    const { router, trackers } = makeRouter([alpha]);

    const res = await router.callLlm(makeRequest(), { userId: 1, apiKeyId: 2 });

    assert.equal(res.content, "hello");
    assert.equal(alpha.calls.length, 1);
    assert.equal(alpha.calls[0]!.model, "solo");
    assert.equal(alpha.calls[0]!.apiKey, "platform-key-alpha");
    assert.equal(alpha.calls[0]!.options.temperature, 0.5);
    assert.equal(alpha.calls[0]!.streamed, false);

    const [t] = trackers;
    assert.equal(t!.status, "success");
    assert.deepEqual(t!.owner, { userId: 1, apiKeyId: 2 });
    assert.deepEqual(t!.steps.map((s) => s.status), ["success"]);
    assert.equal(t!.result?.costMicros, 42);
  });

  test("retryable error is retried on the same provider", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: httpError(429) }, { deltas: ["ok"] }]);
    const { router, trackers } = makeRouter([alpha]);

    const res = await router.callLlm(makeRequest());

    assert.equal(res.content, "ok");
    assert.equal(alpha.calls.length, 2);
    assert.deepEqual(trackers[0]!.steps.map((s) => s.status), ["error", "success"]);
  });

  test("retries exhausted → falls back to the next provider", async () => {
    const alpha = new ScriptedProvider("alpha", [
      { error: httpError(429) },
      { error: httpError(429) },
      { error: httpError(429) },
    ]);
    const beta = new ScriptedProvider("beta", [{ deltas: ["from beta"] }]);
    const { router, trackers } = makeRouter([alpha, beta]);

    const res = await router.callLlm(makeRequest({ model_slug: ["test/duo"] }));

    assert.equal(res.content, "from beta");
    assert.equal(alpha.calls.length, 3, "default policy = 3 attempts");
    assert.deepEqual(
      trackers[0]!.steps.map((s) => `${s.provider}:${s.status}`),
      ["alpha:error", "alpha:error", "alpha:error", "beta:success"],
    );
  });

  test("provider outage (503) skips retries and falls back immediately", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: httpError(503) }]);
    const beta = new ScriptedProvider("beta", [{ deltas: ["ok"] }]);
    const { router } = makeRouter([alpha, beta]);

    await router.callLlm(makeRequest({ model_slug: ["test/duo"] }));

    assert.equal(alpha.calls.length, 1);
    assert.equal(beta.calls.length, 1);
  });

  test("user error (400) fails fast: no retry, no fallback", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: httpError(400, "bad input") }]);
    const beta = new ScriptedProvider("beta", []);
    const { router, trackers } = makeRouter([alpha, beta]);

    await assert.rejects(router.callLlm(makeRequest({ model_slug: ["test/duo"] })), /bad input/);

    assert.equal(alpha.calls.length, 1);
    assert.equal(beta.calls.length, 0);
    assert.equal(trackers[0]!.status, "error");
  });

  test("extra.retry = 0 means a single attempt", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: httpError(429) }]);
    const { router } = makeRouter([alpha]);

    await assert.rejects(router.callLlm(makeRequest({ retry: 0 })), /All models and providers failed/);
    assert.equal(alpha.calls.length, 1);
  });

  test("user retries are capped at 5 (6 attempts)", async () => {
    const alpha = new ScriptedProvider("alpha", Array.from({ length: 6 }, () => ({ error: httpError(429) })));
    const { router } = makeRouter([alpha]);

    await assert.rejects(router.callLlm(makeRequest({ retry: 100 })));
    assert.equal(alpha.calls.length, 6);
  });

  test("unknown first model → falls back to the next model", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["solo answer"] }]);
    const { router } = makeRouter([alpha]);

    const res = await router.callLlm(makeRequest({ model_slug: ["test/missing", "test/solo"] }));
    assert.equal(res.content, "solo answer");
  });

  test("every model unknown → ModelNotRegisteredError", async () => {
    const { router, trackers } = makeRouter([]);

    await assert.rejects(router.callLlm(makeRequest({ model_slug: ["test/nope"] })), {
      name: "ModelNotRegisteredError",
    });
    assert.equal(trackers[0]!.status, "error");
  });

  test("BYOK key is passed to the provider instead of the platform key", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["ok"] }]);
    const { router } = makeRouter([alpha]);

    await router.callLlm(makeRequest({ byok: { alpha: "user-own-key" } }));
    assert.equal(alpha.calls[0]!.apiKey, "user-own-key");
  });
});

// ─── Router: streaming rules ─────────────────────────────────
describe("router (streaming)", () => {
  test("deltas are forwarded in order and the full response is returned", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["Hel", "lo"] }]);
    const { router } = makeRouter([alpha]);
    const seen: string[] = [];

    const res = await router.callLlm(makeRequest(), {}, { onDelta: (t) => seen.push(t) });

    assert.deepEqual(seen, ["Hel", "lo"]);
    assert.equal(res.content, "Hello");
    assert.equal(alpha.calls[0]!.streamed, true);
  });

  test("failure before the first token still retries and falls back", async () => {
    const alpha = new ScriptedProvider("alpha", [{ error: httpError(503) }]);
    const beta = new ScriptedProvider("beta", [{ error: httpError(429) }, { deltas: ["ok"] }]);
    const { router } = makeRouter([alpha, beta]);
    const seen: string[] = [];

    await router.callLlm(makeRequest({ model_slug: ["test/duo"] }), {}, { onDelta: (t) => seen.push(t) });

    assert.deepEqual(seen, ["ok"], "only the successful attempt's text reaches the client");
    assert.equal(beta.calls.length, 2);
  });

  test("failure after tokens were sent: no retry, no fallback", async () => {
    // a retry or fallback here would splice a second answer onto the first
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["partial"], error: httpError(503) }]);
    const beta = new ScriptedProvider("beta", [{ deltas: ["should never be used"] }]);
    const { router, trackers } = makeRouter([alpha, beta]);
    const seen: string[] = [];

    await assert.rejects(
      router.callLlm(makeRequest({ model_slug: ["test/duo"] }), {}, { onDelta: (t) => seen.push(t) }),
      StreamInterruptedError,
    );

    assert.deepEqual(seen, ["partial"]);
    assert.equal(alpha.calls.length, 1);
    assert.equal(beta.calls.length, 0);
    assert.equal(trackers[0]!.status, "error");
  });

  test("even a retryable error is not retried once tokens were sent", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["a"], error: httpError(429) }]);
    const { router } = makeRouter([alpha]);

    await assert.rejects(router.callLlm(makeRequest(), {}, { onDelta: () => {} }), StreamInterruptedError);
    assert.equal(alpha.calls.length, 1);
  });

  test("client abort stops the run without retrying", async () => {
    const alpha = new ScriptedProvider("alpha", [{ deltas: ["a"], waitForAbort: true }]);
    const { router } = makeRouter([alpha]);
    const abort = new AbortController();

    const call = router.callLlm(makeRequest(), {}, {
      signal: abort.signal,
      onDelta: () => abort.abort(),
    });

    await assert.rejects(call, StreamInterruptedError);
    assert.equal(alpha.calls.length, 1);
    assert.equal(alpha.calls[0]!.options.signal, abort.signal, "signal reaches the provider");
  });
});
