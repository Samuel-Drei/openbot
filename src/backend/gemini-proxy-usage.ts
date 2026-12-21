import { Effect, Schema } from "effect";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";

/**
 * Usage of a Gemini web gateway (an OpenAI-compatible endpoint that exposes `GET <baseUrl>/usage`,
 * for example gemini-web-to-openai-proxy). The gateway reports a short window (5 hours) and a
 * weekly window. A gateway without that route, or one that is signed out, shows no usage.
 */
const GEMINI_PROXY_USAGE_TIMEOUT_MS = 8_000;
const GEMINI_PROXY_LIMIT_ID = "gemini-web";

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

class GeminiProxyUsageFailed extends Schema.TaggedError<GeminiProxyUsageFailed>()("GeminiProxyUsageFailed", {
  cause: Schema.Defect(),
}) {}

const Window = Schema.NullOr(
  Schema.Struct({
    used_percent: Schema.Finite,
    window_minutes: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    resets_at: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }),
);
const GeminiProxyUsage = Schema.Struct({
  primary: Schema.optionalKey(Window),
  secondary: Schema.optionalKey(Window),
});
type GeminiProxyWindow = typeof Window.Type;

function usageWindow(window: GeminiProxyWindow | undefined): AccountRateLimitWindowResult | null {
  if (!window) return null;
  return {
    usedPercent: Math.max(0, Math.min(100, window.used_percent)),
    windowDurationMins: window.window_minutes ?? null,
    resetsAt: window.resets_at ?? null,
  };
}

export function geminiProxyUsageUrl(baseUrl: string): string | null {
  const url = URL.parse(baseUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/usage`;
  return url.toString();
}

export const readGeminiProxyUsage = Effect.fn("GeminiProxy.readUsage")(function* (options: {
  readonly baseUrl: string;
  readonly apiKey?: string | null | undefined;
  readonly fetchUsage?: typeof fetch;
}) {
  const endpoint = geminiProxyUsageUrl(options.baseUrl);
  if (!endpoint) return NO_USAGE;
  const fetchUsage = options.fetchUsage ?? fetch;
  const body = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetchUsage(endpoint, {
        headers: { Accept: "application/json", ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}) },
        signal: AbortSignal.timeout(GEMINI_PROXY_USAGE_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      return (await response.json()) as unknown;
    },
    catch: (cause) => new GeminiProxyUsageFailed({ cause }),
  }).pipe(Effect.orElseSucceed(() => null));
  if (body === null) return NO_USAGE;
  const decoded = Schema.decodeUnknownOption(GeminiProxyUsage)(body);
  if (decoded._tag === "None") return NO_USAGE;
  const primary = usageWindow(decoded.value.primary);
  const secondary = usageWindow(decoded.value.secondary);
  if (!primary && !secondary) return NO_USAGE;
  const rateLimits = { limitId: GEMINI_PROXY_LIMIT_ID, limitName: "Gemini", primary, secondary };
  return { rateLimits, rateLimitsByLimitId: { [GEMINI_PROXY_LIMIT_ID]: rateLimits } } satisfies AccountRateLimitsReadResult;
});
