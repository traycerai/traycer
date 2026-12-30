import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";

/**
 * The sentence every provider's signed-out verdict carried before the
 * protocol gave Reasonix its own. A signed host is released separately from
 * this renderer and builds the error from whichever protocol it pins, so a
 * host from before that change still sends this form for Reasonix, and a
 * renderer that recognised only the new one would answer such a host with the
 * generic error row and a report-issue icon - the exact state the setup CTA
 * exists to replace. Remove once no supported host predates the change.
 */
function legacyProviderSignedOutMessage(providerId: ProviderId): string {
  return `${PROVIDER_DISPLAY_NAMES[providerId]} is signed out. Reconnect to continue.`;
}

// Kiro's managed catalog auth error crosses listModels as RPC_ERROR. Its
// exact message identifies a profile sign-in, never the default terminal.
export const MANAGED_KIRO_SIGN_IN =
  "Open Settings → Providers, select this Kiro account, and sign in again or update its API key.";

/**
 * Whether a model-list failure is the host's default-account sign-out verdict
 * for this provider, as opposed to a spawn failure, a timeout, or a rejected config.
 *
 * The host sends `HarnessCatalogAuthError` under the generic RPC_ERROR code.
 * Match the default-account sentence exactly so a managed account's refusal
 * cannot send the person to the default terminal.
 */
export function isProviderSignedOutCatalogError(
  providerId: ProviderId,
  error: { readonly message: string } | null,
): boolean {
  if (error === null) return false;
  const message = error.message.trim();
  return (
    message === providerSignedOutMessage(providerId) ||
    message === legacyProviderSignedOutMessage(providerId)
  );
}
