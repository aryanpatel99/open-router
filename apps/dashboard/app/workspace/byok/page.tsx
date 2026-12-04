"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApi, type ByoKey } from "@/lib/api";

// must match BYOK_PROVIDERS in apps/primary-backend
const PROVIDERS = [
  { id: "google", name: "Google (Gemini)" },
  { id: "openai", name: "OpenAI" },
  { id: "groq", name: "Groq" },
  { id: "mistral", name: "Mistral" },
  { id: "xai", name: "xAI" },
  { id: "together", name: "Together" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "openrouter", name: "OpenRouter" },
];

export default function ByokPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState(PROVIDERS[0]!.id);
  const [key, setKey] = useState("");

  const keys = useQuery({ queryKey: ["byokeys"], queryFn: () => api<ByoKey[]>("/byokeys") });

  const save = useMutation({
    mutationFn: () => api<ByoKey>("/byokeys", { method: "POST", body: JSON.stringify({ provider, key }) }),
    onSuccess: () => {
      setKey("");
      queryClient.invalidateQueries({ queryKey: ["byokeys"] });
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/byokeys/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["byokeys"] }),
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6 animate-in fade-in duration-500">
      <div className="pb-4 border-b border-border">
        <h1 className="text-xl font-medium tracking-tight">Bring your own key</h1>
        <p className="text-muted-foreground mt-1 text-[13px]">
          Requests to a provider you have a key for use your key and are not charged credits. Keys are encrypted at
          rest and never shown again.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Add a key</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="byok-provider">Provider</Label>
              <select
                id="byok-provider"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                {PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="byok-key">API key</Label>
              <Input
                id="byok-key"
                type="password"
                autoComplete="off"
                placeholder="Paste the provider's API key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={key.trim().length < 8 || save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </form>
          {save.isError && <p className="mt-2 text-sm text-destructive">{(save.error as Error).message}</p>}
          <p className="mt-2 text-xs text-muted-foreground">Saving a key for a provider replaces the previous one.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Your keys</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {keys.isError ? (
            <p className="p-4 text-sm text-destructive">{(keys.error as Error).message}</p>
          ) : keys.data && keys.data.length > 0 ? (
            <ul>
              {keys.data.map((k) => (
                <li key={k.id} className="flex items-center justify-between border-b px-4 py-3 last:border-0">
                  <div>
                    <p className="text-sm font-medium">{PROVIDERS.find((p) => p.id === k.provider)?.name ?? k.provider}</p>
                    <p className="font-mono text-xs text-muted-foreground">{k.hint}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(k.id)}
                    aria-label={`Delete ${k.provider} key`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">{keys.isLoading ? "Loading…" : "No keys yet"}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
