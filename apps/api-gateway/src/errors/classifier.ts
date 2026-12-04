import { resolveBucket } from "./buckets.ts";

export const STATUS_ERROR_MAP = new Map<number, string>([
  [400, "BadRequestError"],
  [401, "UnauthorizedError"],
  [402, "PaymentRequiredError"],
  [403, "ForbiddenError"],
  [404, "NotFoundError"],
  [408, "RequestTimeoutError"],
  [409, "ConflictError"],
  [413, "ContentTooLargeError"],
  [422, "ValidationError"],
  [429, "RateLimitError"],
  [500, "InternalServerError"],
  [502, "BadGatewayError"],
  [503, "ServiceUnavailableError"],
  [504, "GatewayTimeoutError"]
]);

export function heuristicErrorName(message: string): string {
  const msg = message.toLowerCase();

  if (msg.includes("rate limit")) return "RateLimitError";
  if (msg.includes("timeout")) return "TimeoutError";
  if (msg.includes("socket") || msg.includes("network")) return "ConnectionError";
  if (msg.includes("overloaded") || msg.includes("unavailable")) return "ServiceUnavailableError";
  if (msg.includes("invalid json") || msg.includes("invalid tool")) return "ValidationError";
  if (msg.includes("stream") || msg.includes("chunk")) return "StreamClosedError";

  return "UnknownError";
}

// socket-level error codes (Node / undici) → names the buckets understand
const NETWORK_CODE_MAP = new Map<string, string>([
  ["ECONNRESET", "ConnectionResetError"],
  ["ECONNREFUSED", "ConnectionError"],
  ["EPIPE", "ConnectionResetError"],
  ["ETIMEDOUT", "TimeoutError"],
  ["UND_ERR_CONNECT_TIMEOUT", "TimeoutError"],
  ["UND_ERR_HEADERS_TIMEOUT", "TimeoutError"],
  ["UND_ERR_SOCKET", "SocketError"],
  ["ENOTFOUND", "DNSError"],
  ["EAI_AGAIN", "DNSError"],
]);

function networkCode(err: any): string | undefined {
  return err?.cause?.code ?? err?.code;
}

function isNetworkError(err: any): boolean {
  return err?.name === "TypeError" && /fetch failed/i.test(err?.message ?? "");
}

function specificName(err: any): string | undefined {
  if (err?.name && err.name !== "Error") return err.name;
  const ctor = err?.constructor?.name;
  if (ctor && ctor !== "Error" && ctor !== "Object") return ctor;
  return undefined;
}

export function classifyErrorUniversal(err: any) {
  let errorName = "UnknownError";

  // -------- Layer 1 : Status --------
  // wrappers (e.g. a provider SDK) often keep the real error in `cause`
  const status = err?.status || err?.response?.status || err?.cause?.status;

  if (status && STATUS_ERROR_MAP.has(status)) {
    errorName = STATUS_ERROR_MAP.get(status)!;
  }
  // -------- Layer 2 : Network failures --------
  // Node's fetch (used by provider SDKs) throws `TypeError: fetch failed`
  // with the socket error in `cause`. It is a transient network problem,
  // not a bug in our code, so it must not land in the TypeError → FIX_DEV path.
  else if (isNetworkError(err)) {
    errorName = NETWORK_CODE_MAP.get(networkCode(err) ?? "") ?? "ConnectionError";
  }
  // -------- Layer 3 : Code / Name --------
  // A plain `Error` says nothing; skip it so the message heuristic can run.
  // Some SDKs (openai) never set `name`, so fall back to the class name.
  else if (specificName(err)) {
    errorName = specificName(err)!;
  }
  else if (NETWORK_CODE_MAP.has(networkCode(err) ?? "")) {
    errorName = NETWORK_CODE_MAP.get(networkCode(err)!)!;
  }
  else if (err?.code) {
    errorName = err.code;
  }
  // -------- Layer 4 : Message Heuristic --------
  else if (err?.message) {
    errorName = heuristicErrorName(err.message);
  }

  const bucket = resolveBucket(errorName);

  return {
    errorName,
    bucket
  };
}
