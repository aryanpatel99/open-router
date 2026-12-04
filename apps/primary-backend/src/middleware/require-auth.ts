import type { Request, RequestHandler } from "express";
import crypto from "crypto";

// Rejects requests without a signed-in Clerk user; stores the id in
// res.locals.clerkUserId for the handler.
export function requireAuth(getClerkUserId: (req: Request) => string | null | undefined): RequestHandler {
  return (req, res, next) => {
    const clerkUserId = getClerkUserId(req);
    if (!clerkUserId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    res.locals.clerkUserId = clerkUserId;
    next();
  };
}

// Admin-only routes: `Authorization: Bearer <ADMIN_SECRET>`.
// With no secret configured, admin routes are switched off entirely.
export function requireAdmin(adminSecret: string | undefined): RequestHandler {
  const expected = adminSecret ? crypto.createHash("sha256").update(adminSecret).digest() : undefined;

  return (req, res, next) => {
    if (!expected) {
      res.status(403).json({ error: "Admin API is disabled (ADMIN_SECRET not set)" });
      return;
    }
    const header = req.headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    // hash both sides so the comparison is constant-time and length-independent
    const givenHash = crypto.createHash("sha256").update(given).digest();
    if (!given || !crypto.timingSafeEqual(givenHash, expected)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}
