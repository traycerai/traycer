import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import {
  isProfileEnabled,
  type ProviderAuthStatus,
  type ProviderMutationCliStateV21,
  type ProviderLocalSignIn,
  type ProviderProfileKind,
} from "@traycer/protocol/host/provider-schemas";

/**
 * Listing and mutation callers share the same sign-out check. `localSignIn`
 * takes precedence. Without it, the ambient row can confirm sign-out while the
 * summary still lags.
 *
 * Both shapes that carry an ambient verdict satisfy this: `ProviderCliState`
 * (a `providers.list` row) and `ProviderMutationCliStateV21` (what a mutation
 * response - `awaitLogin` included - hands back). They are not related by
 * assignability in either direction, but they share `PROVIDER_AUTH_SCHEMA_V20`
 * for `auth` and build `profiles` from the same `providerProfileShapeV70`, so
 * the sources this reconciles are byte-identical across the two.
 */
type AmbientAuthSources = {
  readonly localSignIn?: ProviderLocalSignIn | undefined;
  readonly auth: { readonly status: ProviderAuthStatus };
  readonly profiles: readonly {
    readonly kind: ProviderProfileKind;
    readonly auth: { readonly status: ProviderAuthStatus };
  }[];
};

/**
 * The terminal/ambient account's effective sign-in verdict for a provider,
 * reconciling the two places that reflect the SAME underlying login: the
 * provider-level probe (`state.auth`, the historical pre-profiles ambient
 * signal) and the ambient profile row (`profiles[].kind === "ambient"`).
 *
 * They can transiently disagree. The host's auth poison + the probe-less
 * `providers.list` path stamp a *definitive* `unauthenticated` on the ambient
 * profile row the instant a credential failure is detected, while the
 * provider-level summary can still be lagging at a non-definitive status
 * (`unavailable`/`unknown`) before it converges.
 *
 * The model picker and send gate share `isProviderAmbientSignedOut` for
 * the ambient/terminal account only: a healthy selected MANAGED profile is
 * judged by its own row's status, never blocked just because ambient is signed
 * out (the send gate applies this predicate solely on its `profileId === null`
 * branch).
 */
function ambientProfileAuthStatus(
  provider: AmbientAuthSources,
): ProviderAuthStatus | null {
  return (
    provider.profiles.find((profile) => profile.kind === "ambient")?.auth
      .status ?? null
  );
}

/**
 * Without local sign-in state, either source can confirm sign-out with
 * `unauthenticated`. Transient read errors alone leave it unconfirmed.
 */
export function isProviderAmbientSignedOut(
  provider: AmbientAuthSources,
): boolean {
  if (provider.localSignIn !== undefined)
    return provider.localSignIn.status === "signed-out";
  return (
    provider.auth.status === "unauthenticated" ||
    ambientProfileAuthStatus(provider) === "unauthenticated"
  );
}

/**
 * The same definitive signed-out verdict, read from a HARNESS CATALOG ROW
 * (`agent.gui.listHarnesses@7.1`'s `authStatus`) instead of a
 * `providers.list` state.
 *
 * Reading the catalog row directly avoids stale sign-in state while a
 * separate `providers.list` request waits to refresh.
 *
 * DEFINITIVE ONLY, exactly like {@link isProviderAmbientSignedOut}:
 * `unknown`/`unavailable` are read errors and fail OPEN. This is not a style
 * choice - `railHarnessVisible` ORs the degraded predicate into VISIBILITY, so
 * widening this to non-definitive states would keep a sticky-enabled provider
 * with no CLI installed permanently in the rail as a tab that can never run.
 *
 * `undefined` (a host below 7.1) is not a verdict either. Callers that have a
 * `providers.list`-derived set fall back to it; callers that don't (the
 * palette) simply behave as they did before the field existed.
 */
export function isHarnessRowSignedOut(harness: GuiHarnessOption): boolean {
  return harness.authStatus === "unauthenticated";
}

/**
 * `authenticated` / `unauthenticated` are ANSWERS; `unknown` / `unavailable`
 * / `configured` are the absence of one. Every caller that has to distinguish
 * "the probe said no" from "the probe has not said anything yet" asks through
 * here.
 */
export function isDefinitiveProviderAuthStatus(
  status: ProviderAuthStatus,
): boolean {
  return status === "authenticated" || status === "unauthenticated";
}

/**
 * The `providers.awaitLogin` window in which the ambient verdict is NOT yet
 * settled, and so must not be read as a failed sign-in.
 *
 * The host's login runner evicts the ambient auth cache when the login child
 * closes, and assembles the response's `state` from a NON-BLOCKING re-probe
 * (older hosts always; any host when a background probe is still running), so
 * a fresh, successful login can settle the long-poll while its own verdict is
 * still in flight. `authPending` is the host saying exactly that. Callers wait
 * it out with a bounded re-poll rather than concluding anything - re-awaiting
 * is cheap, since with no login job in flight the host resolves immediately
 * with a re-probed state.
 *
 * Settings, onboarding and CLI profile login share this pending check. The CLI
 * also checks for a definitive ambient verdict before retrying.
 */
export function isAmbientAuthVerdictPending(
  state: ProviderMutationCliStateV21,
): boolean {
  return (
    state.authPending && !isDefinitiveProviderAuthStatus(state.auth.status)
  );
}

/**
 * Budget for the bounded re-poll of the window above: a few short re-polls let
 * a background probe land instead of misreporting a successful sign-in as a
 * failure. Definitive verdicts are never re-polled, so this only ever bounds
 * the unsettled case.
 *
 * Settings, onboarding and CLI profile login share this limit so the
 * same sign-in gets the same number of retries in each flow.
 */
export const AMBIENT_AUTH_PENDING_REPOLL_CAP = 3;
// Exported so tests can drive the re-poll deterministically with fake timers
// instead of hardcoding a duplicate magic number that could silently drift
// from this value.
export const AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS = 2_000;

/**
 * Without local sign-in state, either fallback source can confirm a
 * reconnect unless the other reports `unauthenticated`. This lets
 * onboarding enable a provider when the ambient row updates first,
 * while a stale positive summary cannot clear a confirmed sign-out.
 */
export function isProviderAmbientAuthenticated(
  provider: AmbientAuthSources,
): boolean {
  if (provider.localSignIn !== undefined)
    return provider.localSignIn.status === "signed-in";
  if (isProviderAmbientSignedOut(provider)) return false;
  return (
    provider.auth.status === "authenticated" ||
    ambientProfileAuthStatus(provider) === "authenticated"
  );
}

type DefaultAccountSources = {
  readonly localSignIn?: ProviderLocalSignIn | undefined;
  readonly auth: { readonly status: ProviderAuthStatus };
  readonly profiles: readonly {
    readonly profileId: string;
    readonly kind: ProviderProfileKind;
    readonly enabled?: boolean;
    readonly aliases?: readonly string[];
    readonly auth: { readonly status: ProviderAuthStatus };
  }[];
};

function isUsableNamedAccount(
  profile: DefaultAccountSources["profiles"][number],
): boolean {
  return (
    profile.kind === "managed" &&
    isProfileEnabled(profile) &&
    profile.auth.status === "authenticated"
  );
}

/** Resolve a remembered id on the target computer, including a folded alias. */
export function usableNamedProfileId(
  provider: Pick<DefaultAccountSources, "profiles">,
  profileId: string | null,
): string | null {
  if (profileId === null) return null;
  const matches = provider.profiles.filter(
    (profile) =>
      isUsableNamedAccount(profile) &&
      (profile.profileId === profileId || profile.aliases?.includes(profileId)),
  );
  return matches.length === 1 ? matches[0].profileId : null;
}

export function firstUsableNamedProfileId(
  provider: DefaultAccountSources,
): string | null {
  return provider.profiles.find(isUsableNamedAccount)?.profileId ?? null;
}

/** A new agent's automatic account, in the order of the target's profile list. */
export function defaultProfileForSignedOutTerminal(
  provider: DefaultAccountSources,
  rememberedProfileId: string | null,
): string | null {
  if (!isProviderAmbientSignedOut(provider)) return null;
  return (
    usableNamedProfileId(provider, rememberedProfileId) ??
    firstUsableNamedProfileId(provider)
  );
}

/** The catalog may have observed sign-out before the local account row. */
export function signedOutTerminalBesideSignedInProfile({
  profiles,
  ambientSignedOut,
}: {
  readonly profiles: DefaultAccountSources["profiles"];
  readonly ambientSignedOut: boolean;
}): boolean {
  return (
    (ambientSignedOut ||
      isProviderAmbientSignedOut({ auth: { status: "unknown" }, profiles })) &&
    profiles.some(isUsableNamedAccount)
  );
}
