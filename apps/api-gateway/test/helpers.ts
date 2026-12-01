// Test doubles for the gateway. A scripted fake model (the provider) plus an
// in-memory telemetry recorder let the router and HTTP layer run end to end
// with no network, API key or database.
import type { ChatMessage, ModelConfigMap, NormalizedChatRequest } from "@repo/types";
import type {
  AIProvider,
  DeltaHandler,
  ProviderOptions,
  ProviderResponse,
} from "../src/providers/gemini-provider.ts";
import type { RunTracker, RunOwner } from "../src/telemetry/collector.ts";
import type { StepRequest, StepResponse } from "../src/telemetry/types.ts";
import { LLMRouter } from "../src/router/llm-router.ts";
import type { RetryPolicy } from "../src/router/retry-handler.ts";

// ─── Errors shaped like provider SDK errors (status drives classification)
export function httpError(status: number, message = `HTTP ${status}`): Error {
  return Object.assign(new Error(message), { status });
}

// ─── Scripted provider ───────────────────────────────────────
// Each call consumes the next script entry:
//   { deltas }                  → streams these pieces, then succeeds
//   { error }                   → fails before producing any output
//   { deltas, error }           → streams the pieces, then fails mid-response
//   { deltas, waitForAbort }    → streams the pieces, then hangs until aborted
export interface ScriptStep {
  deltas?: string[];
  error?: unknown;
  waitForAbort?: boolean;
  response?: Partial<ProviderResponse>;
}

export interface ProviderCall {
  model: string;
  messages: ChatMessage[];
  options: ProviderOptions;
  apiKey: string;
  streamed: boolean;
}

export class ScriptedProvider implements AIProvider {
  readonly calls: ProviderCall[] = [];
  private script: ScriptStep[];

  constructor(
    readonly providerName: string,
    script: ScriptStep[],
  ) {
    this.script = [...script];
  }

  private next(): ScriptStep {
    const step = this.script.shift();
    if (!step) throw new Error(`${this.providerName}: script exhausted (unexpected extra call)`);
    return step;
  }

  private respond(model: string, step: ScriptStep): ProviderResponse {
    return {
      content: (step.deltas ?? []).join(""),
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
      thoughtsTokens: 0,
      cacheReadTokens: 0,
      costMicros: 42n,
      finishReason: "stop",
      modelVersion: model,
      ...step.response,
    };
  }

  async generateChat(model: string, messages: ChatMessage[], options: ProviderOptions, apiKey: string) {
    this.calls.push({ model, messages, options, apiKey, streamed: false });
    const step = this.next();
    if (step.error) throw step.error;
    return this.respond(model, step);
  }

  async streamChat(
    model: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
    onDelta: DeltaHandler,
  ) {
    this.calls.push({ model, messages, options, apiKey, streamed: true });
    const step = this.next();

    for (const delta of step.deltas ?? []) {
      onDelta(delta);
      await new Promise((r) => setImmediate(r)); // let the chunk reach the socket
    }

    if (step.waitForAbort) {
      await new Promise<void>((_, reject) => {
        const fail = () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
        if (options.signal?.aborted) return fail();
        options.signal?.addEventListener("abort", fail, { once: true });
      });
    }

    if (step.error) throw step.error;
    return this.respond(model, step);
  }
}

// ─── In-memory telemetry ─────────────────────────────────────
export interface RecordedStep {
  model: string;
  provider: string;
  status: "pending" | "success" | "error";
  error?: string;
  response?: StepResponse;
}

export class RecordingTracker implements RunTracker {
  readonly runId = "test-run";
  readonly steps: RecordedStep[] = [];
  status: "pending" | "success" | "error" = "pending";
  error?: string;
  result?: StepResponse;

  constructor(
    readonly input: StepRequest,
    readonly owner: RunOwner,
  ) {}

  startStep(model: string, provider: string): number {
    this.steps.push({ model, provider, status: "pending" });
    return this.steps.length - 1;
  }
  completeStep(i: number, response: StepResponse) {
    Object.assign(this.steps[i]!, { status: "success", response });
  }
  failStep(i: number, error: string) {
    Object.assign(this.steps[i]!, { status: "error", error });
  }
  completeRun(response: StepResponse) {
    this.status = "success";
    this.result = response;
  }
  failRun(error: string) {
    this.status = "error";
    this.error = error;
  }
}

// ─── Fixtures ────────────────────────────────────────────────
const metrics = { latency: 1, throughput: 1, reliability: 1 };

// "solo": one provider. "duo": alpha is cheaper, so the "cheap" strategy
// tries alpha first and beta as the provider fallback.
export const TEST_MODELS: ModelConfigMap = {
  solo: {
    max_tokens: 1000,
    streaming: true,
    providers: [{ provider: "alpha", provider_model: "solo", cost: { input: 1, output: 1 }, metrics }],
  },
  duo: {
    max_tokens: 1000,
    streaming: true,
    providers: [
      { provider: "beta", provider_model: "duo", cost: { input: 2, output: 2 }, metrics },
      { provider: "alpha", provider_model: "duo", cost: { input: 1, output: 1 }, metrics },
    ],
  },
};

// zero delay so retry tests run instantly
export const FAST_RETRY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 0,
  backoff: 1,
  maxDelayMs: 0,
  jitterMs: 0,
};

export function makeRequest(overrides: Partial<NormalizedChatRequest> = {}): NormalizedChatRequest {
  return {
    model_slug: ["test/solo"],
    messages: [{ role: "user", content: "hi" }],
    temperature: 0.5,
    provider: "cheap",
    streaming: false,
    preset: false,
    message_transform: false,
    ...overrides,
  };
}

export function makeRouter(providers: ScriptedProvider[]) {
  const trackers: RecordingTracker[] = [];
  const router = new LLMRouter({
    providers: new Map(providers.map((p) => [p.providerName, p])),
    models: TEST_MODELS,
    retryPolicy: FAST_RETRY,
    getApiKey: (provider) => `platform-key-${provider}`,
    createTracker: (input, owner) => {
      const t = new RecordingTracker(input, owner);
      trackers.push(t);
      return t;
    },
  });
  return { router, trackers };
}
