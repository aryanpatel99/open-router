import {
  type AIProvider,
  type ProviderResponse,
  type DeltaHandler,
  GeminiProvider,
} from "../providers/gemini-provider.ts";
import {
  OpenAICompatibleProvider,
  OPENAI_COMPATIBLE_PROVIDERS,
} from "../providers/openai-compatible-provider.ts";
import type { NormalizedChatRequest, ModelConfigMap, ProviderConfig } from "@repo/types";
import { modelProvider } from "@repo/config";
import { messageTransformer } from "../transform/message-transformer.ts";
import { RetryHandler, type RetryPolicy, DEFAULT_RETRY_POLICY } from "./retry-handler.ts";
import { getProviderStrategy } from "./provider-strategy.ts";
import { decide, RouterAction } from "./decision-engine.ts";
import {
  TelemetryCollector,
  type RunOwner,
  type RunTracker,
  type RunTrackerFactory,
} from "../telemetry/collector.ts";
import "dotenv/config";

// cap user-supplied retries so one request can't hammer a provider
const MAX_USER_RETRIES = 5;

export interface CallOptions {
  // set → stream the response, calling onDelta with each text chunk
  onDelta?: DeltaHandler;
  // aborted when the client disconnects
  signal?: AbortSignal;
}

// Thrown once output has already reached the client: retrying or falling
// back would send a second, different answer, so the router must stop.
export class StreamInterruptedError extends Error {
  constructor(cause: unknown) {
    super((cause as Error)?.message || String(cause));
    this.name = "StreamInterruptedError";
    this.cause = cause;
  }
}

// Everything the router talks to. Defaults are the real implementations;
// tests pass scripted fakes so no network, API key or database is needed.
export interface RouterDeps {
  providers?: Map<string, AIProvider>;
  models?: ModelConfigMap;
  retryPolicy?: RetryPolicy;
  createTracker?: RunTrackerFactory;
  getApiKey?: (providerName: string) => string;
}

// provider name → env var holding the platform key
export const PROVIDER_ENV_KEYS: Record<string, string> = {
  google: "GEMINI_API_KEY",
  ...Object.fromEntries(OPENAI_COMPATIBLE_PROVIDERS.map((p) => [p.name, p.envKey])),
};

// provider name → prefix of its models in the pricing registry
export const REGISTRY_PREFIXES: Record<string, string> = {
  google: "google/",
  ...Object.fromEntries(OPENAI_COMPATIBLE_PROVIDERS.map((p) => [p.name, p.registryPrefix])),
};

// pricing registry id for a route, e.g. groq's llama → "meta-llama/llama-3.3-70b-instruct"
export function registrySlugFor(route: ProviderConfig): string {
  return route.registry_slug ?? `${REGISTRY_PREFIXES[route.provider] ?? ""}${route.provider_model}`;
}

export class MissingApiKeyError extends Error {
  constructor(providerName: string) {
    super(`No API key configured for provider '${providerName}' (${PROVIDER_ENV_KEYS[providerName] ?? "unknown env var"}).`);
    this.name = "MissingApiKeyError";
  }
}

function envApiKey(providerName: string): string {
  const envVar = PROVIDER_ENV_KEYS[providerName];
  const key = envVar ? process.env[envVar] : undefined;
  if (!key) throw new MissingApiKeyError(providerName);
  return key;
}

export function defaultProviders(): Map<string, AIProvider> {
  const providers = new Map<string, AIProvider>([["google", new GeminiProvider()]]);
  for (const config of OPENAI_COMPATIBLE_PROVIDERS) {
    providers.set(config.name, new OpenAICompatibleProvider(config));
  }
  return providers;
}

export class LLMRouter {
  private providers: Map<string, AIProvider>;
  private models: ModelConfigMap;
  private retryHandler: RetryHandler;
  private createTracker: RunTrackerFactory;
  private platformKey: (providerName: string) => string;

  constructor(deps: RouterDeps = {}) {
    this.providers = deps.providers ?? defaultProviders();
    this.models = deps.models ?? modelProvider;
    this.retryHandler = new RetryHandler(deps.retryPolicy ?? DEFAULT_RETRY_POLICY);
    this.createTracker = deps.createTracker ?? ((input, owner) => new TelemetryCollector(input, owner));
    this.platformKey = deps.getApiKey ?? envApiKey;
  }

  private returnUserError(error: any) {
    throw error;
  }

  private crashAndFixDev(error: any) {
    throw error;
  }

  private maxAttemptsFor(normalized: NormalizedChatRequest): number {
    if (normalized.retry === undefined) return this.retryHandler.maxAttempts;
    const retries = Math.min(Math.max(Math.floor(normalized.retry), 0), MAX_USER_RETRIES);
    return retries + 1;
  }

  // BYOK requests use only the user's keys: never a platform key (that would
  // be unbilled usage) and never another provider's key (that would leak it).
  // Otherwise a saved user key for this provider wins over the platform key.
  private getApiKey(providerName: string, normalized: NormalizedChatRequest): { apiKey: string; userKey: boolean } {
    if (normalized.byok) return { apiKey: normalized.byok[providerName]!, userKey: true };
    const saved = normalized.user_keys?.[providerName];
    if (saved) return { apiKey: saved, userKey: true };
    return { apiKey: this.platformKey(providerName), userKey: false };
  }

  private async executeWithRetry(
    providerInstance: AIProvider,
    modelName: string,
    normalized: NormalizedChatRequest,
    collector: RunTracker,
    route: ProviderConfig,
    callOptions: CallOptions,
  ): Promise<ProviderResponse> {
    let lastError: any;
    const providerName = route.provider;
    // the provider's own id for this model, e.g. groq's "llama-3.3-70b-versatile"
    const providerModel = route.provider_model;
    const maxAttempts = this.maxAttemptsFor(normalized);
    const { onDelta, signal } = callOptions;
    const providerOptions = {
      temperature: normalized.temperature,
      maxTokens: normalized.max_tokens,
      signal,
      registrySlug: route.registry_slug,
    };

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const stepIndex = collector.startStep(modelName, providerName, {
        model: modelName,
        messages: normalized.messages,
        temperature: normalized.temperature,
        provider_strategy: normalized.provider,
      });

      let emitted = false;

      try {
        const { apiKey, userKey } = this.getApiKey(providerName, normalized);
        if (userKey) {
          console.log(`[BYOK] Using the user's own ${providerName} key for ${modelName}`);
        }

        const result = onDelta
          ? await providerInstance.streamChat(
              providerModel,
              normalized.messages,
              providerOptions,
              apiKey,
              (text) => {
                emitted = true;
                onDelta(text);
              },
            )
          : await providerInstance.generateChat(
              providerModel,
              normalized.messages,
              providerOptions,
              apiKey,
            );

        collector.completeStep(stepIndex, {
          content: result.content,
          provider: providerName,
          actualModel: result.modelVersion,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          totalTokens: result.totalTokens,
          thoughtsTokens: result.thoughtsTokens,
          cacheReadTokens: result.cacheReadTokens,
          costMicros: Number(result.costMicros),
          finishReason: result.finishReason,
        });

        return { ...result, userKey };
      } catch (error) {
        lastError = error;
        collector.failStep(stepIndex, (error as Error).message || String(error));

        // tokens already sent, or the client left: no retry, no fallback
        if (emitted || signal?.aborted) {
          throw new StreamInterruptedError(error);
        }

        const action = decide(error, attempt, maxAttempts);

        if (action === RouterAction.FAIL_USER) {
          this.returnUserError(error);
        }

        if (action === RouterAction.FAIL_DEV) {
          this.crashAndFixDev(error);
        }

        if (action === RouterAction.FALLBACK_PROVIDER) {
          throw error;
        }

        const delay = this.retryHandler.computeDelay(attempt);
        console.log(`[Retry] ${modelName} attempt ${attempt + 1} → ${delay}ms`);
        await this.retryHandler.sleep(delay);
      }
    }

    throw lastError;
  }

  async callLlm(
    normalized: NormalizedChatRequest,
    owner: RunOwner = {},
    callOptions: CallOptions = {},
  ): Promise<ProviderResponse> {
    const collector = this.createTracker(
      {
        model: normalized.model_slug.join(", "),
        messages: normalized.messages,
        temperature: normalized.temperature,
        provider_strategy: normalized.provider,
      },
      owner,
    );

    console.log(`\n[Stage 1: Routing Start] Models: ${normalized.model_slug.join(", ")}`);

    try {
      let missingModels = 0;
      let attempted = 0;

      for (const model of normalized.model_slug) {
        const modelName = model.split("/")[1];
        console.log(`\n[Stage 2: Model Selection] Attempting model: ${modelName}`);

        const modelConfig = modelName && this.models[modelName];

        if (!modelConfig) {
          console.log(`[Model Fail] ${modelName} is completely missing from config`);
          missingModels++;
          continue;
        }

        const providerList = getProviderStrategy(modelConfig, normalized.provider);
        console.log(
          `[Stage 3: Provider Strategy] '${normalized.provider}'. Providers: ${providerList.map((p) => p.provider).join(", ")}`,
        );

        for (const providerMeta of providerList) {
          const providerInstance = this.providers.get(providerMeta.provider);
          if (!providerInstance) continue;
          if (normalized.byok && !normalized.byok[providerMeta.provider]) {
            console.log(`[BYOK] No user key for ${providerMeta.provider}, skipping`);
            continue;
          }
          attempted++;

          try {
            let messages = normalized.messages;
            if (normalized.message_transform) {
              messages = messageTransformer.transform(messages, modelConfig.max_tokens);
            }

            console.log(`[Stage 5: Execution] Calling ${providerMeta.provider} -> ${modelName}`);
            const response = await this.executeWithRetry(
              providerInstance,
              modelName,
              { ...normalized, messages },
              collector,
              providerMeta,
              callOptions,
            );

            console.log(`[Stage 6: Success] Response received from ${providerMeta.provider}`);

            collector.completeRun({
              content: response.content,
              provider: providerMeta.provider,
              actualModel: response.modelVersion,
              promptTokens: response.promptTokens,
              completionTokens: response.completionTokens,
              totalTokens: response.totalTokens,
              thoughtsTokens: response.thoughtsTokens,
              cacheReadTokens: response.cacheReadTokens,
              costMicros: Number(response.costMicros),
              finishReason: response.finishReason,
            });

            return response;
          } catch (error) {
            if (error instanceof StreamInterruptedError) throw error;

            // retries are already exhausted inside executeWithRetry, so
            // classify this as the final attempt (retryable → fallback)
            const action = decide(error, Infinity, 1);

            console.log(
              `[Provider Fail] ${providerMeta.provider} → ${modelName} → ${action} | Error: ${(error as any).message || error}`,
            );

            if (action === RouterAction.FAIL_USER) {
              this.returnUserError(error);
            }

            if (action === RouterAction.FAIL_DEV) {
              this.crashAndFixDev(error);
            }

            continue;
          }
        }

        console.log(`[Model Fail] ${modelName} exhausted`);
      }

      if (missingModels === normalized.model_slug.length) {
        const err = new Error("model is not registered");
        err.name = "ModelNotRegisteredError";
        throw err;
      }

      if (normalized.byok && attempted === 0) {
        const err = new Error(
          `BYOK keys were given for [${Object.keys(normalized.byok).join(", ")}], ` +
            `but none of the requested models route to those providers.`,
        );
        err.name = "ValidationError";
        throw err;
      }

      throw new Error("All models and providers failed.");
    } catch (error) {
      collector.failRun((error as Error).message || String(error));
      throw error;
    }
  }
}

export const llmRouter = new LLMRouter();
