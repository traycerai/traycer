import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";

/**
 * Whether a coding agent can run on the computer that serves this window: an
 * account signed in on it, its own sign-in included, or an API key stored for
 * one.
 */
export function providerSetUp(providers: readonly ProviderCliState[]): boolean {
  return providers.some(
    (provider) =>
      (provider.apiKey.configured && provider.apiKey.source === "stored") ||
      provider.profiles.some(
        (profile) => profile.auth.status === "authenticated",
      ),
  );
}
