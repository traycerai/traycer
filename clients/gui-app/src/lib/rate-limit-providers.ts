import type {
  ProviderAuthStatus,
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  rateLimitCapableProviderIdSchema,
  type RateLimitCapableProviderId,
} from "@traycer/protocol/host/rate-limit";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";

export type RateLimitProviderId = RateLimitCapableProviderId;

type ProviderUsageState = ProviderCliState &
  Pick<ProvidersListResponse["providers"][number], "localSignIn">;

/**
 * Cheap HTTP reads let observers fetch on a fixed cadence. Observers never
 * fetch CLI probes directly. fetchProviderRateLimits tells the host when a
 * read is forced so it can answer automatic reads from its gauge and bound
 * concurrent probes per provider.
 */
export type RateLimitFetchLane = "httpFetch" | "ephemeralProcess";

/**
 * Credential eligibility is scoped to the target that owns the credential:
 * terminal/ambient usage reads depend on the provider's ambient auth summary,
 * while managed profiles own and report their own credentials.
 */
export interface RateLimitFetchEligibility {
  readonly ambient: boolean;
  readonly managedProfiles: boolean;
}

/**
 * Shared "how fresh is fresh enough" floor for provider rate-limit reads: the
 * `staleTime` on the provider rate-limit query, the minimum spacing the
 * turn-completion refresh hook enforces, and the freshness check
 * `fetchProviderRateLimits` applies to automatic triggers. Unlike the aperture
 * read (a cheap cloud call), an `ephemeralProcess` pull spawns a real CLI
 * subprocess, so a burst of triggers (a queued run finishing, an interval tick
 * landing next to a turn completion) must not each spawn their own.
 *
 * Homed here - alongside the lane classifier it is conceptually paired with -
 * rather than in the turn-completion hook, so the fetch module, the query
 * options, and that hook can all read it without an import cycle.
 */
export const PROVIDER_RATE_LIMITS_STALE_TIME_MS = 5 * 60 * 1000;

export function isRateLimitCapableProvider(
  providerId: unknown,
): providerId is RateLimitProviderId {
  const parsed = rateLimitCapableProviderIdSchema.safeParse(providerId);
  return parsed.success;
}

/** Keep query cadence, turn refresh and interval polling in agreement. */
export function rateLimitFetchLane(
  providerId: RateLimitProviderId,
): RateLimitFetchLane {
  switch (providerId) {
    case "openrouter":
    case "kilocode":
    case "huggingface":
    case "opencode":
    case "cursor":
    case "kimi":
      return "httpFetch";
    case "codex":
    case "claude-code":
    case "grok":
    case "antigravity":
      // Grok reads usage over the vendored CLI's own `_x.ai/billing` ACP
      // extension (a subprocess RPC, so Traycer never touches the grok OAuth
      // token) - an ephemeral spawn like codex/claude-code, despite grok's
      // credit-shaped payload resembling the httpFetch providers'.
      return "ephemeralProcess";
  }
}

/**
 * Availability gates all targets. Check authPending only for ambient reads
 * with no ambient profile. Aggregate auth can still be pending for a
 * settled sibling.
 * Configured credentials qualify because the usage pull verifies them.
 */
function isRateLimitProviderAvailableForUsage(
  state: ProviderCliState,
): boolean {
  return state.enabled && !state.availabilityPending;
}

export function hasUsableCredential(status: ProviderAuthStatus): boolean {
  return status === "authenticated" || status === "configured";
}

function hasUsableProfileCredential(profile: ProviderProfile): boolean {
  if (profile.readability?.kind === "unreadable") return false;
  if (profile.presence?.kind === "revoking") return false;
  return hasUsableCredential(profile.auth.status);
}

function ambientFetchEligible(state: ProviderUsageState): boolean {
  if (
    state.localSignIn?.status === "disabled" ||
    !isRateLimitProviderAvailableForUsage(state)
  )
    return false;
  if (isProviderAmbientSignedOut(state)) return false;
  const ambientProfile = state.profiles.find(
    (profile) => profile.kind === "ambient",
  );
  if (ambientProfile !== undefined) {
    return ambientProfile.enabled && hasUsableProfileCredential(ambientProfile);
  }
  if (state.authPending) return false;
  return hasUsableCredential(state.auth.status);
}

export function resolveRateLimitFetchEligibility(
  state: ProviderUsageState,
): RateLimitFetchEligibility {
  const managedProfiles = isRateLimitProviderAvailableForUsage(state);
  return {
    managedProfiles,
    ambient: ambientFetchEligible(state),
  };
}

/**
 * Whether a profile can perform its own usage read under the provider's
 * settled availability state. Managed profiles deliberately do not inherit
 * terminal/ambient sign-out: they authenticate independently.
 */
export function isRateLimitProfileFetchEligible(
  eligibility: RateLimitFetchEligibility,
  profile: ProviderProfile,
): boolean {
  return (
    profile.enabled &&
    (profile.kind === "ambient"
      ? eligibility.ambient
      : eligibility.managedProfiles) &&
    hasUsableProfileCredential(profile)
  );
}

/** Backward-compatible ambient/legacy alias for the app-shell poll. */
export function isRateLimitProviderConfigured(
  state: ProviderUsageState,
): boolean {
  return resolveRateLimitFetchEligibility(state).ambient;
}
