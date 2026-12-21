import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const GEMINI_PROXY_STATES = ["off", "stopped", "starting", "running", "failed"] as const;
export type GeminiProxyState = (typeof GEMINI_PROXY_STATES)[number];

export const GEMINI_PROXY_LIMITS = { folder: 1_024, command: 512, url: 2_048 } as const;
export const DEFAULT_GEMINI_PROXY_COMMAND = "python -m app";
export const DEFAULT_GEMINI_PROXY_URL = "http://127.0.0.1:8000";

export interface GeminiProxySettings {
  folder: string;
  command: string;
  url: string;
  startWithApp: boolean;
}

export interface GeminiProxyStatus {
  settings: GeminiProxySettings;
  state: GeminiProxyState;
  startedByOpenBot: boolean;
}

export const DEFAULT_GEMINI_PROXY_SETTINGS: GeminiProxySettings = {
  folder: "",
  command: DEFAULT_GEMINI_PROXY_COMMAND,
  url: DEFAULT_GEMINI_PROXY_URL,
  startWithApp: true,
};

function isTextUpTo(value: unknown, limit: number): value is string {
  return isString(value) && value.length <= limit;
}

export function isGeminiProxyUrl(value: unknown): value is string {
  if (!isTextUpTo(value, GEMINI_PROXY_LIMITS.url)) return false;
  const url = URL.parse(value);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:");
}

export function isGeminiProxySettings(value: unknown): value is GeminiProxySettings {
  return (
    isDynamicRecord(value) &&
    isTextUpTo(value.folder, GEMINI_PROXY_LIMITS.folder) &&
    isTextUpTo(value.command, GEMINI_PROXY_LIMITS.command) &&
    value.command.trim().length > 0 &&
    isGeminiProxyUrl(value.url) &&
    typeof value.startWithApp === "boolean"
  );
}

export function isGeminiProxyStatus(value: unknown): value is GeminiProxyStatus {
  return (
    isDynamicRecord(value) &&
    isGeminiProxySettings(value.settings) &&
    isOneOf(GEMINI_PROXY_STATES, value.state) &&
    typeof value.startedByOpenBot === "boolean"
  );
}
