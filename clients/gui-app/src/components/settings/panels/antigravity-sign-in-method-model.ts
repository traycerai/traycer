import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  ANTIGRAVITY_LOGIN_METHODS,
  PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR,
  type AntigravityLoginMethod,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";

export function isAntigravityLoginMethod(
  value: string,
): value is AntigravityLoginMethod {
  return (ANTIGRAVITY_LOGIN_METHODS as readonly string[]).includes(value);
}

/**
 * Whether the Antigravity sign-in method chooser is offered:
 * - only for managed Antigravity profiles (not the shared Terminal account),
 * - only on hosts that accept credentials (never cloud sandboxes), and
 * - only when the host negotiates `providers.startLogin@1.8` or newer.
 */
export function supportsAntigravitySignInMethodChooser(input: {
  readonly providerId: ProviderId;
  readonly credentialRefusal: string | null;
  readonly loginVersion: SchemaVersion | null;
  readonly isManagedProfile: boolean;
}): boolean {
  return (
    input.providerId === "antigravity" &&
    input.isManagedProfile &&
    input.credentialRefusal === null &&
    input.loginVersion?.major === 1 &&
    input.loginVersion.minor >= PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR
  );
}

export function initialAntigravitySignInMethodFromProfile(
  profile: ProviderProfile | null,
): AntigravityLoginMethod {
  const badge = profile?.auth.badgeText ?? null;
  if (badge === "Gemini Enterprise") return "oauth-business";
  if (badge === "Google Cloud") return "agent-platform";
  return "oauth-personal";
}

/**
 * Computes the `antigravityMethod` field sent on `providers.startLogin`.
 *
 * Non-personal choices always carry the explicit method so the client's
 * `RequiredHostMethodVersion(1, 8)` floor refuses a downgraded host rather than
 * falling through to personal OAuth. Re-authenticating an Enterprise or Google
 * Cloud profile back to `"oauth-personal"` also sends `"oauth-personal"` so the
 * host resets the stored method.
 */
export function antigravityMethodForStartRequest(input: {
  readonly chooserSupported: boolean;
  readonly selectedMethod: AntigravityLoginMethod;
  readonly previousProfile: ProviderProfile | null;
}): AntigravityLoginMethod | null {
  if (!input.chooserSupported) return null;
  if (input.selectedMethod !== "oauth-personal") return input.selectedMethod;
  const previous = initialAntigravitySignInMethodFromProfile(
    input.previousProfile,
  );
  return previous === "oauth-personal" ? null : "oauth-personal";
}
