import { Router } from "express";
import {
  createUserController,
  apiKeyController,
  createByoKeyController,
  webhookController,
  createUsageController,
} from "../controllers/index.ts";
import { requireAdmin, requireAuth } from "../middleware/require-auth.ts";
import { defaultDeps, type BackendDeps } from "../deps.ts";

export function createRouter(deps: BackendDeps = defaultDeps()) {
  const router = Router();
  for (const middleware of deps.middleware) router.use(middleware);

  const auth = requireAuth(deps.getClerkUserId);
  const admin = requireAdmin(deps.adminSecret);
  const users = createUserController(deps);
  const byoKeys = createByoKeyController(deps);
  const usage = createUsageController(deps);

  // Signed-in user
  router.get("/me", auth, users.me);
  router.get("/usage", auth, usage.get);

  // Admin only (Authorization: Bearer <ADMIN_SECRET>)
  router.put("/admin/users/:clerkUserId/credits", admin, users.setCredits);

  // API keys (each handler checks the Clerk session and ownership)
  router.get("/apikeys", apiKeyController.getAll);
  router.post("/apikeys", apiKeyController.create);
  router.put("/apikeys/:id", apiKeyController.update);
  router.patch("/apikeys/:id/toggle", apiKeyController.toggle);
  router.delete("/apikeys/:id", apiKeyController.delete);

  // Bring-your-own provider keys, encrypted at rest
  router.get("/byokeys", auth, byoKeys.list);
  router.post("/byokeys", auth, byoKeys.create);
  router.delete("/byokeys/:id", auth, byoKeys.delete);

  // Clerk webhook (verified by svix signature, not by session)
  router.post("/webhooks/clerk", webhookController.handleClerkWebhook);

  return router;
}
