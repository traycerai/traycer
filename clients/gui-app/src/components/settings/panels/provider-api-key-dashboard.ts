import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";

type ProviderId = ProviderCliState["providerId"];

/**
 * Where the user gets a key, per provider. `null` means "no page to send them
 * to" and simply omits the link.
 *
 * EXHAUSTIVE on purpose: only the five providers in the host's `API_KEY_ENV_VAR`
 * map ever reach the API-key section (`apiKey.supported` is false for the rest),
 * so the remaining entries are `null` by construction.
 */
export const API_KEY_DASHBOARD_URL: Record<ProviderId, string | null> = {
  "claude-code": null,
  codex: null,
  opencode: null,
  cursor: "https://cursor.com/dashboard/api?section=user-keys#user-api-keys",
  traycer: null,
  openrouter: "https://openrouter.ai/settings/keys",
  huggingface: "https://huggingface.co/settings/tokens",
  grok: null,
  qwen: null,
  kiro: null,
  droid: "https://app.factory.ai/settings/api-keys",
  kimi: null,
  copilot: null,
  kilocode: null,
  amp: "https://ampcode.com/settings",
  devin: null,
  pi: null,
  hermes: null,
  omp: null,
  reasonix: null,
  antigravity: null,
  commandcode: null,
};
