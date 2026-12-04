import { GoogleGenAI, type GenerateContentResponse } from "@google/genai";
import { costCalculation, pricedSlug } from "@repo/utils";
import type { ChatMessage } from "@repo/types";

// ─── Structured response all providers must return ────────────
export interface ProviderResponse {
  content: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  thoughtsTokens: number;
  cacheReadTokens: number;
  costMicros: bigint;
  finishReason: string;
  modelVersion: string;
  // set by the router: the call ran on the user's own provider key
  userKey?: boolean;
}

export interface ProviderOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  // pricing registry slug for this route, e.g. "meta-llama/llama-3.3-70b-instruct"
  registrySlug?: string;
}

// called with each text delta while a response streams
export type DeltaHandler = (text: string) => void;

// ─── Provider contract ────────────────────────────────────────
export interface AIProvider {
  providerName: string;
  generateChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
  ): Promise<ProviderResponse>;
  // emits deltas as they arrive, resolves with the full response + usage
  streamChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
    onDelta: DeltaHandler,
  ): Promise<ProviderResponse>;
}

// Gemini finish reasons → OpenAI finish_reason values
export function toOpenAIFinishReason(reason?: string): string {
  switch (reason) {
    case undefined:
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "content_filter";
    default:
      return reason.toLowerCase();
  }
}

// ─── Gemini implementation ────────────────────────────────────
export class GeminiProvider implements AIProvider {
  providerName = "gemini";

  private buildRequest(modelSlug: string, messages: ChatMessage[], options: ProviderOptions) {
    const system =
      messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n") || "You are a helpful assistant.";

    // Gemini uses "model" for assistant turns; keep full history in order
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    return {
      model: modelSlug,
      contents,
      config: {
        systemInstruction: system,
        temperature: options?.temperature,
        maxOutputTokens: options?.maxTokens,
        abortSignal: options?.signal,
      },
    };
  }

  private buildResponse(
    modelSlug: string,
    options: ProviderOptions,
    content: string,
    last: GenerateContentResponse | undefined,
    usageMetadata: GenerateContentResponse["usageMetadata"],
    finishReason: string | undefined,
  ): ProviderResponse {
    const usage = (usageMetadata ?? {}) as {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
      thoughtsTokenCount?: number;
      cachedContentTokenCount?: number;
    };

    const promptTokens = usage.promptTokenCount ?? 0;
    const completionTokens = usage.candidatesTokenCount ?? 0;
    const totalTokens = usage.totalTokenCount ?? 0;
    const thoughtsTokens = usage.thoughtsTokenCount ?? 0;
    const cacheReadTokens = usage.cachedContentTokenCount ?? 0;

    // Google sometimes serves a newer model than asked for (3.5-flash →
    // 3.6-flash); bill what was actually served when it is priced
    const served = last?.modelVersion;
    const requestedSlug = options.registrySlug ?? `google/${modelSlug}`;
    const billedSlug = pricedSlug([served && served !== modelSlug ? `google/${served}` : undefined, requestedSlug]);
    const costMicros = costCalculation(
      billedSlug ?? requestedSlug,
      {
        promptTokenCount: promptTokens,
        candidatesTokenCount: completionTokens,
        thoughtsTokenCount: thoughtsTokens,
        cacheReadTokenCount: cacheReadTokens,
      },
    );

    return {
      content,
      promptTokens,
      completionTokens,
      totalTokens,
      thoughtsTokens,
      cacheReadTokens,
      costMicros,
      finishReason: toOpenAIFinishReason(finishReason),
      modelVersion: last?.modelVersion ?? modelSlug,
    };
  }

  async generateChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
  ): Promise<ProviderResponse> {
    const client = new GoogleGenAI({ apiKey });
    const response = await client.models.generateContent(
      this.buildRequest(modelSlug, messages, options),
    );

    return this.buildResponse(
      modelSlug,
      options,
      response.text ?? "",
      response,
      response.usageMetadata,
      response.candidates?.[0]?.finishReason?.toString(),
    );
  }

  async streamChat(
    modelSlug: string,
    messages: ChatMessage[],
    options: ProviderOptions,
    apiKey: string,
    onDelta: DeltaHandler,
  ): Promise<ProviderResponse> {
    const client = new GoogleGenAI({ apiKey });
    const stream = await client.models.generateContentStream(
      this.buildRequest(modelSlug, messages, options),
    );

    let content = "";
    let last: GenerateContentResponse | undefined;
    let usageMetadata: GenerateContentResponse["usageMetadata"];
    let finishReason: string | undefined;

    for await (const chunk of stream) {
      last = chunk;
      // usage arrives on the final chunk(s); keep the latest
      if (chunk.usageMetadata) usageMetadata = chunk.usageMetadata;
      const reason = chunk.candidates?.[0]?.finishReason;
      if (reason) finishReason = reason.toString();

      const text = chunk.text;
      if (text) {
        content += text;
        onDelta(text);
      }
    }

    return this.buildResponse(modelSlug, options, content, last, usageMetadata, finishReason);
  }
}
