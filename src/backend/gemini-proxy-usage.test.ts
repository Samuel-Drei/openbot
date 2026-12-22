// @vitest-environment node
import { isGeminiCustomModelId, isGeminiCustomProviderId } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { type GeminiUsageFetch, geminiProxyUsageUrl, readGeminiProxyUsage } from "./gemini-proxy-usage";

function jsonResponse(body: unknown, status = 200): GeminiUsageFetch {
  return async () => new Response(JSON.stringify(body), { status });
}

describe("geminiProxyUsageUrl", () => {
  it("adds /usage after the base path", () => {
    expect(geminiProxyUsageUrl("http://127.0.0.1:8000/v1")).toBe("http://127.0.0.1:8000/v1/usage");
    expect(geminiProxyUsageUrl("http://127.0.0.1:8000/v1/")).toBe("http://127.0.0.1:8000/v1/usage");
  });

  it("refuses a URL that is not http or https", () => {
    expect(geminiProxyUsageUrl("file:///etc/passwd")).toBeNull();
    expect(geminiProxyUsageUrl("not a url")).toBeNull();
  });
});

describe("readGeminiProxyUsage", () => {
  const baseUrl = "http://127.0.0.1:8000/v1";

  it("maps the 5 hour and weekly windows", async () => {
    const result = await Effect.runPromise(
      readGeminiProxyUsage({
        baseUrl,
        fetchUsage: jsonResponse({
          primary: { used_percent: 20, window_minutes: 300, resets_at: 1797870679 },
          secondary: { used_percent: 2, window_minutes: 10080, resets_at: 1798057879 },
        }),
      }),
    );
    expect(result.rateLimits?.primary).toEqual({ usedPercent: 20, windowDurationMins: 300, resetsAt: 1797870679 });
    expect(result.rateLimits?.secondary).toEqual({ usedPercent: 2, windowDurationMins: 10080, resetsAt: 1798057879 });
    expect(result.rateLimitsByLimitId?.["gemini-web"]).toBe(result.rateLimits);
  });

  it("clamps the used percent to 0-100", async () => {
    const result = await Effect.runPromise(
      readGeminiProxyUsage({ baseUrl, fetchUsage: jsonResponse({ primary: { used_percent: 140 }, secondary: null }) }),
    );
    expect(result.rateLimits?.primary?.usedPercent).toBe(100);
    expect(result.rateLimits?.secondary).toBeNull();
  });

  it("shows no usage when the route is missing, the body is wrong or the call fails", async () => {
    const none = { rateLimits: null, rateLimitsByLimitId: null };
    const failing: GeminiUsageFetch = async () => {
      throw new Error("offline");
    };
    await expect(
      Effect.runPromise(readGeminiProxyUsage({ baseUrl, fetchUsage: jsonResponse({}, 404) })),
    ).resolves.toEqual(none);
    await expect(
      Effect.runPromise(readGeminiProxyUsage({ baseUrl, fetchUsage: jsonResponse({ primary: "x" }) })),
    ).resolves.toEqual(none);
    await expect(
      Effect.runPromise(
        readGeminiProxyUsage({ baseUrl, fetchUsage: jsonResponse({ primary: null, secondary: null }) }),
      ),
    ).resolves.toEqual(none);
    await expect(Effect.runPromise(readGeminiProxyUsage({ baseUrl, fetchUsage: failing }))).resolves.toEqual(none);
  });

  it("sends the saved key as a bearer token", async () => {
    let authorization: string | null = null;
    const capture: GeminiUsageFetch = async (_url, init) => {
      authorization = new Headers(init.headers).get("authorization");
      return new Response("{}");
    };
    await Effect.runPromise(readGeminiProxyUsage({ baseUrl, apiKey: "secret", fetchUsage: capture }));
    expect(authorization).toBe("Bearer secret");
  });
});

describe("readGeminiProxyUsage with the proxy admin status", () => {
  const baseUrl = "http://127.0.0.1:8000/v1";

  it("reads the 5 hour and weekly windows from /admin/status.json", async () => {
    let seen: { url: string; key: string | null } | null = null;
    const admin: GeminiUsageFetch = async (url, init) => {
      seen = { url, key: new Headers(init.headers).get("x-admin-key") };
      return new Response(
        JSON.stringify({
          usage: {
            current_5h: { usage_percentage: 35, reset_at: "2026-12-21T20:00:00+00:00" },
            weekly: { usage_percentage: 4.5, reset_at: null },
          },
        }),
      );
    };
    const result = await Effect.runPromise(readGeminiProxyUsage({ baseUrl, adminKey: "admin", fetchUsage: admin }));
    expect(seen).toEqual({ url: "http://127.0.0.1:8000/admin/status.json", key: "admin" });
    expect(result.rateLimits?.primary).toEqual({
      usedPercent: 35,
      windowDurationMins: 300,
      resetsAt: Date.parse("2026-12-21T20:00:00+00:00") / 1_000,
    });
    expect(result.rateLimits?.secondary).toEqual({ usedPercent: 4.5, windowDurationMins: 10_080, resetsAt: null });
  });

  it("falls back to /usage when the admin status has no usage", async () => {
    const urls: string[] = [];
    const both: GeminiUsageFetch = async (url) => {
      urls.push(url);
      if (url.endsWith("/admin/status.json")) return new Response(JSON.stringify({ usage: null }));
      return new Response(JSON.stringify({ primary: { used_percent: 10, window_minutes: 300 }, secondary: null }));
    };
    const result = await Effect.runPromise(readGeminiProxyUsage({ baseUrl, adminKey: "admin", fetchUsage: both }));
    expect(urls).toEqual(["http://127.0.0.1:8000/admin/status.json", "http://127.0.0.1:8000/v1/usage"]);
    expect(result.rateLimits?.primary?.usedPercent).toBe(10);
  });
});

describe("Gemini custom provider ids", () => {
  it("matches gemini, gemini-* and gemini_*", () => {
    expect(isGeminiCustomProviderId("gemini")).toBe(true);
    expect(isGeminiCustomProviderId("gemini-proxy")).toBe(true);
    expect(isGeminiCustomProviderId("gemini_web")).toBe(true);
    expect(isGeminiCustomProviderId("geminix")).toBe(false);
    expect(isGeminiCustomProviderId("ollama")).toBe(false);
    expect(isGeminiCustomProviderId(null)).toBe(false);
  });

  it("reads the provider from the composed model id", () => {
    expect(isGeminiCustomModelId("gemini-proxy/gemini-auto")).toBe(true);
    expect(isGeminiCustomModelId("ollama/gemini-auto")).toBe(false);
    expect(isGeminiCustomModelId("gemini-auto")).toBe(false);
    expect(isGeminiCustomModelId(undefined)).toBe(false);
  });
});
