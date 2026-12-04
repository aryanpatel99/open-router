import type { ModelConfigMap, ModelRegistryEntry, NormalizedChatRequest } from "@repo/types";
import { modelProvider, modelRegistry } from "@repo/config";
import { registrySlugFor } from "../router/llm-router.ts";

// ─── Worst-case cost of a request, used as the billing hold ──
// Input is estimated from message length (≈3 chars per token, on the high
// side); output is max_tokens, or the model's output limit when unset. The
// hold is the most expensive route the router could end up using.

const CHARS_PER_TOKEN = 3;
const TOKENS_PER_MESSAGE = 8; // role + framing overhead

export function estimateInputTokens(normalized: NormalizedChatRequest): number {
  const chars = normalized.messages.reduce((n, m) => n + m.content.length, 0);
  return Math.ceil(chars / CHARS_PER_TOKEN) + TOKENS_PER_MESSAGE * normalized.messages.length;
}

export function estimateHoldMicros(
  normalized: NormalizedChatRequest,
  models: ModelConfigMap = modelProvider,
  registry: Record<string, ModelRegistryEntry> = modelRegistry,
): bigint {
  const inputTokens = BigInt(estimateInputTokens(normalized));
  let hold = 0n;

  for (const slug of normalized.model_slug) {
    const config = models[slug.split("/")[1] ?? ""];
    for (const route of config?.providers ?? []) {
      const entry = registry[registrySlugFor(route)];
      if (!entry) continue;

      const price = entry.cost_per_token;
      const outputPrice = price.reasoning && price.reasoning > price.output ? price.reasoning : price.output;
      const outputTokens = BigInt(normalized.max_tokens ?? entry.max_output_tokens);
      // prices are micros per 1M tokens; round up
      const cost = (inputTokens * price.input + outputTokens * outputPrice + 999_999n) / 1_000_000n;
      if (cost > hold) hold = cost;
    }
  }

  return hold;
}
