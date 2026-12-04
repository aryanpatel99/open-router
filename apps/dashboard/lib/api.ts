"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback } from "react";

// Calls the primary backend with the signed-in user's Clerk session token.
export function useApi() {
  const { getToken } = useAuth();

  return useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const token = await getToken();
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_BASE_URL}/api${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...init.headers,
        },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? body?.error ?? `Request failed (${res.status})`);
      }
      return (res.status === 204 ? undefined : await res.json()) as T;
    },
    [getToken],
  );
}

// ─── Response shapes (BigInts arrive as strings) ─────────────
export interface UsageResponse {
  credits: string;
  days: number;
  totals: {
    requests: number;
    succeeded: number;
    failed: number;
    promptTokens: number;
    completionTokens: number;
    reasoningTokens: number;
    cachedTokens: number;
    totalTokens: number;
    costMicros: string;
  };
  daily: { date: string; requests: number; totalTokens: number; costMicros: string }[];
  byModel: { model: string; requests: number; totalTokens: number; costMicros: string }[];
  recent: {
    id: string;
    startedAt: string;
    model: string;
    provider: string | null;
    status: string;
    durationMs: number | null;
    totalTokens: number;
    costMicros: string;
    error: string | null;
  }[];
}

export interface ByoKey {
  id: number;
  provider: string;
  hint: string;
  isActive: boolean;
}

// micros (1 USD = 1,000,000) → "$1.23"; small amounts keep more digits
export function formatUsd(micros: string | number | bigint, digits?: number): string {
  const usd = Number(micros) / 1_000_000;
  const d = digits ?? (usd !== 0 && Math.abs(usd) < 0.01 ? 6 : 2);
  return `${usd < 0 ? "-" : ""}$${Math.abs(usd).toFixed(d)}`;
}

export const formatNumber = (n: number) => n.toLocaleString("en-US");
