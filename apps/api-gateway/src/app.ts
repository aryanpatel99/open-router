// Entry point. Must stay the first import: @repo/db reads DATABASE_URL
// when it is imported, so env vars have to be loaded before anything else.
import "dotenv/config";

if (!process.env.DATABASE_URL) {
  console.error("ERROR: DATABASE_URL is not set. Check your .env file.");
  process.exit(1);
}

// dynamic import so the check above runs before @repo/db is loaded
import("./gateway.ts").then(({ ApiGateway }) => new ApiGateway().start());
