// ─── Provider Strategy ───────────────────────────────────────
export type ProviderStrategy = "cheap" | "fast" | "latency" | "throughput" | "reliable" | "auto";

// ─── Chat Message ────────────────────────────────────────────
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

// ─── Normalized Chat Request ─────────────────────────────────
export interface NormalizedChatRequest {
  model_slug: string[];
  messages: ChatMessage[];

  temperature: number;
  // cap on generated tokens; undefined → provider default
  max_tokens?: number;
  // number of retries per provider; undefined → gateway default
  retry?: number;

  provider: ProviderStrategy;
  streaming: boolean;

  preset: boolean;
  message_transform: boolean;

  // provider name → user's own key for that provider
  byok?: Record<string, string>;
  // the user's saved provider keys (decrypted); used where present, platform
  // keys elsewhere. Unlike `byok`, this never blocks other providers.
  user_keys?: Record<string, string>;
}
