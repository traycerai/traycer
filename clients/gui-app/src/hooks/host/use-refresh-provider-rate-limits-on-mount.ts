import { useEffect } from "react";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import {
  PROVIDER_RATE_LIMITS_STALE_TIME_MS,
  rateLimitFetchLane,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import { useProviderRateLimitFetchScope } from "@/hooks/rate-limits/use-provider-rate-limit-fetch-scope";
import { fetchProviderRateLimits } from "@/lib/rate-limits/provider-rate-limit-fetch";

/**
 * On mount (and whenever `providerId` changes), fetches when no reading is
 * cached, when the host's own reading (`usageUpdatedAt`) is at least one
 * freshness window old, or when the host has read the account since the cached
 * reading was taken: a turn on that host updates its reading and not this
 * renderer's. A cached reading at least as new as the host's fresh one no-ops.
 * This matters for managed profiles: the app-shell interval cannot assume
 * every one is already represented in this renderer's query cache.
 *
 * This exists because `providerRateLimitQueryOptions` deliberately sets
 * `refetchOnMount: false` for the `ephemeralProcess` lane: TanStack's own
 * mount refetch would run the observer's `queryFn`, which sends no `force`,
 * and an absent `force` reads on the wire as forced - a real CLI probe on
 * every popover or Settings-card open. Routing the mount trigger through
 * `fetchProviderRateLimits` with `force: false` instead lets the host answer
 * from its gauge whenever its floors allow.
 *
 * `httpFetch` providers refetch their existing observer directly.
 */
export interface ProviderRateLimitsMountRefreshInput {
  readonly providerId: RateLimitProviderId;
  readonly profileId: string | null;
  readonly usageUpdatedAt: number | null;
  /** When the cached reading was taken; `null` when none is cached. */
  readonly cachedReadingAt: number | null;
  readonly fetchEligible: boolean;
  readonly refetch: (() => Promise<unknown>) | null;
}

export function useRefreshProviderRateLimitsOnMount({
  providerId,
  profileId,
  usageUpdatedAt,
  cachedReadingAt,
  fetchEligible,
  refetch,
}: ProviderRateLimitsMountRefreshInput): void {
  const fetchScope = useProviderRateLimitFetchScope();
  // A flag, not the time itself, so a reading that lands does not re-run the
  // effect and ask for the next one.
  const cachedReadingCurrent =
    cachedReadingAt !== null && cachedReadingAt >= (usageUpdatedAt ?? 0);
  useEffect(() => {
    if (!fetchEligible) return;
    const summaryFresh =
      usageUpdatedAt !== null &&
      Date.now() - usageUpdatedAt < PROVIDER_RATE_LIMITS_STALE_TIME_MS;
    if (summaryFresh && cachedReadingCurrent) return;
    if (rateLimitFetchLane(providerId) === "httpFetch") {
      if (refetch === null) return;
      void refetch();
      return;
    }
    void fetchProviderRateLimits(
      fetchScope,
      { providerId, accountContext: DEFAULT_ACCOUNT_CONTEXT, profileId },
      { force: false },
    );
  }, [
    fetchEligible,
    fetchScope,
    cachedReadingCurrent,
    profileId,
    providerId,
    refetch,
    usageUpdatedAt,
  ]);
}
