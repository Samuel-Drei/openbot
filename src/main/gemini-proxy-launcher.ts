import { type ChildProcess, execFile, spawn } from "node:child_process";
import { win32 } from "node:path";
import {
  DEFAULT_GEMINI_PROXY_SETTINGS,
  type GeminiProxySettings,
  type GeminiProxyState,
  type GeminiProxyStatus,
  isGeminiProxySettings,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Duration, Effect, Semaphore } from "effect";
import { PreferenceStore } from "./preference-file";

const logger = createOpenBotLogger("gemini-proxy");

const HEALTH_TIMEOUT_MS = 2_000;
const START_TIMEOUT_MS = 60_000;
const START_POLL = Duration.seconds(1);

export type GeminiProxyHealthCheck = (url: string) => Promise<boolean>;

export function geminiProxyHealthUrl(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  return `${parsed.origin}/healthz`;
}

async function checkHealth(url: string): Promise<boolean> {
  const healthUrl = geminiProxyHealthUrl(url);
  if (!healthUrl) return false;
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

function decodeSettings(parsed: unknown): GeminiProxySettings | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isGeminiProxySettings(parsed)) return null;
  return { folder: parsed.folder, command: parsed.command, url: parsed.url, startWithApp: parsed.startWithApp };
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
  readonly #healthy: GeminiProxyHealthCheck;
  readonly #starts = Semaphore.makeUnsafe(1);
  #child: ChildProcess | null = null;
  #state: GeminiProxyState = "off";

  constructor(path: string, healthy: GeminiProxyHealthCheck = checkHealth) {
    this.#settings = new PreferenceStore({ path, defaultValue: DEFAULT_GEMINI_PROXY_SETTINGS, decode: decodeSettings });
    this.#healthy = healthy;
  }

  load() {
    return this.#settings.load();
  }

  #status(): GeminiProxyStatus {
    return { settings: this.#settings.get(), state: this.#state, startedByOpenBot: this.#child !== null };
  }

  #isHealthy() {
    return Effect.promise(() => this.#healthy(this.#settings.get().url));
  }

  readonly status = Effect.fn("GeminiProxy.status")(function* (this: GeminiProxyLauncher) {
    if (this.#state === "starting") return this.#status();
    const healthy = yield* this.#isHealthy();
    if (healthy) this.#state = "running";
    else if (!this.#settings.get().folder.trim()) this.#state = "off";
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

  readonly start = Effect.fn("GeminiProxy.start")(function* (this: GeminiProxyLauncher) {
    return yield* this.#starts.withPermit(this.#restart());
  });

  readonly stop = Effect.fn("GeminiProxy.stop")(function* (this: GeminiProxyLauncher) {
    yield* this.#starts.withPermit(Effect.sync(() => this.#stopOwn()));
    return yield* this.status();
  });

  readonly startAtLaunch = Effect.fn("GeminiProxy.startAtLaunch")(function* (this: GeminiProxyLauncher) {
    const settings = this.#settings.get();
    if (!settings.startWithApp || !settings.folder.trim()) return;
    if (yield* this.#isHealthy()) {
      this.#state = "running";
      return;
    }
    yield* this.start();
  });

  dispose(): void {
    this.#stopOwn();
  }

  #stopOwn(): void {
    const child = this.#child;
    this.#child = null;
    if (child) stopProcessTree(child);
    this.#state = this.#settings.get().folder.trim() ? "stopped" : "off";
  }

  #restart() {
    return Effect.gen({ self: this }, function* () {
      const settings = this.#settings.get();
      if (!settings.folder.trim()) {
        this.#state = "off";
        return this.#status();
      }
      if (this.#child) this.#stopOwn();
      else if (yield* this.#isHealthy()) {
        this.#state = "running";
        return this.#status();
      }
      const child = this.#spawn(settings);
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

  #spawn(settings: GeminiProxySettings): ChildProcess | null {
    try {
      const child = spawn(settings.command, {
        cwd: settings.folder,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: "ignore",
        env: process.env,
      });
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
