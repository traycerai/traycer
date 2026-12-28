import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { isProviderAmbientAuthenticated } from "@/lib/providers/provider-ambient-auth";

/**
 * Whether a coding agent can run on the computer that serves this window: an
 * account signed in on it, its own sign-in included, or an API key stored for
 * one. Traycer's own row does not count: its sign-in is the person's account.
 */
export function providerSetUp(providers: readonly ProviderCliState[]): boolean {
  return providers.some(
    (provider) =>
      (provider.apiKey.configured && provider.apiKey.source === "stored") ||
      (provider.providerId !== "traycer" &&
        isProviderAmbientAuthenticated(provider)) ||
      provider.profiles.some(
        (profile) =>
          profile.kind === "managed" && profile.auth.status === "authenticated",
      ),
  );
}
