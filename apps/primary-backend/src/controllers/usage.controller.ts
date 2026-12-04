import type { Request, Response } from "express";
import type { BackendDeps } from "../deps.ts";

const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;
const RECENT = 20;
const DEFAULT_CREDITS = 5_000_000n;

interface Row {
  id: string;
  status: string;
  model: string;
  provider: string | null;
  startedAt: Date;
  duration: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  thoughtsTokens: number | null;
  cacheReadTokens: number | null;
  costMicros: bigint | null;
  error: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

// Usage for the signed-in user, built from their TelemetryRun rows.
// Costs are list price from the pricing registry; BYOK calls appear here
// but are not charged.
export function summarizeUsage(rows: Row[], days: number, now = new Date()) {
  const totals = {
    requests: 0,
    succeeded: 0,
    failed: 0,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costMicros: 0n,
  };

  // one entry per day, oldest first, including days with no requests
  const daily = new Map<string, { date: string; requests: number; totalTokens: number; costMicros: bigint }>();
  for (let i = days - 1; i >= 0; i--) {
    const date = day(new Date(now.getTime() - i * 86_400_000));
    daily.set(date, { date, requests: 0, totalTokens: 0, costMicros: 0n });
  }
  const byModel = new Map<string, { model: string; requests: number; totalTokens: number; costMicros: bigint }>();

  for (const r of rows) {
    const cost = r.costMicros ?? 0n;
    const tokens = r.totalTokens ?? 0;
    totals.requests++;
    if (r.status === "success") totals.succeeded++;
    else if (r.status === "error") totals.failed++;
    totals.promptTokens += r.promptTokens ?? 0;
    totals.completionTokens += r.completionTokens ?? 0;
    totals.reasoningTokens += r.thoughtsTokens ?? 0;
    totals.cachedTokens += r.cacheReadTokens ?? 0;
    totals.totalTokens += tokens;
    totals.costMicros += cost;

    const d = daily.get(day(r.startedAt));
    if (d) {
      d.requests++;
      d.totalTokens += tokens;
      d.costMicros += cost;
    }

    const m = byModel.get(r.model) ?? { model: r.model, requests: 0, totalTokens: 0, costMicros: 0n };
    m.requests++;
    m.totalTokens += tokens;
    m.costMicros += cost;
    byModel.set(r.model, m);
  }

  const recent = [...rows]
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    .slice(0, RECENT)
    .map((r) => ({
      id: r.id,
      startedAt: r.startedAt,
      model: r.model,
      provider: r.provider,
      status: r.status,
      durationMs: r.duration,
      totalTokens: r.totalTokens ?? 0,
      costMicros: r.costMicros ?? 0n,
      error: r.error,
    }));

  return {
    days,
    totals,
    daily: [...daily.values()],
    byModel: [...byModel.values()].sort((a, b) => (b.costMicros > a.costMicros ? 1 : b.costMicros < a.costMicros ? -1 : 0)),
    recent,
  };
}

export function createUsageController({ db }: Pick<BackendDeps, "db">) {
  return {
    // GET /usage?days=30
    get: async (req: Request, res: Response): Promise<void> => {
      try {
        const raw = req.query.days === undefined ? DEFAULT_DAYS : Number(req.query.days);
        if (!Number.isInteger(raw) || raw < 1 || raw > MAX_DAYS) {
          res.status(400).json({ error: `days must be an integer from 1 to ${MAX_DAYS}` });
          return;
        }

        const clerkUserId = res.locals.clerkUserId as string;
        const user = await db.user.upsert({
          where: { clerkUserId },
          update: {},
          create: { clerkUserId, credits: DEFAULT_CREDITS },
        });

        const now = new Date();
        // start of the oldest day in the window (UTC)
        const since = new Date(`${day(new Date(now.getTime() - (raw - 1) * 86_400_000))}T00:00:00.000Z`);
        const rows = await db.telemetryRun.findMany({
          where: { userId: user.id, startedAt: { gte: since } },
          select: {
            id: true,
            status: true,
            model: true,
            provider: true,
            startedAt: true,
            duration: true,
            promptTokens: true,
            completionTokens: true,
            totalTokens: true,
            thoughtsTokens: true,
            cacheReadTokens: true,
            costMicros: true,
            error: true,
          },
        });

        res.json({ credits: user.credits, ...summarizeUsage(rows as Row[], raw, now) });
      } catch (error) {
        console.error("[usage Error]", error);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  };
}
