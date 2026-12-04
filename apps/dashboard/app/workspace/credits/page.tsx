"use client";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useUser } from "@clerk/nextjs";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useApi, formatUsd, formatNumber, type UsageResponse } from "@/lib/api";

export default function CreditsPage() {
  const api = useApi();
  const { user } = useUser();
  const usage = useQuery({
    queryKey: ["usage", 30],
    queryFn: () => api<UsageResponse>("/usage?days=30"),
  });

  const email = user?.primaryEmailAddress?.emailAddress;

  return (
    <div className="mx-auto max-w-5xl space-y-6 animate-in fade-in duration-500">
      <div className="flex items-start justify-between pb-4 border-b border-border mb-6">
        <div>
          <h1 className="text-xl font-medium tracking-tight text-foreground">Credits</h1>
          {email && <p className="text-muted-foreground mt-1 text-[13px]">Personal Account: {email}</p>}
        </div>
        <Button
          variant="outline"
          size="icon"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => usage.refetch()}
          disabled={usage.isFetching}
        >
          <RefreshCw className={`h-4 w-4 ${usage.isFetching ? "animate-spin" : ""}`} />
          <span className="sr-only">Refresh</span>
        </Button>
      </div>

      <Card className="bg-card">
        <CardContent className="p-6 flex items-center justify-between gap-4">
          {usage.isLoading ? (
            <Skeleton className="h-10 w-40" />
          ) : usage.isError ? (
            <p className="text-sm text-destructive">Couldn&apos;t load your balance: {(usage.error as Error).message}</p>
          ) : (
            <div className="text-4xl font-semibold tracking-tight">{formatUsd(usage.data!.credits, 2)}</div>
          )}
          <p className="text-sm text-muted-foreground">
            Spent in the last 30 days: {usage.data ? formatUsd(usage.data.totals.costMicros) : "—"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-lg">Buy Credits</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button className="w-full h-10" disabled>
            Add Credits (coming soon)
          </Button>
          <p className="text-sm text-muted-foreground">
            Payments aren&apos;t available yet. New accounts start with $5.00 of credits.
          </p>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold">Recent usage</h3>
          <Link href="/workspace/activity" className="text-sm text-primary/80 hover:text-primary hover:underline">
            View all activity
          </Link>
        </div>

        <Card className="bg-card">
          <CardContent className="p-0">
            {usage.data && usage.data.recent.length > 0 ? (
              <table className="w-full text-sm">
                <thead className="text-muted-foreground text-left">
                  <tr className="border-b">
                    <th className="px-4 py-2 font-medium">Time</th>
                    <th className="px-4 py-2 font-medium">Model</th>
                    <th className="px-4 py-2 font-medium text-right">Tokens</th>
                    <th className="px-4 py-2 font-medium text-right">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.data.recent.slice(0, 10).map((r) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="px-4 py-2 text-muted-foreground">{new Date(r.startedAt).toLocaleString()}</td>
                      <td className="px-4 py-2 font-mono text-xs">{r.model}</td>
                      <td className="px-4 py-2 text-right">{formatNumber(r.totalTokens)}</td>
                      <td className="px-4 py-2 text-right">{formatUsd(r.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
                {usage.isLoading ? "Loading…" : "No requests yet"}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
