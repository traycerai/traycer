import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import {
  assessProfileRateLimit,
  effectiveProfileRateLimitSeverity,
  matchingRateLimitScopes,
  rateLimitSeverityTier,
  type ProfileRateLimitSeverity,
} from "@/lib/rate-limits/rate-limit-scope-match";
import type { ModelForProfile } from "./model-routes";

export interface RateLimitWarning {
  /** A dismissal lasts until any part of the situation changes. */
  readonly key: string;
  readonly severity: ProfileRateLimitSeverity;
  /** The model families the limit covers. Empty when it covers them all. */
  readonly families: readonly string[];
  readonly current: ProviderProfile;
  readonly choices: readonly {
    readonly profile: ProviderProfile;
    readonly profileId: string | null;
    readonly selectable: boolean;
    /** Known to have more left than the current account. */
    readonly better: boolean;
  }[];
  /** The account to read once when none is known to be better, or null. */
  readonly unread: ProviderProfile | null;
}

export function warningFor(
  profiles: readonly ProviderProfile[],
  profileId: string | null,
  modelFor: ModelForProfile,
): RateLimitWarning | null {
  if (profiles.length < 2) return null;
  const current = profiles.find(
    (profile) => profileCommitId(profile) === profileId,
  );
  if (current === undefined) return null;
  const severity = effectiveProfileRateLimitSeverity(
    current,
    modelFor(current),
  );
  if (severity === null) return null;
  const choices = profiles
    .filter((profile) => profile.profileId !== current.profileId)
    .map((profile) => {
      const found = assessProfileRateLimit(profile, modelFor(profile));
      const lighter =
        found.known &&
        rateLimitSeverityTier(found.severity) < rateLimitSeverityTier(severity);
      const selectable =
        profile.enabled &&
        profile.auth.status === "authenticated" &&
        (!found.known || lighter);
      return {
        profile,
        profileId: profileCommitId(profile),
        selectable,
        better: selectable && lighter,
        known: found.known,
      };
    });
  const scopes = matchingRateLimitScopes(current, modelFor(current));
  const families =
    scopes?.length && scopes.every((scope) => scope.family !== null)
      ? [
          ...new Set(
            scopes
              .filter((scope) => scope.severity === severity)
              .flatMap((scope) => scope.family ?? []),
          ),
        ]
      : [];
  return {
    key: JSON.stringify([
      current.profileId,
      severity,
      scopes?.map((scope) => [scope.family, scope.severity].join(" ")).sort() ??
        null,
      choices
        .map((choice) => [choice.profile.profileId, choice.better].join(" "))
        .sort(),
    ]),
    severity,
    families,
    current,
    choices,
    unread: choices.some(({ better }) => better)
      ? null
      : (choices.find(({ selectable, known }) => selectable && !known)
          ?.profile ?? null),
  };
}
