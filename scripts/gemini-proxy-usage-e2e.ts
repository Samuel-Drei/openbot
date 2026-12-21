import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { isGeminiCustomModelId, isGeminiCustomProviderId } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { geminiProxyUsageUrl, readGeminiProxyUsage } from "../src/backend/gemini-proxy-usage";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-proxy-usage-e2e");
const API_KEY = "fake-gateway-key";

type GatewayAnswer = { readonly status: number; readonly body: string };

const answers = new Map<string, GatewayAnswer>([
  [
    "/windows/v1/usage",
    {
      status: 200,
      body: JSON.stringify({
        primary: { used_percent: 20, window_minutes: 300, resets_at: 1797870679 },
        secondary: { used_percent: 2, window_minutes: 10080, resets_at: 1798057879 },
      }),
    },
  ],
  ["/clamped/v1/usage", { status: 200, body: JSON.stringify({ primary: { used_percent: 140 }, secondary: null }) }],
  ["/wrong/v1/usage", { status: 200, body: JSON.stringify({ primary: "x" }) }],
  ["/empty/v1/usage", { status: 200, body: JSON.stringify({ primary: null, secondary: null }) }],
  ["/broken/v1/usage", { status: 200, body: "not json" }],
]);

const seen: { path: string; authorization: string | null }[] = [];

function answer(request: IncomingMessage, response: ServerResponse) {
  const path = new URL(request.url ?? "/", "http://gateway").pathname;
  seen.push({ path, authorization: request.headers.authorization ?? null });
  const found = answers.get(path) ?? { status: 404, body: "{}" };
  response.writeHead(found.status, { "Content-Type": "application/json" });
  response.end(found.body);
}

const gateway = createServer(answer);
await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
const address = gateway.address();
assert.ok(address !== null && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
const read = (path: string, apiKey?: string) =>
  Effect.runPromise(readGeminiProxyUsage({ baseUrl: `${origin}${path}`, apiKey }));
const NONE = { rateLimits: null, rateLimitsByLimitId: null };

try {
  assert.equal(geminiProxyUsageUrl("http://127.0.0.1:8000/v1/"), "http://127.0.0.1:8000/v1/usage");
  assert.equal(geminiProxyUsageUrl("file:///etc/passwd"), null);
  assert.equal(geminiProxyUsageUrl("not a url"), null);

  const windows = await read("/windows/v1", API_KEY);
  assert.deepEqual(windows.rateLimits?.primary, { usedPercent: 20, windowDurationMins: 300, resetsAt: 1797870679 });
  assert.deepEqual(windows.rateLimits?.secondary, { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1798057879 });
  assert.equal(windows.rateLimitsByLimitId?.["gemini-web"], windows.rateLimits);
  assert.equal(seen.at(-1)?.authorization, `Bearer ${API_KEY}`);

  const clamped = await read("/clamped/v1/");
  assert.equal(clamped.rateLimits?.primary?.usedPercent, 100);
  assert.equal(clamped.rateLimits?.secondary, null);
  assert.equal(seen.at(-1)?.authorization, null);

  for (const path of ["/missing/v1", "/wrong/v1", "/empty/v1", "/broken/v1"]) {
    assert.deepEqual(await read(path), NONE, path);
  }

  gateway.closeAllConnections();
  await new Promise<void>((done) => gateway.close(() => done()));
  assert.deepEqual(await read("/windows/v1"), NONE);

  assert.equal(isGeminiCustomProviderId("gemini"), true);
  assert.equal(isGeminiCustomProviderId("gemini-proxy"), true);
  assert.equal(isGeminiCustomProviderId("gemini_web"), true);
  assert.equal(isGeminiCustomProviderId("geminix"), false);
  assert.equal(isGeminiCustomModelId("gemini-proxy/gemini-auto"), true);
  assert.equal(isGeminiCustomModelId("ollama/gemini-auto"), false);
  assert.equal(isGeminiCustomModelId("gemini-auto"), false);

  await mkdir(OUT, { recursive: true });
  await writeFile(
    resolve(OUT, "report.json"),
    `${JSON.stringify({ ok: true, windows, clamped, requests: seen }, null, 2)}\n`,
  );
  process.stdout.write(
    `gemini-proxy-usage-e2e: ok (${seen.length} gateway requests), report in ${OUT}/report.json` + "\n",
  );
} finally {
  if (gateway.listening) gateway.close();
}
