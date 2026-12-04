"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { useApi, formatUsd, formatNumber, type UsageResponse } from "@/lib/api";

const RANGES = [7, 30, 90] as const;

const chartConfig = {
  requests: { label: "Requests", color: "var(--primary)" },
} satisfies ChartConfig;

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-5">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
        {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export default function ActivityPage() {
  const api = useApi();
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const usage = useQuery({
    queryKey: ["usage", days],
    queryFn: () => api<UsageResponse>(`/usage?days=${days}`),
  });
  const u = usage.data;

  return (
    <div className="mx-auto max-w-5xl space-y-6 animate-in fade-in duration-500">
      <div className="flex items-start justify-between pb-4 border-b border-border">
        <div>
          <h1 className="text-xl font-medium tracking-tight">Activity</h1>
          <p className="text-muted-foreground mt-1 text-[13px]">
            Requests made with your API keys. Costs are list prices; BYOK requests are not charged.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {RANGES.map((r) => (
            <Button key={r} size="sm" variant={r === days ? "default" : "outline"} onClick={() => setDays(r)}>
              {r}d
            </Button>
          ))}
          <Button variant="outline" size="icon" onClick={() => usage.refetch()} disabled={usage.isFetching}>
            <RefreshCw className={`h-4 w-4 ${usage.isFetching ? "animate-spin" : ""}`} />
            <span className="sr-only">Refresh</span>
          </Button>
        </div>
      </div>

      {usage.isError && (
        <p className="text-sm text-destructive">Couldn&apos;t load activity: {(usage.error as Error).message}</p>
      )}

      <div className="grid gap-4 md:grid-cols-4">
        {u ? (
          <>
            <Stat label="Spend" value={formatUsd(u.totals.costMicros)} hint={`Balance ${formatUsd(u.credits, 2)}`} />
            <Stat
              label="Requests"
              value={formatNumber(u.totals.requests)}
              hint={`${formatNumber(u.totals.failed)} failed`}
            />
            <Stat
              label="Tokens"
              value={formatNumber(u.totals.totalTokens)}
              hint={`${formatNumber(u.totals.promptTokens)} in · ${formatNumber(u.totals.completionTokens)} out`}
            />
            <Stat
              label="Reasoning · cached"
              value={`${formatNumber(u.totals.reasoningTokens)} · ${formatNumber(u.totals.cachedTokens)}`}
            />
          </>
        ) : (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)
        )}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Requests per day</CardTitle>
        </CardHeader>
        <CardContent>
          {u ? (
            <ChartContainer config={chartConfig} className="h-56 w-full">
              <BarChart data={u.daily} margin={{ left: 0, right: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="date" tickLine={false} axisLine={false} tickFormatter={(d: string) => d.slice(5)} minTickGap={24} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="requests" fill="var(--color-requests)" radius={3} />
              </BarChart>
            </ChartContainer>
          ) : (
            <Skeleton className="h-56" />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">By model</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {u && u.byModel.length > 0 ? (
              <table className="w-full text-sm">
                <thead className="text-muted-foreground text-left">
                  <tr className="border-b">
                    <th className="px-4 py-2 font-medium">Model</th>
                    <th className="px-4 py-2 font-medium text-right">Requests</th>
                    <th className="px-4 py-2 font-medium text-right">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {u.byModel.map((m) => (
                    <tr key={m.model} className="border-b last:border-0">
                      <td className="px-4 py-2 font-mono text-xs">{m.model}</td>
                      <td className="px-4 py-2 text-right">{formatNumber(m.requests)}</td>
                      <td className="px-4 py-2 text-right">{formatUsd(m.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{u ? "No requests in this period" : "Loading…"}</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Recent requests</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {u && u.recent.length > 0 ? (
              <table className="w-full text-sm">
                <thead className="text-muted-foreground text-left">
                  <tr className="border-b">
                    <th className="px-4 py-2 font-medium">Model</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium text-right">Latency</th>
                    <th className="px-4 py-2 font-medium text-right">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {u.recent.map((r) => (
                    <tr key={r.id} className="border-b last:border-0" title={r.error ?? new Date(r.startedAt).toLocaleString()}>
                      <td className="px-4 py-2 font-mono text-xs">
                        {r.model}
                        {r.provider && <span className="text-muted-foreground"> · {r.provider}</span>}
                      </td>
                      <td className={`px-4 py-2 ${r.status === "error" ? "text-destructive" : ""}`}>{r.status}</td>
                      <td className="px-4 py-2 text-right">{r.durationMs != null ? `${formatNumber(r.durationMs)} ms` : "—"}</td>
                      <td className="px-4 py-2 text-right">{formatUsd(r.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{u ? "No requests in this period" : "Loading…"}</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
