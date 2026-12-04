import type { Request, Response, NextFunction } from "express";

/**
 * Per-API-key limits, fixed one-minute windows, in memory.
 * - RPM: requests per minute, checked before the call.
 * - TPM: tokens per minute. Token counts are only known after a call, so
 *   each call's tokens are added to the window and requests are refused
 *   once the window has reached the limit (one request may overshoot it).
 * A limit of 0 or less means unlimited. Must run after `apiKeyGate`.
 * In-memory state is per process — move to Redis when scaling out.
 */
const WINDOW_MS = 60 * 1000;

interface Window {
  requests: number;
  tokens: number;
  resetTime: number;
}

export class KeyRateLimiter {
  private windows = new Map<number, Window>();

  constructor(private now: () => number = Date.now) {}

  private window(keyId: number): Window {
    const now = this.now();
    let w = this.windows.get(keyId);
    if (!w || now > w.resetTime) {
      w = { requests: 0, tokens: 0, resetTime: now + WINDOW_MS };
      this.windows.set(keyId, w);
    }
    return w;
  }

  middleware = (req: Request, res: Response, next: NextFunction): void => {
    const key = req.apiKey;
    if (!key) {
      next();
      return;
    }

    const w = this.window(key.id);
    const refuse = (message: string) => {
      res.setHeader("Retry-After", Math.max(1, Math.ceil((w.resetTime - this.now()) / 1000)));
      res.status(429).json({ error: { message, type: "rate_limit_error", code: "rate_limit_exceeded" } });
    };

    if (key.rateLimitRPM > 0 && w.requests >= key.rateLimitRPM) {
      refuse(`Rate limit exceeded: ${key.rateLimitRPM} requests per minute`);
      return;
    }
    if (key.rateLimitTPM > 0 && w.tokens >= key.rateLimitTPM) {
      refuse(`Rate limit exceeded: ${key.rateLimitTPM} tokens per minute`);
      return;
    }

    w.requests++;
    next();
  };

  // called after a call finishes, with the tokens it used
  recordTokens(keyId: number, tokens: number): void {
    if (tokens > 0) this.window(keyId).tokens += tokens;
  }
}

export const keyRateLimiter = new KeyRateLimiter();

// kept for existing imports
export const keyRateLimit = keyRateLimiter.middleware;
