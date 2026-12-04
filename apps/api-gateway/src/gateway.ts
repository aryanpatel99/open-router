import crypto from "crypto";
import express, {
  type Express,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import type { Server } from "http";
import { llmRouter, type LLMRouter } from "./router/llm-router.ts";
import type { ProviderResponse } from "./providers/gemini-provider.ts";
import { apiKeyGate } from "./middleware/apiKeyGate.ts";
import { keyRateLimit } from "./middleware/keyRateLimit.ts";
import { chargeUsage } from "./billing/charge.ts";
import type { NormalizedChatRequest } from "@repo/types";
import { classifyErrorUniversal, DecisionBucket } from "./errors/index.ts";
import { parseByok } from "./router/byok.ts";

// Defaults are the real implementations; tests inject fakes so the
// HTTP layer runs without a database or a real provider.
export interface GatewayDeps {
  router?: Pick<LLMRouter, "callLlm">;
  // auth + rate limit middleware; must set req.user / req.apiKey
  auth?: RequestHandler[];
  charge?: (userId: number, apiKeyId: number, costMicros: bigint) => Promise<void>;
}

// OpenAI clients send max_tokens (legacy) or max_completion_tokens
function parseMaxTokens(data: any): number | undefined {
  const raw = data?.max_completion_tokens ?? data?.max_tokens;
  if (raw === undefined || raw === null) return undefined;
  if (!Number.isInteger(raw) || raw < 1) {
    const err = new Error("max_tokens must be a positive integer");
    err.name = "ValidationError";
    throw err;
  }
  return raw;
}

export class ApiGateway {
  readonly app: Express;
  private port: number;
  private router: Pick<LLMRouter, "callLlm">;
  private auth: RequestHandler[];
  private charge: NonNullable<GatewayDeps["charge"]>;

  constructor(deps: GatewayDeps = {}) {
    this.app = express();
    this.port = Number(process.env.PORT) || 3001;
    this.router = deps.router ?? llmRouter;
    this.auth = deps.auth ?? [apiKeyGate, keyRateLimit];
    this.charge = deps.charge ?? chargeUsage;

    this.middleware();
    this.routes();
  }

  private middleware(): void {
    this.app.use(express.json());
  }

  private routes(): void {
    // Health check for browsers
    this.app.get("/", (_req: Request, res: Response) => {
      res.json({
        status: "online",
        service: "api-gateway",
        message: "Send POST requests to /chat/completions"
      });
    });

    // OpenAI SDK standard path with API key verification
    this.app.post("/v1/chat/completions", ...this.auth, this.handleChatCompletions);

    this.app.post("/chat/completions", ...this.auth, this.handleChatCompletions);
  }

  private normalizeRequest(data: any): NormalizedChatRequest {
    const mainModel = data.model;
    const fallbackModels = data.extra?.fallback_models || [];
    const model_slugs = [mainModel, ...fallbackModels].filter(Boolean);

    return {
      model_slug: model_slugs,
      messages: data.messages || [],
      temperature: data.temperature ?? 0.7,
      max_tokens: parseMaxTokens(data),
      retry: typeof data.extra?.retry === "number" ? data.extra.retry : undefined,
      provider: data.extra?.provider ?? "cheap",
      streaming: data.stream ?? false,
      preset: data.extra?.preset ?? false,
      message_transform: data.extra?.message_transform ?? false,
      byok: parseByok(data.extra?.byok),
    };
  }

  private usageOf(response: ProviderResponse) {
    return {
      prompt_tokens: response.promptTokens,
      completion_tokens: response.completionTokens,
      total_tokens: response.totalTokens,
      thoughts_tokens: response.thoughtsTokens || undefined,
      cache_read_tokens: response.cacheReadTokens || undefined,
    };
  }

  // BYOK calls are billed by the provider directly
  private async bill(req: Request, normalized: NormalizedChatRequest, response: ProviderResponse) {
    if (normalized.byok || !req.user || !req.apiKey) return;
    try {
      await this.charge(req.user.id, req.apiKey.id, response.costMicros);
    } catch (billingError) {
      // the user already got a response — log and don't fail the request
      console.error("[Billing Error]", billingError);
    }
  }

  private sendError(res: Response, error: any): void {
    if (error?.name === "ModelNotRegisteredError") {
      res.status(404).json({
        error: {
          message: "model is not registered",
          type: "invalid_request_error",
          param: "model",
          code: "model_not_found",
        },
      });
      return;
    }

    // the request itself was bad (e.g. invalid BYOK key, malformed input):
    // tell the caller instead of hiding it behind a 500
    if (classifyErrorUniversal(error).bucket === DecisionBucket.FIX_USER) {
      res.status(400).json({
        error: {
          message: error?.message || "Invalid request",
          type: "invalid_request_error",
          code: "invalid_request",
        },
      });
      return;
    }

    res.status(500).json({ error: "Failed to process request" });
  }

  private handleChatCompletions = async (
    req: Request,
    res: Response,
  ): Promise<any> => {
    let normalized: NormalizedChatRequest;
    try {
      normalized = this.normalizeRequest(req.body);
    } catch (error) {
      return this.sendError(res, error);
    }

    console.log("[Chat Completions]", {
      apiKeyId: req.apiKey?.id,
      userId: req.user?.id,
      model: req.body?.model,
      stream: normalized.streaming,
    });

    if (normalized.streaming) {
      return this.handleStream(req, res, normalized);
    }

    try {
      const response = await this.router.callLlm(normalized, {
        userId: req.user?.id,
        apiKeyId: req.apiKey?.id,
      });

      await this.bill(req, normalized, response);

      res.json({
        id: `chatcmpl-${crypto.randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: normalized.model_slug[0],
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: response.content,
            },
            finish_reason: response.finishReason || "stop",
          },
        ],
        usage: this.usageOf(response),
        // cost in micros (1 USD = 1,000,000 micros)
        cost_micros: Number(response.costMicros),
      });
    } catch (error: any) {
      console.error("[Chat Completions Error]", error);
      this.sendError(res, error);
    }
  };

  // ─── Streaming (SSE, OpenAI chat.completion.chunk format) ─────
  // Headers are sent lazily on the first token, so failures before any
  // output still get a normal HTTP error status and full retry/fallback.
  private handleStream = async (
    req: Request,
    res: Response,
    normalized: NormalizedChatRequest,
  ): Promise<void> => {
    const id = `chatcmpl-${crypto.randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const model = normalized.model_slug[0];

    const chunk = (delta: object, finishReason: string | null = null, extra: object = {}) => ({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    });
    const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    let started = false;
    const startStream = () => {
      if (started) return;
      started = true;
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no"); // disable proxy buffering
      res.flushHeaders();
      send(chunk({ role: "assistant", content: "" }));
    };

    // stop generating (and paying for) tokens if the client goes away
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });

    try {
      const response = await this.router.callLlm(
        normalized,
        { userId: req.user?.id, apiKeyId: req.apiKey?.id },
        {
          signal: abort.signal,
          onDelta: (text) => {
            startStream();
            send(chunk({ content: text }));
          },
        },
      );

      await this.bill(req, normalized, response);
      if (abort.signal.aborted) return;

      startStream(); // model returned no text at all
      send(
        chunk({}, response.finishReason || "stop", {
          usage: this.usageOf(response),
          cost_micros: Number(response.costMicros),
        }),
      );
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (error: any) {
      if (abort.signal.aborted) {
        console.log("[Stream] client disconnected", { id });
        return;
      }

      console.error("[Chat Completions Stream Error]", error);

      if (!started) {
        this.sendError(res, error);
        return;
      }

      // mid-stream failure: headers are gone, report in-band like OpenAI
      send({
        error: {
          message: "Stream interrupted: upstream provider failed mid-response",
          type: "server_error",
          code: "stream_interrupted",
        },
      });
      res.write("data: [DONE]\n\n");
      res.end();
    }
  };

  start(port: number = this.port): Server {
    return this.app.listen(port, () => {
      console.log(`API Gateway running at http://localhost:${port}`);
      console.log(`POST http://localhost:${port}/chat/completions`);
    });
  }
}
