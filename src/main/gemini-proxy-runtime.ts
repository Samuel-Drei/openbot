import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const INSTALL_TIMEOUT_MS = 15 * 60_000;
const PROBE_TIMEOUT_MS = 15_000;
const OUTPUT_LIMIT = 32 * 1_024 * 1_024;
const PYTHON_VERSION_PROBE = "import sys; sys.exit(sys.version_info < (3, 11))";

export interface GeminiProxyBundle {
  sourceDir: string;
  dataDir: string;
}

export function geminiProxyPython(bundle: GeminiProxyBundle): string {
  return process.platform === "win32"
    ? join(bundle.dataDir, ".venv", "Scripts", "python.exe")
    : join(bundle.dataDir, ".venv", "bin", "python");
}

export function geminiProxyInstalled(bundle: GeminiProxyBundle): boolean {
  return existsSync(geminiProxyPython(bundle));
}

function run(file: string, args: readonly string[], signal: AbortSignal, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { signal, timeout, windowsHide: true, maxBuffer: OUTPUT_LIMIT }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`${error.message} ${stderr.slice(-500)}`));
      else resolve();
    });
  });
}

async function systemPython(signal: AbortSignal): Promise<readonly [string, readonly string[]]> {
  const candidates: readonly (readonly [string, readonly string[]])[] =
    process.platform === "win32"
      ? [
          ["py", ["-3"]],
          ["python", []],
        ]
      : [
          ["python3", []],
          ["python", []],
        ];
  for (const [file, args] of candidates) {
    try {
      await run(file, [...args, "-c", PYTHON_VERSION_PROBE], signal, PROBE_TIMEOUT_MS);
      return [file, args];
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new Error("Python 3.11 or later was not found.");
}

export async function prepareGeminiProxy(bundle: GeminiProxyBundle, signal: AbortSignal): Promise<void> {
  const requirements = join(bundle.sourceDir, "requirements.txt");
  const wanted = createHash("sha256")
    .update(await readFile(requirements))
    .digest("hex");
  const stamp = join(bundle.dataDir, ".venv", "openbot-requirements.sha256");
  const python = geminiProxyPython(bundle);
  const installed = await readFile(stamp, "utf8").catch(() => null);
  if (installed === wanted && existsSync(python)) return;
  await mkdir(bundle.dataDir, { recursive: true });
  if (!existsSync(python)) {
    const [file, args] = await systemPython(signal);
    await run(file, [...args, "-m", "venv", join(bundle.dataDir, ".venv")], signal, INSTALL_TIMEOUT_MS);
  }
  await run(
    python,
    ["-m", "pip", "install", "--disable-pip-version-check", "-r", requirements],
    signal,
    INSTALL_TIMEOUT_MS,
  );
  await writeFile(stamp, wanted, "utf8");
}
