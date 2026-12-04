import type { Request, RequestHandler } from "express";
import { prisma } from "@repo/db";
import { clerkMiddleware, getAuth } from "@clerk/express";
import { parseEncryptionKey } from "@repo/utils";

// Everything the routes talk to. Defaults are the real implementations;
// tests pass an in-memory db and a fake auth so no Clerk or database is needed.
export interface BackendDeps {
  db: typeof prisma;
  // middleware run before every route (Clerk in production)
  middleware: RequestHandler[];
  // signed-in Clerk user id, or null
  getClerkUserId: (req: Request) => string | null | undefined;
  // shared secret for admin-only routes; unset → admin routes are disabled
  adminSecret?: string;
  // AES-256-GCM key for stored BYOK keys; throws when not configured
  encryptionKey: () => Buffer;
}

export function defaultDeps(): BackendDeps {
  return {
    db: prisma,
    middleware: [
      clerkMiddleware({
        publishableKey: process.env.CLERK_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
        secretKey: process.env.CLERK_SECRET_KEY,
      }),
    ],
    getClerkUserId: (req) => getAuth(req).userId,
    adminSecret: process.env.ADMIN_SECRET || undefined,
    encryptionKey: () => parseEncryptionKey(process.env.BYOK_ENCRYPTION_KEY),
  };
}
