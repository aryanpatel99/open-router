import type { Request, Response } from "express";
import { toMicros } from "@repo/utils";
import type { BackendDeps } from "../deps.ts";

const DEFAULT_CREDITS = 5_000_000n; // $5 in micros, same as the Clerk webhook

export function createUserController({ db }: Pick<BackendDeps, "db">) {
  return {
    // GET /me — the signed-in user only (created on first call)
    me: async (_req: Request, res: Response): Promise<void> => {
      try {
        const clerkUserId = res.locals.clerkUserId as string;
        const user = await db.user.upsert({
          where: { clerkUserId },
          update: {},
          create: { clerkUserId, credits: DEFAULT_CREDITS },
        });
        res.json({ id: user.id, clerkUserId: user.clerkUserId, username: user.username, credits: user.credits });
      } catch (error) {
        console.error("[me Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },

    // PUT /admin/users/:clerkUserId/credits — admin only; sets credits in USD
    setCredits: async (req: Request, res: Response): Promise<void> => {
      try {
        const clerkUserId = String(req.params.clerkUserId);
        const { credits } = req.body ?? {};

        if (typeof credits !== "number" || !Number.isFinite(credits) || credits < 0) {
          res.status(400).json({ error: "credits must be a non-negative number of USD" });
          return;
        }

        const user = await db.user.update({
          where: { clerkUserId },
          data: { credits: toMicros(credits) },
        });
        res.json({ id: user.id, clerkUserId: user.clerkUserId, credits: user.credits });
      } catch (error: any) {
        if (error?.code === "P2025") {
          res.status(404).json({ error: "User not found" });
          return;
        }
        console.error("[setCredits Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  };
}
