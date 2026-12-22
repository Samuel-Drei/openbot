import { customProviderOfModel, isGeminiCustomProviderId } from "@openbot/contracts/ipc";
import { Effect, Schema } from "effect";
import type { CustomProviderConfig } from "./opencode-config";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";

const GEMINI_PROXY_USAGE_TIMEOUT_MS = 8_000;
const FIVE_HOURS_MINUTES = 300;
const WEEK_MINUTES = 10_080;
export type GeminiUsageFetch = (url: string, init: RequestInit) => Promise<Response>;
export type GeminiProxyAdminKeySource = (baseUrl: string) => string | null;

export const GEMINI_PROXY_LIMIT_ID = "gemini-web";

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

let adminKeySource: GeminiProxyAdminKeySource = () => null;

export function setGeminiProxyAdminKeySource(source: GeminiProxyAdminKeySource): void {
  adminKeySource = source;
}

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

const AdminWindow = Schema.NullOr(
  Schema.Struct({
    usage_percentage: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    reset_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const AdminStatus = Schema.Struct({
  usage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        current_5h: Schema.optionalKey(AdminWindow),
        weekly: Schema.optionalKey(AdminWindow),
      }),
    ),
  ),
});
type GeminiAdminWindow = typeof AdminWindow.Type;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function usageWindow(window: GeminiProxyWindow | undefined): AccountRateLimitWindowResult | null {
  if (!window) return null;
  return {
    usedPercent: clampPercent(window.used_percent),
    windowDurationMins: window.window_minutes ?? null,
    resetsAt: window.resets_at ?? null,
  };
}

function adminWindow(window: GeminiAdminWindow | undefined, minutes: number): AccountRateLimitWindowResult | null {
  if (!window || window.usage_percentage == null) return null;
  const resetsAtMs = window.reset_at ? Date.parse(window.reset_at) : Number.NaN;
  return {
    usedPercent: clampPercent(window.usage_percentage),
    windowDurationMins: minutes,
    resetsAt: Number.isFinite(resetsAtMs) ? Math.round(resetsAtMs / 1_000) : null,
  };
}

function usageResult(
  primary: AccountRateLimitWindowResult | null,
  secondary: AccountRateLimitWindowResult | null,
): AccountRateLimitsReadResult {
  if (!primary && !secondary) return NO_USAGE;
  const rateLimits = { limitId: GEMINI_PROXY_LIMIT_ID, limitName: "Gemini", primary, secondary };
  return { rateLimits, rateLimitsByLimitId: { [GEMINI_PROXY_LIMIT_ID]: rateLimits } };
}

export function geminiProxyUsageUrl(baseUrl: string): string | null {
  const url = URL.parse(baseUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/usage`;
  return url.toString();
}

export function geminiProxyOrigin(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  return parsed.origin;
}

export function geminiProxyAdminStatusUrl(baseUrl: string): string | null {
  const origin = geminiProxyOrigin(baseUrl);
  return origin ? `${origin}/admin/status.json` : null;
}

function readJson(fetchUsage: GeminiUsageFetch, endpoint: string, headers: Record<string, string>) {
  return Effect.tryPromise({
    try: async (): Promise<unknown> => {
      const response = await fetchUsage(endpoint, {
        headers: { Accept: "application/json", ...headers },
        signal: AbortSignal.timeout(GEMINI_PROXY_USAGE_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      return response.json();
    },
    catch: (cause) => new GeminiProxyUsageFailed({ cause }),
  }).pipe(Effect.orElseSucceed(() => null));
}

const readAdminUsage = Effect.fn("GeminiProxy.readAdminUsage")(function* (
  baseUrl: string,
  adminKey: string,
  fetchUsage: GeminiUsageFetch,
) {
  const endpoint = geminiProxyAdminStatusUrl(baseUrl);
  if (!endpoint) return NO_USAGE;
  const body = yield* readJson(fetchUsage, endpoint, { "X-Admin-Key": adminKey });
  if (body === null) return NO_USAGE;
  const decoded = Schema.decodeUnknownOption(AdminStatus)(body);
  if (decoded._tag === "None" || !decoded.value.usage) return NO_USAGE;
  const usage = decoded.value.usage;
  return usageResult(adminWindow(usage.current_5h, FIVE_HOURS_MINUTES), adminWindow(usage.weekly, WEEK_MINUTES));
});

export const readGeminiProxyUsage = Effect.fn("GeminiProxy.readUsage")(function* (options: {
  readonly baseUrl: string;
  readonly apiKey?: string | null | undefined;
  readonly adminKey?: string | null | undefined;
  readonly fetchUsage?: GeminiUsageFetch;
}) {
  const fetchUsage = options.fetchUsage ?? fetch;
  const adminKey = options.adminKey === undefined ? adminKeySource(options.baseUrl) : options.adminKey;
  if (adminKey) {
    const admin = yield* readAdminUsage(options.baseUrl, adminKey, fetchUsage);
    if (admin.rateLimits) return admin;
  }
  const endpoint = geminiProxyUsageUrl(options.baseUrl);
  if (!endpoint) return NO_USAGE;
  const body = yield* readJson(
    fetchUsage,
    endpoint,
    options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
  );
  if (body === null) return NO_USAGE;
  const decoded = Schema.decodeUnknownOption(GeminiProxyUsage)(body);
  if (decoded._tag === "None") return NO_USAGE;
  return usageResult(usageWindow(decoded.value.primary), usageWindow(decoded.value.secondary));
});

export function geminiUsageEndpoint(
  endpoints: readonly CustomProviderConfig[],
  model?: string | null,
): CustomProviderConfig | undefined {
  if (model) {
    const endpoint = customProviderOfModel(model, endpoints);
    return endpoint && isGeminiCustomProviderId(endpoint.id) ? endpoint : undefined;
  }
  return endpoints.find((endpoint) => isGeminiCustomProviderId(endpoint.id));
}
