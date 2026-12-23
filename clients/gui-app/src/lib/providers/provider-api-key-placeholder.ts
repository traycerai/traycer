import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

/**
 * The empty API-key field's prompt. Antigravity's key is a Gemini API key
 * (`GEMINI_API_KEY`), not one Antigravity issues.
 */
export function providerApiKeyPlaceholder(providerId: ProviderId): string {
  const name =
    providerId === "antigravity"
      ? "Gemini"
      : PROVIDER_DISPLAY_NAMES[providerId];
  return `Paste your ${name} API key`;
}
