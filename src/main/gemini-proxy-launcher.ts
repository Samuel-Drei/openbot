import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { win32 } from "node:path";
import {
  DEFAULT_GEMINI_PROXY_SETTINGS,
  GEMINI_PROXY_LIMITS,
  type GeminiProxyAccount,
  type GeminiProxyCookieError,
  type GeminiProxyCookieResult,
  type GeminiProxySettings,
  type GeminiProxyState,
  type GeminiProxyStatus,
  isGeminiProxySettings,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, registerSecretValue } from "@openbot/logging";
import { Duration, Effect, Schema, Semaphore } from "effect";
import { geminiProxyOrigin, setGeminiProxyAdminKeySource } from "../backend/gemini-proxy-usage";
import {
  type GeminiProxyBundle,
  geminiProxyInstalled,
  geminiProxyPython,
  prepareGeminiProxy,
} from "./gemini-proxy-runtime";
import { PreferenceStore } from "./preference-file";

const logger = createOpenBotLogger("gemini-proxy");

const HEALTH_TIMEOUT_MS = 2_000;
const ADMIN_TIMEOUT_MS = 8_000;
const COOKIE_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 60_000;
const START_POLL = Duration.seconds(1);
const STOP_GRACE_MS = 5_000;

class GeminiProxyFailure extends Schema.TaggedError<GeminiProxyFailure>()("GeminiProxyFailure", {
  cause: Schema.Defect(),
}) {}

export type GeminiProxyHealthCheck = (url: string) => Promise<boolean>;
export type GeminiProxyFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GeminiProxyKeyCipher {
  canPersist: () => boolean;
  encrypt: (value: string) => Buffer;
  decrypt: (value: Buffer) => string;
}

interface StoredAdminKey {
  sealed: string | null;
}

async function checkHealth(url: string): Promise<boolean> {
  const origin = geminiProxyOrigin(url);
  if (!origin) return false;
  try {
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

function decodeSettings(parsed: unknown): GeminiProxySettings | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isGeminiProxySettings(parsed)) return null;
  return { folder: parsed.folder, command: parsed.command, url: parsed.url, startWithApp: parsed.startWithApp };
}

function decodeStoredKey(parsed: unknown): StoredAdminKey | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return { sealed: isString(parsed.sealed) ? parsed.sealed : null };
}

function shortText(value: unknown): string | null {
  return isString(value) && value.length > 0 ? value.slice(0, GEMINI_PROXY_LIMITS.accountText) : null;
}

export function geminiProxyAccount(body: unknown): GeminiProxyAccount | null {
  if (!isDynamicRecord(body)) return null;
  const gemini = isDynamicRecord(body.gemini) ? body.gemini : {};
  const health = isDynamicRecord(body.health) ? body.health : {};
  const usage = isDynamicRecord(body.usage) ? body.usage : {};
  const tier = isDynamicRecord(usage.tier) ? shortText(usage.tier.label) : null;
  const mode = shortText(gemini.cookie_mode) ?? "unknown";
  const authenticated =
    typeof health.client_authenticated === "boolean" ? health.client_authenticated : mode.startsWith("authenticated");
  return { authenticated, mode, tier };
}

function stopProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkill, ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

export class GeminiProxyLauncher {
  readonly #settings: PreferenceStore<GeminiProxySettings>;
  readonly #adminKeyFile: PreferenceStore<StoredAdminKey>;
  readonly #cipher: GeminiProxyKeyCipher | null;
  readonly #healthy: GeminiProxyHealthCheck;
  readonly #fetch: GeminiProxyFetch;
  readonly #starts = Semaphore.makeUnsafe(1);
  readonly #bundle: GeminiProxyBundle | null;
  #install: AbortController | null = null;
  #child: ChildProcess | null = null;
  #state: GeminiProxyState = "off";
  #account: GeminiProxyAccount | null = null;
  #adminKey: string | null = null;

  constructor(options: {
    path: string;
    adminKeyPath: string;
    cipher?: GeminiProxyKeyCipher | null;
    healthy?: GeminiProxyHealthCheck;
    fetch?: GeminiProxyFetch;
    bundle?: GeminiProxyBundle | null;
  }) {
    this.#settings = new PreferenceStore({
      path: options.path,
      defaultValue: DEFAULT_GEMINI_PROXY_SETTINGS,
      decode: decodeSettings,
    });
    this.#adminKeyFile = new PreferenceStore({
      path: options.adminKeyPath,
      defaultValue: { sealed: null },
      decode: decodeStoredKey,
    });
    this.#cipher = options.cipher ?? null;
    this.#healthy = options.healthy ?? checkHealth;
    this.#fetch = options.fetch ?? fetch;
    this.#bundle = options.bundle ?? null;
    setGeminiProxyAdminKeySource((baseUrl) => this.#adminKeyFor(baseUrl));
  }

  load() {
    return Effect.gen({ self: this }, function* () {
      yield* this.#settings.load();
      yield* this.#adminKeyFile.load();
      const sealed = this.#adminKeyFile.get().sealed;
      if (sealed && this.#cipher) {
        try {
          this.#adminKey = this.#cipher.decrypt(Buffer.from(sealed, "base64"));
          registerSecretValue(this.#adminKey, { allowShort: true });
        } catch {
          this.#adminKey = null;
        }
      }
    });
  }

  #adminKeyFor(baseUrl: string): string | null {
    const origin = geminiProxyOrigin(baseUrl);
    return origin !== null && origin === geminiProxyOrigin(this.#settings.get().url) ? this.#adminKey : null;
  }

  #bundled(): GeminiProxyBundle | null {
    return this.#settings.get().folder.trim() ? null : this.#bundle;
  }

  #configured(): boolean {
    return Boolean(this.#settings.get().folder.trim()) || this.#bundle !== null;
  }

  #status(): GeminiProxyStatus {
    return {
      settings: this.#settings.get(),
      bundled: this.#bundled() !== null,
      state: this.#state,
      startedByOpenBot: this.#child !== null,
      hasAdminKey: this.#adminKey !== null,
      account: this.#state === "running" ? this.#account : null,
    };
  }

  #isHealthy() {
    return Effect.promise(() => this.#healthy(this.#settings.get().url));
  }

  #readAccount() {
    return Effect.promise(async (): Promise<GeminiProxyAccount | null> => {
      const origin = geminiProxyOrigin(this.#settings.get().url);
      const adminKey = this.#adminKey;
      if (!origin || !adminKey) return null;
      try {
        const response = await this.#fetch(`${origin}/admin/status.json`, {
          headers: { Accept: "application/json", "X-Admin-Key": adminKey },
          signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS),
        });
        if (!response.ok) return null;
        return geminiProxyAccount(await response.json());
      } catch {
        return null;
      }
    });
  }

  readonly status = Effect.fn("GeminiProxy.status")(function* (this: GeminiProxyLauncher) {
    if (this.#state === "starting") return this.#status();
    const healthy = yield* this.#isHealthy();
    if (healthy) {
      this.#state = "running";
      this.#account = yield* this.#readAccount();
    } else if (!this.#configured()) this.#state = "off";
    else if (this.#state !== "failed") this.#state = "stopped";
    return this.#status();
  });

  readonly saveSettings = Effect.fn("GeminiProxy.saveSettings")(function* (
    this: GeminiProxyLauncher,
    settings: GeminiProxySettings,
  ) {
    yield* this.#settings.set({
      folder: settings.folder.trim(),
      command: settings.command.trim(),
      url: settings.url.trim(),
      startWithApp: settings.startWithApp,
    });
    return yield* this.status();
  });

  readonly setAdminKey = Effect.fn("GeminiProxy.setAdminKey")(function* (
    this: GeminiProxyLauncher,
    adminKey: string | null,
  ) {
    const key = adminKey?.trim() || null;
    const cipher = this.#cipher;
    const sealed =
      key && cipher
        ? yield* Effect.try({
            try: () => cipher.encrypt(key).toString("base64"),
            catch: (cause) => new GeminiProxyFailure({ cause }),
          })
        : null;
    if (key && !sealed) return yield* new GeminiProxyFailure({ cause: new Error("No secure storage.") });
    if (key) registerSecretValue(key, { allowShort: true });
    yield* this.#adminKeyFile.set({ sealed });
    this.#adminKey = key;
    return yield* this.status();
  });

  readonly applyCookies = Effect.fn("GeminiProxy.applyCookies")(function* (this: GeminiProxyLauncher, cookies: string) {
    const sent = yield* this.#sendCookies(cookies);
    const status = yield* this.status();
    return { ...sent, status } satisfies GeminiProxyCookieResult;
  });

  #sendCookies(cookies: string) {
    type Sent = Omit<GeminiProxyCookieResult, "status">;
    const failed = (error: GeminiProxyCookieError): Sent => ({ cookieCount: null, sessionCookie: false, error });
    return Effect.promise(async (): Promise<Sent> => {
      const origin = geminiProxyOrigin(this.#settings.get().url);
      const adminKey = this.#adminKey;
      if (!adminKey) return failed("noAdminKey");
      if (!origin) return failed("unreachable");
      let response: Response;
      try {
        response = await this.#fetch(`${origin}/admin/cookies`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", "X-Admin-Key": adminKey },
          body: JSON.stringify({ cookies }),
          signal: AbortSignal.timeout(COOKIE_TIMEOUT_MS),
        });
      } catch {
        return failed("unreachable");
      }
      if (response.status === 401 || response.status === 403) return failed("adminKeyRejected");
      if (response.status === 400) return failed("invalidCookies");
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const record = isDynamicRecord(body) ? body : {};
      const cookieCount = isNumber(record.cookie_count) && record.cookie_count >= 0 ? record.cookie_count : null;
      const sessionCookie = record.session_cookie_present === true;
      if (!response.ok || record.reinit_ok === false) return { cookieCount, sessionCookie, error: "reconnectFailed" };
      return { cookieCount, sessionCookie, error: null };
    });
  }

  readonly start = Effect.fn("GeminiProxy.start")(function* (this: GeminiProxyLauncher) {
    return yield* this.#starts.withPermit(this.#restart());
  });

  readonly stop = Effect.fn("GeminiProxy.stop")(function* (this: GeminiProxyLauncher) {
    this.#install?.abort();
    yield* this.#starts.withPermit(Effect.promise(() => this.#stopOwn()));
    return yield* this.status();
  });

  readonly startAtLaunch = Effect.fn("GeminiProxy.startAtLaunch")(function* (this: GeminiProxyLauncher) {
    const settings = this.#settings.get();
    const bundled = this.#bundled();
    if (!settings.startWithApp || !this.#configured() || (bundled && !geminiProxyInstalled(bundled))) return;
    if (yield* this.#isHealthy()) {
      this.#state = "running";
      return;
    }
    yield* this.start();
  });

  dispose(): void {
    this.#install?.abort();
    void this.#stopOwn();
  }

  #stopOwn(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    this.#state = this.#configured() ? "stopped" : "off";
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    const exited = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_GRACE_MS);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    stopProcessTree(child);
    return exited;
  }

  #restart() {
    return Effect.gen({ self: this }, function* () {
      const settings = this.#settings.get();
      if (!this.#configured()) {
        this.#state = "off";
        return this.#status();
      }
      if (this.#child) yield* Effect.promise(() => this.#stopOwn());
      else if (yield* this.#isHealthy()) {
        this.#state = "running";
        return this.#status();
      }
      const bundled = this.#bundled();
      if (bundled && !(yield* this.#prepareBundle(bundled))) return this.#status();
      const child = bundled ? this.#spawnBundled(bundled, settings) : this.#spawn(settings);
      if (!child) {
        this.#state = "failed";
        return this.#status();
      }
      this.#child = child;
      this.#state = "starting";
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (Date.now() < deadline && this.#child === child && child.exitCode === null) {
        if (yield* this.#isHealthy()) {
          this.#state = "running";
          this.#account = yield* this.#readAccount();
          return this.#status();
        }
        yield* Effect.sleep(START_POLL);
      }
      if (this.#child === child) {
        this.#child = null;
        stopProcessTree(child);
        this.#state = "failed";
      }
      return this.#status();
    });
  }

  #prepareBundle(bundle: GeminiProxyBundle) {
    return Effect.gen({ self: this }, function* () {
      const install = new AbortController();
      this.#install = install;
      this.#state = "starting";
      const prepared = yield* Effect.promise(async () => {
        try {
          await prepareGeminiProxy(bundle, install.signal);
          return true;
        } catch (error) {
          logger.warn("The Gemini proxy could not be installed.", {
            message: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      });
      this.#install = null;
      if (install.signal.aborted) this.#state = "stopped";
      else if (!prepared) this.#state = "failed";
      else if (!this.#adminKey) yield* this.#createAdminKey();
      return prepared && !install.signal.aborted;
    });
  }

  #createAdminKey() {
    return Effect.gen({ self: this }, function* () {
      const key = randomBytes(24).toString("base64url");
      registerSecretValue(key, { allowShort: true });
      this.#adminKey = key;
      const cipher = this.#cipher;
      if (!cipher?.canPersist()) return;
      const sealed = yield* Effect.try({
        try: () => cipher.encrypt(key).toString("base64"),
        catch: (cause) => new GeminiProxyFailure({ cause }),
      });
      yield* this.#adminKeyFile.set({ sealed });
    });
  }

  #spawnBundled(bundle: GeminiProxyBundle, settings: GeminiProxySettings): ChildProcess | null {
    const port = URL.parse(settings.url)?.port;
    return this.#watch(() =>
      spawn(geminiProxyPython(bundle), ["-m", "app"], {
        cwd: bundle.dataDir,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: "ignore",
        env: {
          ...process.env,
          PYTHONPATH: bundle.sourceDir,
          PYTHONDONTWRITEBYTECODE: "1",
          ADMIN_PASSWORD: this.#adminKey ?? "",
          GEMINI_PROXY_HOST: "127.0.0.1",
          ...(port ? { GEMINI_PROXY_PORT: port } : {}),
        },
      }),
    );
  }

  #spawn(settings: GeminiProxySettings): ChildProcess | null {
    return this.#watch(() =>
      spawn(settings.command, {
        cwd: settings.folder,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: "ignore",
        env: process.env,
      }),
    );
  }

  #watch(launch: () => ChildProcess): ChildProcess | null {
    try {
      const child = launch();
      child.once("error", (error) => {
        logger.warn("The Gemini proxy could not start.", { message: error.message });
        if (this.#child === child) {
          this.#child = null;
          this.#state = "failed";
        }
      });
      child.once("exit", (code) => {
        if (this.#child !== child) return;
        this.#child = null;
        this.#state = "failed";
        logger.warn("The Gemini proxy stopped.", { code });
      });
      return child;
    } catch (error) {
      logger.warn("The Gemini proxy could not start.", {
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
