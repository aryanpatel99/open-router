import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { encryptSecret } from "@repo/utils";
import { loadSavedUserKeys } from "../src/router/user-keys.ts";

const HEX = crypto.randomBytes(32).toString("hex");
const KEY = Buffer.from(HEX, "hex");

function db(rows: any[]) {
  return {
    userProviderKey: {
      findMany: async ({ where }: any) => rows.filter((r) => r.userId === where.userId && r.isActive === where.isActive),
    },
  } as any;
}

describe("saved user keys", () => {
  test("decrypts the user's active keys by provider name", async () => {
    const rows = [
      { id: 1, userId: 7, isActive: true, encryptedKey: encryptSecret("gsk_mine", KEY), provider: { name: "groq" } },
      { id: 2, userId: 7, isActive: false, encryptedKey: encryptSecret("old", KEY), provider: { name: "openai" } },
      { id: 3, userId: 8, isActive: true, encryptedKey: encryptSecret("theirs", KEY), provider: { name: "google" } },
    ];
    assert.deepEqual(await loadSavedUserKeys(7, db(rows), HEX), { groq: "gsk_mine" });
  });

  test("a key that can't be decrypted is skipped", async () => {
    const other = crypto.randomBytes(32);
    const rows = [
      { id: 1, userId: 7, isActive: true, encryptedKey: encryptSecret("bad", other), provider: { name: "groq" } },
      { id: 2, userId: 7, isActive: true, encryptedKey: "plaintext-legacy", provider: { name: "xai" } },
      { id: 3, userId: 7, isActive: true, encryptedKey: encryptSecret("good", KEY), provider: { name: "openai" } },
    ];
    assert.deepEqual(await loadSavedUserKeys(7, db(rows), HEX), { openai: "good" });
  });

  test("without BYOK_ENCRYPTION_KEY, saved keys are ignored (no db call)", async () => {
    const noDb = { userProviderKey: { findMany: async () => assert.fail("should not query") } } as any;
    assert.deepEqual(await loadSavedUserKeys(7, noDb, undefined), {});
  });
});
