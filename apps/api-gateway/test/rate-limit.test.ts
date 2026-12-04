import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { KeyRateLimiter } from "../src/middleware/keyRateLimit.ts";

function harness(rpm: number, tpm: number) {
  let now = 1_000_000;
  const limiter = new KeyRateLimiter(() => now);
  const req: any = { apiKey: { id: 1, rateLimitRPM: rpm, rateLimitTPM: tpm } };
  const attempt = () => {
    let status = 200;
    let passed = false;
    const res: any = { setHeader() {}, status: (s: number) => ((status = s), res), json: () => res };
    limiter.middleware(req, res, () => (passed = true));
    return passed ? 200 : status;
  };
  return { limiter, attempt, advance: (ms: number) => (now += ms) };
}

describe("per-key rate limits", () => {
  test("RPM: the request over the limit gets 429, the window resets", () => {
    const h = harness(2, 0);
    assert.deepEqual([h.attempt(), h.attempt(), h.attempt()], [200, 200, 429]);
    h.advance(61_000);
    assert.equal(h.attempt(), 200);
  });

  // regression: rateLimitTPM was stored on every key but never enforced
  test("TPM: once a minute's tokens reach the limit, requests get 429", () => {
    const h = harness(0, 1000);
    assert.equal(h.attempt(), 200);
    h.limiter.recordTokens(1, 600);
    assert.equal(h.attempt(), 200);
    h.limiter.recordTokens(1, 600); // 1200 ≥ 1000
    assert.equal(h.attempt(), 429);
    h.advance(61_000);
    assert.equal(h.attempt(), 200);
  });

  test("0 means unlimited", () => {
    const h = harness(0, 0);
    h.limiter.recordTokens(1, 10_000_000);
    for (let i = 0; i < 100; i++) assert.equal(h.attempt(), 200);
  });
});
