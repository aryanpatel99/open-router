// BYOK keys are scoped to a provider so a user's key is only ever sent to
// the provider that issued it.
//
//   extra.byok: { "groq": "gsk_...", "openai": "sk-..." }
//   extra.byok: "AIza..."   // legacy form: a Google (Gemini) key
export type ByokKeys = Record<string, string>;

export const LEGACY_BYOK_PROVIDER = "google";

export function parseByok(raw: unknown): ByokKeys | undefined {
  if (typeof raw === "string") {
    const key = raw.trim();
    return key ? { [LEGACY_BYOK_PROVIDER]: key } : undefined;
  }

  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const keys: ByokKeys = {};
    for (const [provider, value] of Object.entries(raw)) {
      if (typeof value === "string" && value.trim()) keys[provider] = value.trim();
    }
    return Object.keys(keys).length ? keys : undefined;
  }

  return undefined;
}
