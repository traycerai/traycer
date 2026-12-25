import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useEffect, useMemo, useState } from "react";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { providerRateLimitQueryOptions } from "@/hooks/host/provider-rate-limit-query-options";
import type { HostRequestSpec } from "@/hooks/host/use-host-queries";
import { useHostQueriesWithResponseMap } from "@/hooks/host/use-host-queries";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { PASSIVE_PROVIDER_RATE_LIMIT_OPTIONS } from "@/hooks/rate-limits/use-configured-rate-limit-providers";
import { useRunTargetHost } from "@/hooks/rate-limits/use-run-target-host";
import type { HostRpcRegistry } from "@/lib/host";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import {
  isRateLimitCapableProvider,
  isRateLimitProfileFetchEligible,
  rateLimitFetchLane,
  resolveRateLimitFetchEligibility,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import { fetchProviderRateLimits } from "@/lib/rate-limits/provider-rate-limit-fetch";
import { refetchProvidersListAfterRefresh } from "@/lib/rate-limits/refetch-providers-list-after-refresh";
import {
  mapResponseToProviderRateLimitEnvelope,
  type ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";
import {
  deriveProfileUsageDetailState,
  deriveProfileUsageRefreshStatus,
  type ProfileUsageComparisonEntry,
} from "@/lib/rate-limits/profile-usage-comparison-state";

export interface UseProfileUsageComparisonArgs {
  /** The host that will execute the next run - a tab's lifetime-bound host
   *  id, or `null` for the app-wide default host. Never substitute the
   *  default host for an unreachable/non-ready tab host here; pass the real
   *  tab host id and let `isReady` reflect the unreachable state instead. */
  readonly runTargetHostId: string | null;
  readonly providerId: ProviderId;
  /** The selectable profiles for `providerId` on the target host - the same
   *  set the profile dropdown renders. Every profile gets a comparison
   *  entry; only rate-limit-capable providers (`isRateLimitCapableProvider`)
   *  mount cache observers, so a non-capable provider's profiles all resolve
   *  from their host summary alone (`never-checked`/`semantic-only`). */
  readonly profiles: ReadonlyArray<ProviderProfile>;
}

export interface ProfileUsageComparison {
  readonly hostId: string | null;
  readonly isReady: boolean;
  /** Keyed by `profileCommitId(profile)` - `null` for the ambient profile. */
  readonly entries: ReadonlyMap<string | null, ProfileUsageComparisonEntry>;
}

const EMPTY_RATE_LIMIT_REQUESTS: ReadonlyArray<
  HostRequestSpec<HostRpcRegistry, "host.getRateLimitUsage">
> = [];

/**
 * Combines a target host's cache-only rate-limit envelopes with each
 * profile's cheap host summary (`rateLimitStatus`, `usageUpdatedAt`) into
 * the stable per-profile comparison-state contract for the picker, and exposes
 * one explicit refresh per profile.
 *
 * Cache-only observation: every envelope query mounts with
 * `PASSIVE_PROVIDER_RATE_LIMIT_OPTIONS` (`enabled: false`), so calling this
 * hook - on picker mount, hover, focus, or row change - never itself
 * initiates a `host.getRateLimitUsage` request. It only reflects whatever
 * another actor (the app-shell poll, a refresh or `ensureFresh` from this same
 * hook, another mounted observer of the same host, or another computer signed
 * in to the same account - `shareAccountUsage`) has already written into that
 * exact `(host, provider, profile)` cache key.
 *
 * Explicit refresh addresses exactly one `(host, provider, profile)`: the
 * `ephemeralProcess` lane (codex, claude-code, grok) calls
 * `fetchProviderRateLimits` with `target.fetchScope` - the tab's pinned host,
 * never the default-host-bound `useProviderRateLimitFetchScope` - so a
 * refresh from a tab-scoped picker reads and writes the host that tab runs
 * on; the `httpFetch` lane refetches the profile's passive query directly.
 * Refresh is independent of profile selection and
 * picker/menu open state - each entry's `refresh` is a plain function a
 * caller invokes for whichever profile it is previewing.
 */
export function useProfileUsageComparison({
  runTargetHostId,
  providerId,
  profiles,
}: UseProfileUsageComparisonArgs): ProfileUsageComparison {
  const target = useRunTargetHost(runTargetHostId);
  const version = useHostNegotiatedMethodVersion(
    target.client,
    "host.getRateLimitUsage",
  );
  const usageAllowed =
    providerId !== "antigravity" || supportsAntigravityUsage(version);
  const providersQuery = useProvidersListForClient(target.client, {
    enabled: target.isReady,
    subscribed: true,
  });
  const rateLimitProviderId: RateLimitProviderId | null =
    isRateLimitCapableProvider(providerId) ? providerId : null;
  const lane =
    rateLimitProviderId === null
      ? null
      : rateLimitFetchLane(rateLimitProviderId);
  const fetchEligibility = useMemo(() => {
    const provider = providersQuery.data?.providers.find(
      (candidate) => candidate.providerId === providerId,
    );
    return provider === undefined
      ? null
      : resolveRateLimitFetchEligibility(provider);
  }, [providerId, providersQuery.data]);

  // Re-derived on a coarse interval (not read via `Date.now()` inline during
  // render, which the render-purity rule forbids) so a long-open picker's
  // fresh/stale classification keeps advancing rather than staying pinned to
  // this hook's mount time. Mirrors `useTrayEpicsSource`'s `nowMs` pattern.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    return startVisibleInterval({
      tick: () => setNow(Date.now()),
      intervalMs: 60_000,
      fireOnShow: true,
    });
  }, []);

  const requests = useMemo(() => {
    if (rateLimitProviderId === null) return EMPTY_RATE_LIMIT_REQUESTS;
    return profiles.map((profile) => {
      const { method, params } = providerRateLimitQueryOptions(
        rateLimitProviderId,
        profileCommitId(profile),
        false,
      );
      return { method, params };
    });
  }, [profiles, rateLimitProviderId]);

  const cacheQueries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "host.getRateLimitUsage",
    ProviderRateLimitEnvelope
  >({
    client: target.client,
    cacheKeyIdentity: undefined,
    requests,
    options: PASSIVE_PROVIDER_RATE_LIMIT_OPTIONS,
    mapResponse: mapResponseToProviderRateLimitEnvelope,
  });

  const entries = useMemo(() => {
    const map = new Map<string | null, ProfileUsageComparisonEntry>();
    if (!usageAllowed) return map;
    profiles.forEach((profile, index) => {
      const profileId = profileCommitId(profile);
      const query =
        rateLimitProviderId === null ? undefined : cacheQueries[index];
      const detail = deriveProfileUsageDetailState(
        query?.data,
        {
          rateLimitStatus: profile.rateLimitStatus,
          usageUpdatedAt: profile.usageUpdatedAt,
        },
        query?.isError === true ? query.errorUpdatedAt : null,
        now,
      );
      const refreshStatus = deriveProfileUsageRefreshStatus({
        isFetchingThisProfile: query?.isFetching ?? false,
      });
      const fetchEligible =
        fetchEligibility !== null &&
        isRateLimitProfileFetchEligible(fetchEligibility, profile);
      const runFetch = async (force: boolean): Promise<void> => {
        if (rateLimitProviderId === null || lane === null || !fetchEligible) {
          return;
        }
        if (lane === "ephemeralProcess") {
          await fetchProviderRateLimits(
            target.fetchScope,
            {
              providerId: rateLimitProviderId,
              accountContext: DEFAULT_ACCOUNT_CONTEXT,
              profileId,
            },
            { force },
          );
          return;
        }
        if (query === undefined) return;
        await query.refetch();
      };
      const refresh = async (): Promise<void> => {
        if (rateLimitProviderId === null || lane === null || !fetchEligible) {
          return;
        }
        await refetchProvidersListAfterRefresh(target.fetchScope, [
          runFetch(true),
        ]);
      };
      // Automatic callers only: `force: false` skips a still-fresh cache entry
      // here and lets the host answer from its gauge inside its floors -
      // including the long floor it keeps after a Claude `usage_fetch_failed`
      // - so this can never re-trip a tripped server-side limit the way a
      // forced refresh loop could. (The httpFetch lane's refetch is a cheap
      // direct HTTP call either way.)
      const ensureFresh = (): Promise<void> => runFetch(false);
      map.set(profileId, {
        profileId,
        providerId,
        detail,
        fetchEligible,
        refreshStatus,
        refresh,
        ensureFresh,
      });
    });
    return map;
  }, [
    cacheQueries,
    fetchEligibility,
    lane,
    now,
    profiles,
    providerId,
    rateLimitProviderId,
    target.fetchScope,
    usageAllowed,
  ]);

  return { hostId: target.hostId, isReady: target.isReady, entries };
}
