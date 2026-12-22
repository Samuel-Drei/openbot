import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const GEMINI_PROXY_STATES = ["off", "stopped", "starting", "running", "failed"] as const;
export type GeminiProxyState = (typeof GEMINI_PROXY_STATES)[number];

export const GEMINI_PROXY_LIMITS = {
  folder: 1_024,
  command: 512,
  url: 2_048,
  adminKey: 512,
  cookies: 65_536,
  accountText: 64,
} as const;
export const DEFAULT_GEMINI_PROXY_COMMAND = "python -m app";
export const DEFAULT_GEMINI_PROXY_URL = "http://127.0.0.1:8000";

export interface GeminiProxySettings {
  folder: string;
  command: string;
  url: string;
  startWithApp: boolean;
}

export interface GeminiProxyAccount {
  authenticated: boolean;
  mode: string;
  tier: string | null;
}

export interface GeminiProxyStatus {
  settings: GeminiProxySettings;
  bundled: boolean;
  state: GeminiProxyState;
  startedByOpenBot: boolean;
  hasAdminKey: boolean;
  account: GeminiProxyAccount | null;
}

export interface SetGeminiProxyAdminKeyInput {
  adminKey: string | null;
}

export interface ApplyGeminiProxyCookiesInput {
  cookies: string;
}

export const GEMINI_PROXY_COOKIE_ERRORS = [
  "noAdminKey",
  "adminKeyRejected",
  "unreachable",
  "invalidCookies",
  "reconnectFailed",
] as const;
export type GeminiProxyCookieError = (typeof GEMINI_PROXY_COOKIE_ERRORS)[number];

export interface GeminiProxyCookieResult {
  status: GeminiProxyStatus;
  cookieCount: number | null;
  sessionCookie: boolean;
  error: GeminiProxyCookieError | null;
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
    typeof value.bundled === "boolean" &&
    isOneOf(GEMINI_PROXY_STATES, value.state) &&
    typeof value.startedByOpenBot === "boolean" &&
    typeof value.hasAdminKey === "boolean" &&
    (value.account === null || isGeminiProxyAccount(value.account))
  );
}

function isGeminiProxyAccount(value: unknown): value is GeminiProxyAccount {
  return (
    isDynamicRecord(value) &&
    typeof value.authenticated === "boolean" &&
    isTextUpTo(value.mode, GEMINI_PROXY_LIMITS.accountText) &&
    (value.tier === null || isTextUpTo(value.tier, GEMINI_PROXY_LIMITS.accountText))
  );
}

export function isSetGeminiProxyAdminKeyInput(value: unknown): value is SetGeminiProxyAdminKeyInput {
  return (
    isDynamicRecord(value) &&
    (value.adminKey === null ||
      (isTextUpTo(value.adminKey, GEMINI_PROXY_LIMITS.adminKey) && value.adminKey.trim().length > 0))
  );
}

export function isApplyGeminiProxyCookiesInput(value: unknown): value is ApplyGeminiProxyCookiesInput {
  return (
    isDynamicRecord(value) && isTextUpTo(value.cookies, GEMINI_PROXY_LIMITS.cookies) && value.cookies.trim().length > 0
  );
}

export function isGeminiProxyCookieResult(value: unknown): value is GeminiProxyCookieResult {
  return (
    isDynamicRecord(value) &&
    isGeminiProxyStatus(value.status) &&
    (value.cookieCount === null || (Number.isInteger(value.cookieCount) && Number(value.cookieCount) >= 0)) &&
    typeof value.sessionCookie === "boolean" &&
    (value.error === null || isOneOf(GEMINI_PROXY_COOKIE_ERRORS, value.error))
  );
}
