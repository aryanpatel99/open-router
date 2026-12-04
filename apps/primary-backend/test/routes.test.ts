// Route tests with an in-memory db and fake auth: no Clerk, no database.
import { describe, test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import crypto from "crypto";
import { decryptSecret } from "@repo/utils";
import { createRouter } from "../src/routes/index.ts";

(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

// ─── In-memory db (only the calls the routes make) ───────────
function fakeDb() {
  const users: any[] = [];
  const providers: any[] = [];
  const keys: any[] = [];
  const runs: any[] = [];
  let seq = 1;
  const match = (row: any, where: any = {}) => Object.entries(where).every(([k, v]) => row[k] === v);

  return {
    users,
    keys,
    runs,
    telemetryRun: {
      findMany: async ({ where }: any) =>
        runs.filter((r) => r.userId === where.userId && r.startedAt >= where.startedAt.gte),
    },
    user: {
      upsert: async ({ where, create }: any) => {
        let u = users.find((x) => x.clerkUserId === where.clerkUserId);
        if (!u) users.push((u = { id: seq++, username: null, ...create }));
        return u;
      },
      update: async ({ where, data }: any) => {
        const u = users.find((x) => match(x, where));
        if (!u) throw Object.assign(new Error("not found"), { code: "P2025" });
        return Object.assign(u, data);
      },
    },
    provider: {
      findFirst: async ({ where }: any) => providers.find((p) => match(p, where)) ?? null,
      create: async ({ data }: any) => {
        const p = { id: seq++, ...data };
        providers.push(p);
        return p;
      },
    },
    userProviderKey: {
      findFirst: async ({ where }: any) => keys.find((k) => match(k, where)) ?? null,
      findMany: async ({ where }: any) =>
        keys
          .filter((k) => match(k, where))
          .map((k) => ({ ...k, provider: providers.find((p) => p.id === k.providerId) })),
      create: async ({ data }: any) => {
        const k = { id: seq++, isActive: true, ...data };
        keys.push(k);
        return k;
      },
      update: async ({ where, data }: any) => Object.assign(keys.find((k) => k.id === where.id), data),
      delete: async ({ where }: any) => keys.splice(keys.findIndex((k) => k.id === where.id), 1)[0],
    },
  };
}

// ─── Harness ─────────────────────────────────────────────────
const ADMIN_SECRET = "test-admin-secret";
const ENCRYPTION_KEY = crypto.randomBytes(32);

let server: Server;
let base: string;
let db: ReturnType<typeof fakeDb>;
let encryptionConfigured = true;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    createRouter({
      db: new Proxy({}, { get: (_t, prop) => (db as any)[prop] }) as any,
      middleware: [],
      // the test "signs in" with an x-test-user header
      getClerkUserId: (req) => (req.headers["x-test-user"] as string) || null,
      adminSecret: ADMIN_SECRET,
      encryptionKey: () => {
        if (!encryptionConfigured) throw new Error("BYOK_ENCRYPTION_KEY is not set");
        return ENCRYPTION_KEY;
      },
    }),
  );
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  db = fakeDb();
  encryptionConfigured = true;
});

async function call(method: string, path: string, opts: { user?: string; body?: unknown; auth?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.user) headers["x-test-user"] = opts.user;
  if (opts.auth) headers.authorization = opts.auth;
  const res = await fetch(base + path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const isJson = res.headers.get("content-type")?.includes("json");
  return { status: res.status, body: isJson && text ? JSON.parse(text) : undefined, text };
}

// ─── Users ───────────────────────────────────────────────────
// regression: GET /users listed every user and PUT /users/:id let anyone set
// anyone's credits, with no auth at all
describe("users", () => {
  test("the old open routes are gone", async () => {
    await call("GET", "/me", { user: "user_a" });
    assert.equal((await call("GET", "/users")).status, 404);
    assert.equal((await call("PUT", "/users/user_a", { body: { credits: 1_000_000 } })).status, 404);
    assert.equal((await call("POST", "/users", { body: { clerkUserId: "x" } })).status, 404);
    assert.equal(db.users[0].credits, 5_000_000n);
  });

  test("GET /me needs a session and returns only the caller", async () => {
    assert.equal((await call("GET", "/me")).status, 401);
    await call("GET", "/me", { user: "user_b" });
    const me = await call("GET", "/me", { user: "user_a" });
    assert.equal(me.status, 200);
    assert.equal(me.body.clerkUserId, "user_a");
    assert.equal(me.body.credits, "5000000");
  });

  test("setting credits needs the admin secret", async () => {
    await call("GET", "/me", { user: "user_a" });
    const path = "/admin/users/user_a/credits";

    assert.equal((await call("PUT", path, { body: { credits: 999 } })).status, 403);
    assert.equal((await call("PUT", path, { body: { credits: 999 }, user: "user_a" })).status, 403);
    assert.equal((await call("PUT", path, { body: { credits: 999 }, auth: "Bearer wrong" })).status, 403);
    assert.equal(db.users[0].credits, 5_000_000n);

    const ok = await call("PUT", path, { body: { credits: 12.5 }, auth: `Bearer ${ADMIN_SECRET}` });
    assert.equal(ok.status, 200);
    assert.equal(db.users[0].credits, 12_500_000n);
  });

  test("admin credits: validation and unknown user", async () => {
    const auth = `Bearer ${ADMIN_SECRET}`;
    assert.equal((await call("PUT", "/admin/users/x/credits", { body: { credits: -1 }, auth })).status, 400);
    assert.equal((await call("PUT", "/admin/users/x/credits", { body: { credits: "5" }, auth })).status, 400);
    assert.equal((await call("PUT", "/admin/users/nobody/credits", { body: { credits: 1 }, auth })).status, 404);
  });
});

// ─── BYOK keys ───────────────────────────────────────────────
// regression: POST /byokeys trusted userId from the body and stored the key
// as sent, so anyone could attach keys to any user, in plaintext
describe("byokeys", () => {
  test("needs a session", async () => {
    assert.equal((await call("POST", "/byokeys", { body: { provider: "groq", key: "gsk_12345678" } })).status, 401);
    assert.equal((await call("GET", "/byokeys")).status, 401);
    assert.equal(db.keys.length, 0);
  });

  test("key is stored encrypted, for the caller, and never echoed", async () => {
    const res = await call("POST", "/byokeys", {
      user: "user_a",
      // a userId in the body must be ignored
      body: { provider: "groq", key: "gsk_secretvalue1234", userId: 999 },
    });
    assert.equal(res.status, 201);
    assert.doesNotMatch(res.text, /secretvalue/);
    assert.equal(res.body.hint, "gsk_…1234");

    const row = db.keys[0];
    assert.equal(row.userId, db.users[0].id);
    assert.notEqual(row.userId, 999);
    assert.doesNotMatch(row.encryptedKey, /secretvalue/);
    assert.equal(decryptSecret(row.encryptedKey, ENCRYPTION_KEY), "gsk_secretvalue1234");
  });

  test("saving again replaces the key for that provider", async () => {
    await call("POST", "/byokeys", { user: "user_a", body: { provider: "groq", key: "gsk_first_key_1" } });
    const again = await call("POST", "/byokeys", { user: "user_a", body: { provider: "groq", key: "gsk_second_key2" } });
    assert.equal(again.status, 200);
    assert.equal(db.keys.length, 1);
    assert.equal(decryptSecret(db.keys[0].encryptedKey, ENCRYPTION_KEY), "gsk_second_key2");
  });

  test("validates provider and key", async () => {
    const bad = [
      { provider: "nope", key: "12345678" },
      { provider: "groq", key: "short" },
      { provider: "groq", key: 12345678 },
    ];
    for (const body of bad) {
      assert.equal((await call("POST", "/byokeys", { user: "user_a", body })).status, 400, JSON.stringify(body));
    }
  });

  test("list shows only the caller's keys, masked", async () => {
    await call("POST", "/byokeys", { user: "user_a", body: { provider: "groq", key: "gsk_aaaaaaaa1111" } });
    await call("POST", "/byokeys", { user: "user_b", body: { provider: "openai", key: "sk-bbbbbbbb2222" } });

    const list = await call("GET", "/byokeys", { user: "user_a" });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((k: any) => [k.provider, k.hint]),
      [["groq", "gsk_…1111"]],
    );
    assert.doesNotMatch(list.text, /aaaaaaaa|encryptedKey/);
  });

  test("delete only works on your own key", async () => {
    const mine = await call("POST", "/byokeys", { user: "user_a", body: { provider: "groq", key: "gsk_aaaaaaaa1111" } });
    assert.equal((await call("DELETE", `/byokeys/${mine.body.id}`, { user: "user_b" })).status, 404);
    assert.equal(db.keys.length, 1);
    assert.equal((await call("DELETE", `/byokeys/${mine.body.id}`, { user: "user_a" })).status, 204);
    assert.equal(db.keys.length, 0);
  });

  test("without an encryption key, nothing is stored", async () => {
    encryptionConfigured = false;
    const res = await call("POST", "/byokeys", { user: "user_a", body: { provider: "groq", key: "gsk_12345678" } });
    assert.equal(res.status, 503);
    assert.equal(db.keys.length, 0);
  });
});

// ─── Usage ───────────────────────────────────────────────────
describe("usage", () => {
  const run = (userId: number, o: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    status: "success",
    model: "google/gemini-3.5-flash",
    provider: "google",
    startedAt: new Date(),
    duration: 900,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 20,
    thoughtsTokens: 5,
    cacheReadTokens: 0,
    costMicros: 100n,
    error: null,
    userId,
    ...o,
  });

  test("needs a session", async () => {
    assert.equal((await call("GET", "/usage")).status, 401);
  });

  test("summarises only the caller's runs in the window", async () => {
    await call("GET", "/me", { user: "user_a" });
    await call("GET", "/me", { user: "user_b" });
    const [a, b] = db.users;
    db.runs.push(
      run(a.id),
      run(a.id, { model: "groq/gpt-oss-120b", provider: "groq", costMicros: 7n, totalTokens: 3 }),
      run(a.id, { status: "error", costMicros: null, totalTokens: null, error: "boom" }),
      run(a.id, { startedAt: new Date(Date.now() - 40 * 86_400_000) }), // outside 30 days
      run(b.id, { costMicros: 999_999n }), // someone else
    );

    const res = await call("GET", "/usage", { user: "user_a" });
    assert.equal(res.status, 200);
    const u = res.body;
    assert.equal(u.days, 30);
    assert.equal(u.credits, "5000000");
    assert.equal(u.totals.requests, 3);
    assert.equal(u.totals.succeeded, 2);
    assert.equal(u.totals.failed, 1);
    assert.equal(u.totals.totalTokens, 23);
    assert.equal(u.totals.reasoningTokens, 15);
    assert.equal(u.totals.costMicros, "107");
    assert.equal(u.daily.length, 30);
    assert.equal(u.daily.at(-1).requests, 3);
    assert.deepEqual(
      u.byModel.map((m: any) => [m.model, m.requests, m.costMicros]),
      [
        ["google/gemini-3.5-flash", 2, "100"],
        ["groq/gpt-oss-120b", 1, "7"],
      ],
    );
    assert.equal(u.recent.length, 3);
    assert.doesNotMatch(res.text, /999999/);
  });

  test("validates days", async () => {
    for (const days of ["0", "91", "abc", "1.5"]) {
      assert.equal((await call("GET", `/usage?days=${days}`, { user: "user_a" })).status, 400, days);
    }
    const week = await call("GET", "/usage?days=7", { user: "user_a" });
    assert.equal(week.body.daily.length, 7);
  });
});
