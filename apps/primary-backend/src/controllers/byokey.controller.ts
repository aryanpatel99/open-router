import type { Request, Response } from "express";
import { decryptSecret, encryptSecret, maskSecret } from "@repo/utils";
import type { BackendDeps } from "../deps.ts";

// Providers a user may store a key for (names match the gateway's providers)
export const BYOK_PROVIDERS: Record<string, string> = {
  google: "https://generativelanguage.googleapis.com",
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  xai: "https://api.x.ai/v1",
  together: "https://api.together.xyz/v1",
  deepseek: "https://api.deepseek.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

const DEFAULT_CREDITS = 5_000_000n;

export function createByoKeyController({ db, encryptionKey }: Pick<BackendDeps, "db" | "encryptionKey">) {
  const currentUser = (res: Response) => {
    const clerkUserId = res.locals.clerkUserId as string;
    return db.user.upsert({
      where: { clerkUserId },
      update: {},
      create: { clerkUserId, credits: DEFAULT_CREDITS },
    });
  };

  const keyOrFail = (res: Response): Buffer | undefined => {
    try {
      return encryptionKey();
    } catch (error) {
      console.error("[BYOK] encryption key unavailable:", (error as Error).message);
      res.status(503).json({ error: "BYOK key storage is not configured" });
      return undefined;
    }
  };

  return {
    // POST /byokeys { provider, key } — store (or replace) the caller's key
    create: async (req: Request, res: Response): Promise<void> => {
      try {
        const { provider, key } = req.body ?? {};

        if (typeof provider !== "string" || !(provider in BYOK_PROVIDERS)) {
          res.status(400).json({ error: `provider must be one of: ${Object.keys(BYOK_PROVIDERS).join(", ")}` });
          return;
        }
        if (typeof key !== "string" || key.trim().length < 8 || key.length > 512) {
          res.status(400).json({ error: "key must be a string of 8–512 characters" });
          return;
        }

        const secret = keyOrFail(res);
        if (!secret) return;

        const user = await currentUser(res);
        const providerRow =
          (await db.provider.findFirst({ where: { name: provider } })) ??
          (await db.provider.create({ data: { name: provider, baseUrl: BYOK_PROVIDERS[provider]! } }));

        const encryptedKey = encryptSecret(key.trim(), secret);
        const existing = await db.userProviderKey.findFirst({
          where: { userId: user.id, providerId: providerRow.id },
        });
        const saved = existing
          ? await db.userProviderKey.update({ where: { id: existing.id }, data: { encryptedKey, isActive: true } })
          : await db.userProviderKey.create({ data: { userId: user.id, providerId: providerRow.id, encryptedKey } });

        // never echo the key or its ciphertext
        res.status(existing ? 200 : 201).json({
          id: saved.id,
          provider,
          hint: maskSecret(key.trim()),
          isActive: saved.isActive,
        });
      } catch (error) {
        console.error("[create ByoKey Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },

    // GET /byokeys — the caller's keys, masked
    list: async (_req: Request, res: Response): Promise<void> => {
      try {
        const secret = keyOrFail(res);
        if (!secret) return;
        const user = await currentUser(res);
        const keys = await db.userProviderKey.findMany({
          where: { userId: user.id },
          include: { provider: true },
          orderBy: { id: "desc" },
        });
        res.json(
          keys.map((k: any) => {
            let hint = "unreadable";
            try {
              hint = maskSecret(decryptSecret(k.encryptedKey, secret));
            } catch {}
            return { id: k.id, provider: k.provider.name, hint, isActive: k.isActive };
          }),
        );
      } catch (error) {
        console.error("[list ByoKeys Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },

    // DELETE /byokeys/:id — only the owner can delete
    delete: async (req: Request, res: Response): Promise<void> => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) {
          res.status(400).json({ error: "Invalid id" });
          return;
        }
        const user = await currentUser(res);
        const key = await db.userProviderKey.findFirst({ where: { id, userId: user.id } });
        if (!key) {
          res.status(404).json({ error: "Key not found" });
          return;
        }
        await db.userProviderKey.delete({ where: { id } });
        res.status(204).end();
      } catch (error) {
        console.error("[delete ByoKey Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  };
}
