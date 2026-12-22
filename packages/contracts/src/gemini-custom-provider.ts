export const GEMINI_USAGE_BRAND = "gemini";
export const GEMINI_USAGE_BRAND_NAME = "Gemini";

export function isGeminiCustomProviderId(providerId: string | null | undefined): boolean {
  return providerId === "gemini" || /^gemini[-_]/u.test(providerId ?? "");
}

export function isGeminiCustomModelId(modelId: string | null | undefined): boolean {
  const separator = modelId?.indexOf("/") ?? -1;
  return Boolean(modelId) && separator > 0 && isGeminiCustomProviderId(modelId?.slice(0, separator));
}
