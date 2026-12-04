import { prisma } from "@repo/db";

// ─── Usage billing: reserve → settle ─────────────────────────
// A request first reserves its worst-case cost, atomically and only if the
// user's credits and the key's budget can cover it. When the call ends the
// hold is settled to the real cost (or released). Parallel requests can no
// longer all pass a "credits > 0" check and then overspend together.

export type ReserveResult = "ok" | "insufficient_credits" | "budget_limit_exceeded";

export interface Billing {
  reserve(userId: number, apiKeyId: number, holdMicros: bigint): Promise<ReserveResult>;
  // swap a hold for the real cost; actual = 0n releases it
  settle(userId: number, apiKeyId: number, holdMicros: bigint, actualMicros: bigint): Promise<void>;
}

class Rejected extends Error {
  constructor(readonly reason: ReserveResult) {
    super(reason);
  }
}

export const prismaBilling: Billing = {
  async reserve(userId, apiKeyId, hold) {
    if (hold <= 0n) return "ok";
    try {
      await prisma.$transaction(async (tx) => {
        const key = await tx.$executeRaw`
          UPDATE "PlatformUserApiKey"
          SET "creditsUsed" = "creditsUsed" + ${hold}
          WHERE id = ${apiKeyId}
            AND ("budgetLimit" IS NULL OR "creditsUsed" + ${hold} <= "budgetLimit")`;
        if (key !== 1) throw new Rejected("budget_limit_exceeded");

        const user = await tx.$executeRaw`
          UPDATE "User"
          SET credits = credits - ${hold}
          WHERE id = ${userId} AND credits >= ${hold}`;
        if (user !== 1) throw new Rejected("insufficient_credits");
      });
      return "ok";
    } catch (error) {
      if (error instanceof Rejected) return error.reason;
      throw error;
    }
  },

  async settle(userId, apiKeyId, hold, actual) {
    const diff = actual - hold; // > 0 only if the estimate was too low
    if (diff === 0n) return;
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { credits: { decrement: diff } } }),
      prisma.platformUserApiKey.update({ where: { id: apiKeyId }, data: { creditsUsed: { increment: diff } } }),
    ]);
  },
};
