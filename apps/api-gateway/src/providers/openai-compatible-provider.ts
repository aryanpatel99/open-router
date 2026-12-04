import OpenAI from "openai";
import type { ChatMessage } from "@repo/types";
import { costCalculation, pricedSlug } from "@repo/utils";
import type {
  AIProvider,
  DeltaHandler,
  ProviderOptions,
  ProviderResponse,
} from "./gemini-provider.ts";

// One adapter for every provider that speaks the OpenAI Chat Completions API.
export interface OpenAICompatibleConfig {
  name: string; // key used in model-provider.ts, e.g. "groq"
  baseURL: string;
  // prefix for the pricing registry when a route has no registry_slug
  registryPrefix: string;
  // OpenAI and Groq replaced max_tokens with max_completion_tokens
  maxTokensParam?: "max_tokens" | "max_completion_tokens";
  // tests inject a fake fetch; production uses the global one
  fetch?: typeof fetch;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

export class OpenAICompatibleProvider implements AIProvider {
  readonly providerName: string;

  constructor(private readonly config: OpenAICompatibleConfig) {
    this.providerName = config.name;
  }

  private client(apiKey: string) {
    return new OpenAI({
      apiKey,
      baseURL: this.config.baseURL,
      // the router owns retries; SDK retries would multiply them
      maxRetries: 0,
      fetch: this.config.fetch,
    });
  }

  private limits(options: ProviderOptions) {
    if (options.maxTokens === undefined) return {};
    return { [this.config.maxTokensParam ?? "max_tokens"]: options.maxTokens };
  }

  private buildResponse(
    modelSlug: string,
    options: ProviderOptions,
    content: string,
    usage: Usage | undefined | null,
    finishReason: string | null | undefined,
    modelVersion: string | undefined,
  ): ProviderResponse {
    const promptTokens = usage?.prompt_tokens ?? 0;
    const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    // OpenAI counts reasoning inside completion_tokens; split it out so it
    // is billed once, at the reasoning rate
    const completionTokens = Math.max((usage?.completion_tokens ?? 0) - reasoningTokens, 0);
    const cacheReadTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;

    // bill the model that was actually served when it differs and is priced
    // (dated ids like "gpt-4o-mini-2024-07-18" aren't, so they keep the requested price)
    const requestedSlug = options.registrySlug ?? `${this.config.registryPrefix}${modelSlug}`;
    const servedSlug =
      modelVersion && modelVersion !== modelSlug ? `${this.config.registryPrefix}${modelVersion}` : undefined;
    const costMicros = costCalculation(pricedSlug([servedSlug, requestedSlug]) ?? requestedSlug, {
      promptTokenCount: promptTokens,
      candidatesTokenCount: completionTokens,
      thoughtsTokenCount: reasoningTokens,
      cacheReadTokenCount: cacheReadTokens,
    });

    return {
      content,
      promptTokens,
      completionTokens,
      totalTokens: usage?.total_tokens ?? promptTokens + completionTokens + reasoningTokens,
      thoughtsTokens: reasoningTokens,
      cacheReadTokens,
      costMicros,
      // already an OpenAI value
      finishReason: finishReason ?? "stop",
      modelVersion: modelVersion ?? modelSlug,
    };
  }

  async generateChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
  ): Promise<ProviderResponse> {
    const response = await this.client(apiKey).chat.completions.create(
      { model: modelSlug, messages, temperature: options.temperature, ...this.limits(options) },
      { signal: options.signal },
    );

    const choice = response.choices[0];
    return this.buildResponse(
      modelSlug,
      options,
      choice?.message?.content ?? "",
      response.usage,
      choice?.finish_reason,
      response.model,
    );
  }

  async streamChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
    onDelta: DeltaHandler,
  ): Promise<ProviderResponse> {
    const stream = await this.client(apiKey).chat.completions.create(
      {
        model: modelSlug,
        messages,
        temperature: options.temperature,
        ...this.limits(options),
        stream: true,
        // usage arrives in a final chunk with no choices
        stream_options: { include_usage: true },
      },
      { signal: options.signal },
    );

    let content = "";
    let usage: Usage | undefined | null;
    let finishReason: string | null | undefined;
    let modelVersion: string | undefined;

    for await (const chunk of stream) {
      modelVersion = chunk.model || modelVersion;
      if (chunk.usage) usage = chunk.usage;

      const choice = chunk.choices[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;

      const text = choice?.delta?.content;
      if (text) {
        content += text;
        onDelta(text);
      }
    }

    return this.buildResponse(modelSlug, options, content, usage, finishReason, modelVersion);
  }
}

// Providers with an OpenAI-compatible endpoint. Keys come from <ENV_KEY>.
export const OPENAI_COMPATIBLE_PROVIDERS: (OpenAICompatibleConfig & { envKey: string })[] = [
  { name: "openai", baseURL: "https://api.openai.com/v1", registryPrefix: "openai/", envKey: "OPENAI_API_KEY", maxTokensParam: "max_completion_tokens" },
  { name: "groq", baseURL: "https://api.groq.com/openai/v1", registryPrefix: "", envKey: "GROQ_API_KEY", maxTokensParam: "max_completion_tokens" },
  { name: "mistral", baseURL: "https://api.mistral.ai/v1", registryPrefix: "mistralai/", envKey: "MISTRAL_API_KEY" },
  { name: "xai", baseURL: "https://api.x.ai/v1", registryPrefix: "x-ai/", envKey: "XAI_API_KEY" },
  { name: "together", baseURL: "https://api.together.xyz/v1", registryPrefix: "", envKey: "TOGETHER_API_KEY" },
  { name: "deepseek", baseURL: "https://api.deepseek.com/v1", registryPrefix: "deepseek/", envKey: "DEEPSEEK_API_KEY" },
  // model ids are already registry slugs, e.g. "openai/gpt-5-mini"
  { name: "openrouter", baseURL: "https://openrouter.ai/api/v1", registryPrefix: "", envKey: "OPENROUTER_API_KEY" },
];
