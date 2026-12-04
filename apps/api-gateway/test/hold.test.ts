import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { ModelConfigMap, ModelRegistryEntry } from "@repo/types";
import { estimateHoldMicros, estimateInputTokens } from "../src/billing/hold.ts";
import { makeRequest } from "./helpers.ts";

const metrics = { latency: 1, throughput: 1, reliability: 1 };
const cost = { input: 1, output: 1 };

// prices in micros per 1M tokens (1_000_000 = $1 per 1M tokens)
function entry(input: number, output: number, maxOutput: number, reasoning?: number): ModelRegistryEntry {
  return {
    cost_per_token: { input: BigInt(input), output: BigInt(output), reasoning: reasoning ? BigInt(reasoning) : undefined },
    max_output_tokens: maxOutput,
  } as ModelRegistryEntry;
}

const REGISTRY = {
  "cheap/m": entry(1_000_000, 2_000_000, 1000),
  "pricey/m": entry(3_000_000, 10_000_000, 1000),
  "think/m": entry(1_000_000, 1_000_000, 1000, 5_000_000),
};

const MODELS: ModelConfigMap = {
  a: {
    max_tokens: 1,
    streaming: true,
    providers: [
      { provider: "x", provider_model: "a", registry_slug: "cheap/m", cost, metrics },
      { provider: "y", provider_model: "a", registry_slug: "pricey/m", cost, metrics },
    ],
  },
  b: { max_tokens: 1, streaming: true, providers: [{ provider: "x", provider_model: "b", registry_slug: "think/m", cost, metrics }] },
  unpriced: { max_tokens: 1, streaming: true, providers: [{ provider: "x", provider_model: "u", registry_slug: "none/m", cost, metrics }] },
};

const req = (o = {}) => makeRequest({ messages: [{ role: "user", content: "x".repeat(300) }], ...o });

describe("billing hold estimate", () => {
  test("input tokens are estimated on the high side", () => {
    // 300 chars / 3 + 8 framing
    assert.equal(estimateInputTokens(req()), 108);
  });

  test("hold covers the most expensive route the router may use", () => {
    // pricey: 108 in × $3/M + 1000 out × $10/M = 324 + 10_000 micros
    assert.equal(estimateHoldMicros(req({ model_slug: ["t/a"] }), MODELS, REGISTRY), 10_324n);
  });

  test("max_tokens lowers the hold", () => {
    assert.equal(estimateHoldMicros(req({ model_slug: ["t/a"], max_tokens: 100 }), MODELS, REGISTRY), 1_324n);
  });

  test("fallback models count too", () => {
    const one = estimateHoldMicros(req({ model_slug: ["t/b"] }), MODELS, REGISTRY);
    const both = estimateHoldMicros(req({ model_slug: ["t/b", "t/a"] }), MODELS, REGISTRY);
    assert.equal(both, 10_324n);
    assert.ok(both > one);
  });

  test("output is priced at the reasoning rate when that is higher", () => {
    // 108 × $1/M + 1000 × $5/M
    assert.equal(estimateHoldMicros(req({ model_slug: ["t/b"] }), MODELS, REGISTRY), 5_108n);
  });

  test("unknown or unpriced models hold nothing (the router rejects them)", () => {
    assert.equal(estimateHoldMicros(req({ model_slug: ["t/unpriced", "t/missing"] }), MODELS, REGISTRY), 0n);
  });
});
