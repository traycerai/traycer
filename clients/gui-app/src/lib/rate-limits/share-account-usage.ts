import type { QueryClient } from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SpendScopeKey } from "@traycer/protocol/host/provider-credential-home-schemas";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { hostQueryKeys } from "@/lib/query-keys";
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
 * account reads it on its own. Passes the readings of the computer that just
 * sent `list` on to every other entry of the same account that holds an older
 * one, so an account shows one number whichever computer a surface looks at.
 *
 * Runs when a computer's list arrives, not when a reading does: a sign-in can
 * have moved to another account since the last list, and its reading must not
 * reach the account it left. Every reading refetches the lists
 * (`convergeProvidersList`), so the two arrive together.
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
      const reading = queryClient.getQueryData<ProviderRateLimitEnvelope>(
        usageKey(hostId, providerId, profile),
      );
      const takenAt = usageReadingTakenAt(reading, profile.usageUpdatedAt);
      if (reading === undefined || takenAt === null) continue;
      shareReading(queryClient, providerId, account, {
        ...reading,
        latest: reading.lastGood,
        lastGoodAt: takenAt,
        fromAnotherComputer: true,
      });
    }
  }
}

function shareReading(
  queryClient: QueryClient,
  providerId: RateLimitProviderId,
  account: SpendScopeKey,
  reading: ProviderRateLimitEnvelope & { readonly lastGoodAt: number },
): void {
  for (const [hostId, list] of profileObservations(queryClient)) {
    const provider = list.providers.find(
      (candidate) => candidate.providerId === providerId,
    );
    for (const profile of provider?.profiles ?? []) {
      const candidate = signedInAccount(profile);
      if (candidate === null || !spendScopeKeysEqual(candidate, account))
        continue;
      const key = usageKey(hostId, providerId, profile);
      const held = queryClient.getQueryState<ProviderRateLimitEnvelope>(key);
      if (refusesToRead(held?.data)) continue;
      // By its arrival, not by this computer's list row: that list can still
      // be the one from before the reading, and would date it too early.
      if ((held?.data?.lastGoodAt ?? 0) >= reading.lastGoodAt) continue;
      queryClient.setQueryData<ProviderRateLimitEnvelope>(
        key,
        reading,
        // The time this computer itself last answered. It is still asked on
        // its own schedule, because its answer also sets the limit status it
        // reports, which the switch prompt reads.
        { updatedAt: held?.dataUpdatedAt ?? 0 },
      );
    }
  }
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
