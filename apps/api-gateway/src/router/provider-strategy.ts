import type { ModelConfig, ProviderConfig } from "@repo/types";

const totalCost = (p: ProviderConfig) => p.cost.input + p.cost.output;

// Order a model's routes for the requested strategy. Metrics are 0..1 and
// higher is better (latency 1 = fastest), so those sort descending.
// Array.sort is stable: ties keep config order.
export function getProviderStrategy(modelConfig: ModelConfig, type: string): ProviderConfig[] {
  const providers = [...modelConfig.providers];

  switch (type) {
    case "cheap":
      return providers.sort((a, b) => totalCost(a) - totalCost(b));
    case "fast":
    case "latency":
      return providers.sort((a, b) => b.metrics.latency - a.metrics.latency);
    case "throughput":
      return providers.sort((a, b) => b.metrics.throughput - a.metrics.throughput);
    case "reliable":
      return providers.sort((a, b) => b.metrics.reliability - a.metrics.reliability);
    default: {
      const score = (p: ProviderConfig) => p.metrics.reliability * 0.5 - totalCost(p);
      return providers.sort((a, b) => score(b) - score(a));
    }
  }
}
