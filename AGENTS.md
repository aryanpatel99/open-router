# Engineering rules

Rules for anyone changing this repo, human or AI agent. When a review catches a
mistake that could happen again, add a rule here, then a test or check that
enforces it.

## API gateway (`apps/api-gateway`)

### Compatibility
- The official `openai` SDK is the reference client. Any change to request or
  response handling must keep `test/gateway-stream.test.ts` passing, and the
  SDK must still parse both streamed and non-streamed responses.
- `finish_reason` must be an OpenAI value (`stop`, `length`, `content_filter`,
  ...), never a provider's raw value like Gemini's `STOP`.
- The SSE golden test checks exact bytes. If you change the wire format on
  purpose, update the golden string in the same commit and explain why.

### Routing and streaming
- Once any token has reached the client, never retry or fall back. Throw
  `StreamInterruptedError` instead; a second attempt would splice two answers.
- Errors before the first token must keep normal HTTP status codes and full
  retry/fallback. That is why SSE headers are sent lazily.
- New providers implement `AIProvider` (`generateChat` and `streamChat`) and
  must honour `options.signal` so a client disconnect stops generation.
- A provider with an OpenAI-compatible API is a row in
  `OPENAI_COMPATIBLE_PROVIDERS`, not a new class. Its SDK must not retry on
  its own (`maxRetries: 0`); the router owns retries.
- Call providers with the route's `provider_model`, never the config key.
  Every route must be implemented and priced: the "model config" test checks it.
- A BYOK key goes only to the provider it is scoped to (`extra.byok` is
  `{ provider: key }`). A BYOK request never uses a platform key.

### Errors
- Classify by the most specific signal: HTTP status, then network failure,
  then a specific error name/code, then the message. A plain `Error` name
  carries no information.
- A network failure (`TypeError: fetch failed`, `ECONNRESET`, `ETIMEDOUT`, ...)
  is transient: retry it. It is never a `FIX_DEV` bug.
- Errors caused by the request (bucket `FIX_USER`) return 400, not 500.

### Billing
- Charge only after a call fully succeeds, using the provider's reported usage.
- BYOK calls are never charged.

### Startup
- `import "dotenv/config"` must be the first import of the entry point:
  `@repo/db` reads `DATABASE_URL` when it is imported.

## Primary backend (`apps/primary-backend`)
- Every route that reads or changes a user's data takes the user from the
  Clerk session (`requireAuth`), never from the request body or URL.
- Changing credits is admin-only (`requireAdmin`, `ADMIN_SECRET`).
- Provider keys are stored encrypted (`encryptSecret`, AES-256-GCM with
  `BYOK_ENCRYPTION_KEY`) and are never returned; responses show a masked hint.
- Tests use the in-memory db and fake auth in `test/routes.test.ts`.

## Tests
- Tests use the fakes in `apps/api-gateway/test/helpers.ts` (scripted provider,
  in-memory telemetry). They need no network, API key or database.
- Every bug fix ships with a test that fails on the old code and passes on the
  new code. Check the "fails on old code" part before committing.
- Run `npm test` in `apps/api-gateway`. CI runs the tests and the type-check on
  every pull request.
