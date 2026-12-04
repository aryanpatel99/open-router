import crypto from "crypto";

// ─── Secret encryption (AES-256-GCM) ─────────────────────────
// Used for user-supplied provider keys (BYOK). Format:
//   v1.<iv base64url>.<auth tag base64url>.<ciphertext base64url>
// The key is 32 bytes, given as 64 hex chars or base64 (e.g. from
// `openssl rand -hex 32`).

const VERSION = "v1";

export function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw) throw new Error("BYOK_ENCRYPTION_KEY is not set");
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("BYOK_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)");
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, ciphertext].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function decryptSecret(sealed: string, key: Buffer): string {
  const [version, iv, tag, ciphertext] = sealed.split(".");
  if (version !== VERSION || !iv || !tag || !ciphertext) throw new Error("Unrecognised encrypted secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

// "sk-abc…wxyz" style hint for showing a stored key without revealing it
export function maskSecret(secret: string): string {
  if (secret.length <= 8) return "…" + secret.slice(-2);
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}
