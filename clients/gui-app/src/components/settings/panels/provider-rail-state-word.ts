import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";

/**
 * The first match wins. `off`, managed profile count, `key` and `signed out`
 * take precedence in that order over these terminal login states.
 * - `local sign-in`: the terminal login is signed in, which works on this
 *   computer only. A login the tool reports as `configured` (Codex's saved
 *   login, which it does not check until a run) counts, as the Profiles
 *   card's local sign-in row reads it. Not for Traycer, whose sign-in is the
 *   person's account.
 * - `not checked`: a terminal login probe settled without a verdict.
 *   Leave the subtitle blank while it runs if no earlier state applies.
 */
export function providerRailStateWord(state: ProviderCliState): string | null {
  if (!state.enabled) return "off";
  const managed = state.profiles.filter(
    (profile) => profile.kind === "managed",
  ).length;
  if (managed === 1) return "1 profile";
  if (managed > 1) return `${managed} profiles`;
  if (state.apiKey.configured) return "key";
  if (isProviderAmbientSignedOut(state)) return "signed out";
  if (
    state.providerId !== "traycer" &&
    (isProviderAmbientAuthenticated(state) || ambientLoginConfigured(state))
  ) {
    return "local sign-in";
  }
  // Pending stays `null`, never a guess: a still-running probe is not a
  // failed one, and a surface that wants to say "checking" while it waits
  // reads `authPending` itself. `loginCapability` is null for a provider
  // with no terminal login to probe at all (an API-key-only provider, or
  // Traycer's own account) - the host emits an ambient profile row for every
  // provider regardless, so that row alone is not the right gate.
  if (state.loginCapability !== null && !state.authPending) {
    return "not checked";
  }
  return null;
}

/** Shared with the Profiles card's local sign-in row, which reads the same two sources. */
export function ambientLoginConfigured(state: ProviderCliState): boolean {
  return (
    state.auth.status === "configured" ||
    state.profiles.some(
      (profile) =>
        profile.kind === "ambient" && profile.auth.status === "configured",
    )
  );
}
