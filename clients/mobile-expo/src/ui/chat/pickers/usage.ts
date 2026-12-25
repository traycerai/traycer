import { queryOptions, skipToken, useQueries } from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { projectComparisonEntry } from "@/components/providers/profile-dropdown-usage";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import {
  isRateLimitCapableProvider,
  isRateLimitProfileFetchEligible,
  resolveRateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";
import {
  fetchProviderRateLimits,
  fetchProviderRateLimitsWave,
  type ProviderRateLimitFetchScope,
  type ProviderRateLimitFetchTarget,
} from "@/lib/rate-limits/provider-rate-limit-fetch";
import { deriveProfileUsageDetailState } from "@/lib/rate-limits/profile-usage-comparison-state";
import type {
  ProfileUsageProjection,
  ProfileUsageWindow,
} from "@/lib/rate-limits/profile-usage-projection";
import type { ProviderRateLimitEnvelope } from "@/lib/rate-limits/rate-limit-envelope";
import { refetchProvidersListAfterRefresh } from "@/lib/rate-limits/refetch-providers-list-after-refresh";
import {
  formatResetCountdown,
  formatResetDateTime,
  isFarReset,
  useSampledNow,
} from "@/lib/relative-time";
import { call, hostOf, type Remote } from "./catalog";
import { useProviders, type Run } from "./run";

export interface AccountUsage {
  readonly of: (profile: ProviderProfile) => ProfileUsageProjection | null;
  /** Reads every account again now, however fresh its numbers are. */
  readonly refresh: () => Promise<void>;
}

const NO_PROFILES: readonly ProviderProfile[] = [];
const NO_USAGE: ReadonlyMap<string | null, ProfileUsageProjection> = new Map();
const nothing = () => Promise.resolve();

/**
 * How much of its limits each account of a provider has used. Opening the list
 * reads the accounts whose numbers are old, one after another: some providers
 * start a process on the computer for each read.
 */
export function useAccountUsage(
  remote: Remote | null,
  provider: ProviderCliState | null,
): AccountUsage {
  const now = useSampledNow();
  const readable = readableProvider(remote, provider);
  const profiles =
    readable === null || provider === null ? NO_PROFILES : provider.profiles;
  const targets = useStableValue(
    useMemo(() => targetsOf(readable, provider), [provider, readable]),
    sameTargets,
  );
  const scope = useMemo(
    () => (remote === null ? null : scopeOf(remote)),
    [remote],
  );
  useEffect(() => {
    void fetchProviderRateLimitsWave(scope, targets).catch(() => undefined);
  }, [scope, targets]);

  const reads = useQueries(
    {
      queries: profiles.map((profile) =>
        queryOptions<ProviderRateLimitEnvelope>({
          queryKey: hostQueryKeys.method(
            hostOf(remote),
            "host.getRateLimitUsage",
            {
              accountContext: DEFAULT_ACCOUNT_CONTEXT,
              providerId: readable,
              profileId: profileCommitId(profile),
            },
          ),
          // Only the fetcher above asks, because only it says how old is fine.
          queryFn: skipToken,
          gcTime: Infinity,
        }),
      ),
      combine: readings,
    },
    queryClient,
  );
  const entries = useMemo(
    () =>
      readable === null
        ? NO_USAGE
        : new Map(
            profiles.map((profile, index) => {
              const profileId = profileCommitId(profile);
              const { usage, failedAt } = reads[index];
              const { projection } = projectComparisonEntry(
                {
                  profileId,
                  providerId: readable,
                  detail: deriveProfileUsageDetailState(
                    usage,
                    profile,
                    failedAt,
                    now,
                  ),
                  fetchEligible: false,
                  refreshStatus: "idle",
                  refresh: nothing,
                  ensureFresh: nothing,
                },
                now,
              );
              return [profileId, projection];
            }),
          ),
    [now, profiles, readable, reads],
  );
  return {
    of: (profile) => entries.get(profileCommitId(profile)) ?? null,
    refresh: useCallback(
      () =>
        refetchProvidersListAfterRefresh(
          scope,
          targets.map((target) =>
            fetchProviderRateLimits(scope, target, { force: true }),
          ),
        ),
      [scope, targets],
    ),
  };
}

/**
 * Reads one account's usage, once for as long as the caller is mounted: more
 * reads could trip the provider's own limit on asking.
 */
export function useOneUsageRead(
  run: Run,
  profile: ProviderProfile | null,
): void {
  const list = useProviders(run);
  const remote = useStore(run.scope, (scope) => scope.remote);
  const providerId = useStore(run.store, ({ selection }) =>
    providerCliIdForHarness(selection.harnessId),
  );
  const spent = useRef(false);
  useEffect(() => {
    if (spent.current || remote === null || profile === null) return;
    const provider =
      list?.providers.find((entry) => entry.providerId === providerId) ?? null;
    const profileId = profileCommitId(profile);
    const target = targetsOf(readableProvider(remote, provider), provider).find(
      (entry) => entry.profileId === profileId,
    );
    if (target === undefined) return;
    spent.current = true;
    void fetchProviderRateLimits(scopeOf(remote), target, {
      force: false,
    }).catch(() => undefined);
  }, [list, profile, providerId, remote]);
}

type ReadableProvider = ProviderRateLimitFetchTarget["providerId"];

function readableProvider(
  remote: Remote | null,
  provider: ProviderCliState | null,
): ReadableProvider | null {
  const providerId = provider?.providerId ?? null;
  return providerId !== null &&
    isRateLimitCapableProvider(providerId) &&
    (providerId !== "antigravity" ||
      supportsAntigravityUsage(
        remote?.unaryVersion("host.getRateLimitUsage") ?? null,
      ))
    ? providerId
    : null;
}

function targetsOf(
  providerId: ReadableProvider | null,
  provider: ProviderCliState | null,
): readonly ProviderRateLimitFetchTarget[] {
  if (providerId === null || provider === null) return [];
  const eligibility = resolveRateLimitFetchEligibility(provider);
  return provider.profiles
    .filter((profile) => isRateLimitProfileFetchEligible(eligibility, profile))
    .map((profile) => ({
      providerId,
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      profileId: profileCommitId(profile),
    }));
}

function scopeOf(remote: Remote): ProviderRateLimitFetchScope {
  return {
    hostId: remote.hostId,
    queryClient,
    request: (method, params, timeout) =>
      call(remote, method, params, {
        signal: remote.signal,
        timeout,
        needs: null,
      }),
  };
}

function sameTargets(
  a: readonly ProviderRateLimitFetchTarget[],
  b: readonly ProviderRateLimitFetchTarget[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function readings(
  results: readonly {
    readonly data: ProviderRateLimitEnvelope | undefined;
    readonly isError: boolean;
    readonly errorUpdatedAt: number;
  }[],
) {
  return results.map(({ data, isError, errorUpdatedAt }) => ({
    usage: data,
    failedAt: isError ? errorUpdatedAt : null,
  }));
}

const DAY = 60 * 24;

function durationName(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return "Usage";
  if (minutes === DAY * 7) return "Weekly";
  if (minutes === 60 * 5) return "Current session";
  if (minutes % DAY === 0) return `${minutes / DAY}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** "Weekly · 62% used · Resets in 2d 4h" */
export function windowWords(
  { name, window }: ProfileUsageWindow,
  now: number,
): string {
  const { durationMinutes, usedPercent, resetsAt } = window;
  const duration = durationName(durationMinutes);
  return [
    name,
    duration,
    `${Math.round(Math.min(100, Math.max(0, usedPercent)))}% used`,
    resetsAt === null
      ? null
      : isFarReset(resetsAt, now)
        ? `Resets ${formatResetDateTime(resetsAt)}`
        : `Resets in ${formatResetCountdown(resetsAt, now)}`,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}
