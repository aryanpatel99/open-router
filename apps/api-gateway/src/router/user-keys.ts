import { prisma } from "@repo/db";
import { decryptSecret, parseEncryptionKey } from "@repo/utils";

let warned = false;

// The user's saved provider keys (stored encrypted by primary-backend),
// decrypted and keyed by provider name.
export async function loadSavedUserKeys(
  userId: number,
  db: Pick<typeof prisma, "userProviderKey"> = prisma,
  rawKey: string | undefined = process.env.BYOK_ENCRYPTION_KEY,
): Promise<Record<string, string>> {
  if (!rawKey) {
    if (!warned) console.warn("[BYOK] BYOK_ENCRYPTION_KEY not set: saved user keys are ignored");
    warned = true;
    return {};
  }
  const secret = parseEncryptionKey(rawKey);

  const rows = await db.userProviderKey.findMany({
    where: { userId, isActive: true },
    include: { provider: true },
  });

  const keys: Record<string, string> = {};
  for (const row of rows) {
    try {
      keys[row.provider.name] = decryptSecret(row.encryptedKey, secret);
    } catch {
      console.error(`[BYOK] saved ${row.provider.name} key ${row.id} could not be decrypted; skipped`);
    }
  }
  return keys;
}
