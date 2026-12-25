import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SpendScopeKey } from "@traycer/protocol/host/provider-credential-home-schemas";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import {
  hasUsableProfileCredential,
  isRateLimitCapableProvider,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import { profileObservations } from "@/lib/rate-limits/profile-observation-store";
import {
  isTransientUnavailableReason,
  usageReadingTakenAt,
  type ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";

/**
 * A usage limit belongs to an account, while each computer signed in to that
 * account reads it on its own. Gives every computer's entry for an account in
 * `list` the newest reading any of them took, so an account shows one number
 * whichever computer a surface looks at.
 *
 * Runs when a computer's list arrives, not when a reading does, because the
 * list settles two things about the readings before it: which account each
 * sign-in belongs to by now, and when each reading was really taken.
 */
export function shareAccountUsage(
  queryClient: QueryClient,
  hostId: string,
  list: ProvidersListResponse,
): void {
  for (const { providerId, profiles } of list.providers) {
    if (!isRateLimitCapableProvider(providerId)) continue;
    for (const profile of profiles) {
      const account = signedInAccount(profile);
      if (account === null) continue;
      dateOwnReading(
        queryClient,
        usageKey(hostId, providerId, profile),
        profile.usageUpdatedAt,
      );
      shareNewestReading(
        queryClient,
        accountEntries(queryClient, providerId, account),
      );
    }
  }
}

/**
 * A computer can answer with a reading it took long before, such as the last
 * good one while the provider refuses it a new one. Dated by its arrival, that
 * reading would replace newer ones from other computers.
 */
function dateOwnReading(
  queryClient: QueryClient,
  key: QueryKey,
  usageUpdatedAt: number | null,
): void {
  const held = queryClient.getQueryState<ProviderRateLimitEnvelope>(key);
  const takenAt = usageReadingTakenAt(held?.data, usageUpdatedAt);
  if (held?.data === undefined || takenAt === held.data.lastGoodAt) return;
  queryClient.setQueryData<ProviderRateLimitEnvelope>(
    key,
    { ...held.data, lastGoodAt: takenAt },
    { updatedAt: held.dataUpdatedAt },
  );
}

interface AccountEntry {
  readonly key: QueryKey;
  readonly held: ProviderRateLimitEnvelope | undefined;
  /** When this computer itself last answered; 0 when it never has. */
  readonly answeredAt: number;
  /** Whether this computer's list has arrived since it last answered. */
  readonly settled: boolean;
}

function accountEntries(
  queryClient: QueryClient,
  providerId: RateLimitProviderId,
  account: SpendScopeKey,
): ReadonlyArray<AccountEntry> {
  return [...profileObservations(queryClient)].flatMap(([hostId, list]) => {
    const listedAt =
      queryClient.getQueryState(providersListQueryKey(hostId))?.dataUpdatedAt ??
      0;
    const profiles =
      list.providers.find((provider) => provider.providerId === providerId)
        ?.profiles ?? [];
    return profiles.flatMap((profile) => {
      const candidate = signedInAccount(profile);
      if (candidate === null || !spendScopeKeysEqual(candidate, account))
        return [];
      const key = usageKey(hostId, providerId, profile);
      const state = queryClient.getQueryState<ProviderRateLimitEnvelope>(key);
      const answeredAt = state?.dataUpdatedAt ?? 0;
      return [
        { key, held: state?.data, answeredAt, settled: listedAt >= answeredAt },
      ];
    });
  });
}

function shareNewestReading(
  queryClient: QueryClient,
  entries: ReadonlyArray<AccountEntry>,
): void {
  const newest = entries.reduce<ProviderRateLimitEnvelope | undefined>(
    (found, { held, settled }) =>
      settled && readingAt(held) > readingAt(found) ? held : found,
    undefined,
  );
  if (newest === undefined) return;
  for (const { key, held, answeredAt } of entries) {
    if (refusesToRead(held) || readingAt(held) >= readingAt(newest)) continue;
    queryClient.setQueryData<ProviderRateLimitEnvelope>(
      key,
      { ...newest, latest: newest.lastGood, fromAnotherComputer: true },
      // The computer is still asked on its own schedule, because its answer
      // also sets the limit status it reports, which the switch prompt reads.
      { updatedAt: answeredAt },
    );
  }
}

function readingAt(held: ProviderRateLimitEnvelope | undefined): number {
  return held?.lastGoodAt ?? 0;
}

/**
 * Whether a computer gave its own lasting reason the account cannot be read
 * there. No other computer's reading replaces it: it is what offers the way to
 * fix it, such as signing in.
 */
function refusesToRead(held: ProviderRateLimitEnvelope | undefined): boolean {
  const latest = held?.latest ?? null;
  return (
    latest !== null &&
    !latest.available &&
    !isTransientUnavailableReason(latest.reason)
  );
}

function signedInAccount(profile: ProviderProfile): SpendScopeKey | null {
  // The sign-in stored on the computer is not the account its row names.
  if (profile.credentialHome?.materialMatchesBinding === "no") return null;
  const identity = profile.credentialIdentity;
  return identity?.kind === "spend-scoped" &&
    hasUsableProfileCredential(profile)
    ? identity.spendScopeKey
    : null;
}

function usageKey(
  hostId: string,
  providerId: RateLimitProviderId,
  profile: ProviderProfile,
) {
  return hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
    hostId,
    "host.getRateLimitUsage",
    {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId,
      profileId: profileCommitId(profile),
    },
  );
}
