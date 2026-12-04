// Live check: calls every route of every model in model-provider.ts with the
// platform keys from .env, and prints one row per route.
//
//   npm run smoke                 # all models, non-streamed
//   npm run smoke -- --stream     # streamed
//   npm run smoke -- gpt-oss      # only models whose name contains "gpt-oss"
//
// Costs real money on paid providers (a few tokens per call, capped by max_tokens).
import "dotenv/config";

const { modelProvider } = await import("@repo/config");
const { defaultProviders, PROVIDER_ENV_KEYS } = await import("../src/router/llm-router.ts");

const args = process.argv.slice(2);
const stream = args.includes("--stream");
const filter = args.find((a) => !a.startsWith("--"));
const providers = defaultProviders();
const messages = [{ role: "user" as const, content: "Reply with exactly one word: pong" }];

const rows: string[][] = [];
let ok = 0;
let failed = 0;
let skipped = 0;

for (const [name, model] of Object.entries(modelProvider)) {
  if (filter && !name.includes(filter)) continue;

  for (const route of model.providers) {
    const key = process.env[PROVIDER_ENV_KEYS[route.provider] ?? ""];
    const row = [name, route.provider, route.provider_model];
    if (!key) {
      rows.push([...row, "SKIP", `no ${PROVIDER_ENV_KEYS[route.provider]}`]);
      skipped++;
      continue;
    }

    const options = { maxTokens: 300, registrySlug: route.registry_slug };
    const started = Date.now();
    try {
      const provider = providers.get(route.provider)!;
      let deltas = 0;
      const r = stream
        ? await provider.streamChat(route.provider_model, messages, options, key, () => deltas++)
        : await provider.generateChat(route.provider_model, messages, options, key);
      const ms = Date.now() - started;
      const served = r.modelVersion !== route.provider_model ? ` served=${r.modelVersion}` : "";
      rows.push([
        ...row,
        "OK",
        `"${r.content.trim().slice(0, 12)}" ${ms}ms in=${r.promptTokens} out=${r.completionTokens} ` +
          `reason=${r.thoughtsTokens} cost=${r.costMicros}µ finish=${r.finishReason}` +
          (stream ? ` deltas=${deltas}` : "") +
          served,
      ]);
      ok++;
    } catch (e: any) {
      rows.push([...row, "FAIL", `${e?.status ?? ""} ${String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 90)}`]);
      failed++;
    }
  }
}

const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
for (const r of rows) {
  console.log(r.map((c, i) => (i < 4 ? c.padEnd(widths[i]!) : c)).join("  "));
}
console.log(`\n${ok} ok, ${failed} failed, ${skipped} skipped (no key)`);
process.exit(failed ? 1 : 0);
