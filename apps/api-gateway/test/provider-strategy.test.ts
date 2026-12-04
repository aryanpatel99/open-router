import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { ModelConfig } from "@repo/types";
import { getProviderStrategy } from "../src/router/provider-strategy.ts";

const route = (provider: string, cost: number, latency: number, throughput: number, reliability: number) => ({
  provider,
  provider_model: "m",
  cost: { input: cost, output: cost },
  metrics: { latency, throughput, reliability },
});

// slow: cheap but slow; quick: fast but pricey; sturdy: most reliable
const MODEL: ModelConfig = {
  max_tokens: 1,
  streaming: true,
  providers: [route("slow", 1, 0.2, 0.3, 0.9), route("quick", 5, 0.95, 0.5, 0.8), route("sturdy", 3, 0.5, 0.9, 0.99)],
};

const order = (strategy: string) => getProviderStrategy(MODEL, strategy).map((p) => p.provider);

describe("provider strategy", () => {
  test("cheap → lowest cost first", () => assert.deepEqual(order("cheap"), ["slow", "sturdy", "quick"]));

  // regression: latency is "higher = faster" but was sorted ascending, so
  // "fast" picked the slowest provider; "latency" fell through to the default
  test("fast / latency → fastest first", () => {
    assert.deepEqual(order("fast"), ["quick", "sturdy", "slow"]);
    assert.deepEqual(order("latency"), ["quick", "sturdy", "slow"]);
  });

  test("throughput → highest first", () => assert.deepEqual(order("throughput"), ["sturdy", "quick", "slow"]));
  test("reliable → most reliable first", () => assert.deepEqual(order("reliable"), ["sturdy", "slow", "quick"]));

  test("does not reorder the config itself", () => {
    order("fast");
    assert.deepEqual(MODEL.providers.map((p) => p.provider), ["slow", "quick", "sturdy"]);
  });
});
