import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  ANTIGRAVITY_LOGIN_METHODS,
  PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR,
  type AntigravityLoginMethod,
  type ProviderCliState,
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
 * - only when the host reports a CLI `agy` (`state.antigravityCli !== null`),
 * - only when the host negotiates `providers.startLogin@1.8` or newer.
 *
 * An older host answers `providers.list` without `antigravityCli` and
 * negotiates a lower start line, so it keeps today's sign-in.
 */
export function supportsAntigravitySignInMethodChooser(input: {
  readonly providerId: ProviderId;
  readonly antigravityCli: ProviderCliState["antigravityCli"];
  readonly loginVersion: SchemaVersion | null;
  readonly isManagedProfile: boolean;
}): boolean {
  return (
    input.providerId === "antigravity" &&
    input.isManagedProfile &&
    (input.antigravityCli ?? null) !== null &&
    input.loginVersion?.major === 1 &&
    input.loginVersion.minor >= PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR
  );
}

export function initialAntigravitySignInMethodFromProfile(
  profile: ProviderProfile | null,
): AntigravityLoginMethod {
  const stored = profile?.antigravityAuthMethod ?? null;
  if (stored !== null && isAntigravityLoginMethod(stored)) {
    return stored;
  }
  return "oauth-personal";
}

/**
 * Computes the `antigravityMethod` field sent on `providers.startLogin`.
 *
 * When the chooser is active, every explicit choice - including `"Google
 * account"` (`"oauth-personal"`) - is sent verbatim so an Enterprise or Google
 * Cloud profile re-authenticated as a Google account never falls back to its
 * previous stored method. When the chooser is inactive, `null` is sent.
 */
export function antigravityMethodForStartRequest(input: {
  readonly chooserSupported: boolean;
  readonly selectedMethod: AntigravityLoginMethod;
}): AntigravityLoginMethod | null {
  if (!input.chooserSupported) return null;
  return input.selectedMethod;
}
