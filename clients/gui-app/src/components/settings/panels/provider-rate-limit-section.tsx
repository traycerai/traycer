import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostClient } from "@/lib/host";
import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";
import type { ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { ProviderRateLimitBody } from "@/components/settings/panels/provider-rate-limit-views";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { resolveCodexResetCreditAction } from "@/components/settings/panels/codex-reset-credit-availability";
import { useHostProviderRateLimitsQuery } from "@/hooks/host/use-host-provider-rate-limits-query";
import { useRefreshProviderRateLimitsOnTurn } from "@/hooks/host/use-refresh-provider-rate-limits-on-turn";
import { useProviderRateLimitRefresh } from "@/hooks/rate-limits/use-provider-rate-limit-refresh";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { resolveProviderRateLimitViewState } from "@/lib/provider-rate-limit-content";
import type { ProviderRateLimitEnvelope } from "@/lib/rate-limits/rate-limit-envelope";
import {
  isRateLimitCapableProvider,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";

export function ProviderRateLimitForProvider({
  providerId,
  profileId,
  usageUpdatedAt,
  fetchEligible,
  hostName,
  canResetCredit,
  onOpenModelProviders,
  onSignIn,
}: {
  readonly providerId: ProviderId;
  readonly profileId: string | null;
  readonly usageUpdatedAt: number | null;
  readonly fetchEligible: boolean;
  readonly hostName?: string | null;
  readonly canResetCredit: boolean;
  readonly onOpenModelProviders?: () => void;
  readonly onSignIn?: (() => void) | null;
}): ReactNode {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "host.getRateLimitUsage",
  );
  if (!isRateLimitCapableProvider(providerId)) return null;
  if (providerId === "antigravity" && !supportsAntigravityUsage(version))
    return null;
  return (
    <ProviderRateLimitSettingsCard
      providerId={providerId}
      profileId={profileId}
      usageUpdatedAt={usageUpdatedAt}
      fetchEligible={fetchEligible}
      hostName={hostName ?? null}
      canResetCredit={canResetCredit}
      onOpenModelProviders={onOpenModelProviders ?? null}
      onSignIn={onSignIn ?? null}
    />
  );
}

/**
 * A live-fact card's heading: what it shows and the host that reported it.
 * Uses an explicit viewing host name when provided (Personal/Team environment
 * pages), otherwise falls back to the window's host name.
 */
function RateLimitsHeading({
  updatedAt,
  hostName,
}: {
  readonly updatedAt: number | null;
  readonly hostName: string | null;
}): ReactNode {
  const personalHostName = usePersonalHostName();
  const resolvedHostName = hostName ?? personalHostName;
  return (
    <div className="text-ui-sm text-foreground">
      <span className="font-medium">Rate limits</span>
      {resolvedHostName === null ? null : (
        <span className="text-muted-foreground">
          {" "}
          · as reported by {resolvedHostName}
        </span>
      )}
      {updatedAt === null ? null : <ReadingUpdated updatedAt={updatedAt} />}
    </div>
  );
}

/**
 * When the reading the body shows was taken, as the popover dates it: the
 * host's capture time for a profile, the reading's own time otherwise. Only
 * for a fresh reading with quota: an unavailable answer or a billing notice
 * shows no reading, and a degraded one prints its own time in the body. The
 * panel's "Checked" is the last provider status check, not this reading.
 */
function shownReadingAt(
  query: {
    readonly isPending: boolean;
    readonly isFetching: boolean;
    readonly isError: boolean;
    readonly data: ProviderRateLimitEnvelope | undefined;
  },
  usageUpdatedAt: number | null,
): number | null {
  const view = resolveProviderRateLimitViewState({
    isPending: query.isPending,
    isFetching: query.isFetching,
    isError: query.isError,
    envelope: query.data,
  });
  if (view.kind !== "data" || !view.data.available || view.degraded)
    return null;
  return usageUpdatedAt ?? view.lastGoodAt;
}

function ReadingUpdated({
  updatedAt,
}: {
  readonly updatedAt: number;
}): ReactNode {
  const relative = useRelativeTimestamp(updatedAt);
  return (
    <span className="text-muted-foreground">
      {" "}
      · updated {relative === "Just now" ? "just now" : relative}
    </span>
  );
}

/** Rate limits for the profile the surrounding Profiles card has selected. */
export function EmbeddedProviderRateLimitForProvider({
  providerId,
  onSignIn,
  profileId,
  usageUpdatedAt,
  fetchEligible,
  hostName,
  canResetCredit,
  manualRefresh,
}: {
  readonly providerId: ProviderId;
  readonly onSignIn?: (() => void) | null;
  readonly profileId: string | null;
  readonly usageUpdatedAt: number | null;
  readonly fetchEligible: boolean;
  readonly hostName?: string | null;
  readonly canResetCredit: boolean;
  /**
   * Whether the card carries its own Refresh. An environment page's does; a
   * computer's own page reads on open and after each turn only.
   */
  readonly manualRefresh: boolean;
}): ReactNode {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "host.getRateLimitUsage",
  );
  if (!isRateLimitCapableProvider(providerId)) return null;
  if (providerId === "antigravity" && !supportsAntigravityUsage(version))
    return null;
  return (
    <EmbeddedProviderRateLimitSettingsCard
      providerId={providerId}
      onSignIn={onSignIn ?? null}
      profileId={profileId}
      usageUpdatedAt={usageUpdatedAt}
      fetchEligible={fetchEligible}
      hostName={hostName ?? null}
      canResetCredit={canResetCredit}
      manualRefresh={manualRefresh}
    />
  );
}

function EmbeddedProviderRateLimitSettingsCard({
  providerId,
  onSignIn,
  profileId,
  usageUpdatedAt,
  fetchEligible,
  hostName,
  canResetCredit,
  manualRefresh,
}: {
  readonly providerId: RateLimitProviderId;
  readonly onSignIn: (() => void) | null;
  readonly profileId: string | null;
  readonly usageUpdatedAt: number | null;
  readonly fetchEligible: boolean;
  readonly hostName: string | null;
  readonly canResetCredit: boolean;
  readonly manualRefresh: boolean;
}): ReactNode {
  const query = useHostProviderRateLimitsQuery(
    providerId,
    profileId,
    fetchEligible,
  );
  const { refresh, isRefreshing } = useProviderRateLimitRefresh({
    providerId,
    profileId,
    usageUpdatedAt,
    hasCachedValue: query.data !== undefined && query.data.lastGood !== null,
    fetchEligible,
    isFetching: query.isFetching,
    refetch: query.refetch,
  });
  useRefreshProviderRateLimitsOnTurn(providerId, profileId, fetchEligible);

  return (
    <div className="flex flex-col gap-3 border-t border-border/60 pt-3">
      <div className="flex items-center justify-between gap-2">
        <RateLimitsHeading
          updatedAt={shownReadingAt(query, usageUpdatedAt)}
          hostName={hostName}
        />
        {manualRefresh && fetchEligible ? (
          <RefreshIconButton
            onRefresh={refresh}
            label="Refresh usage limits"
            refreshing={isRefreshing}
          />
        ) : null}
      </div>
      <ProviderRateLimitBody
        isPending={query.isPending}
        isFetching={query.isFetching}
        isError={query.isError}
        readError={query.error}
        envelope={query.data}
        codexResetAction={resolveCodexResetCreditAction(
          providerId,
          profileId,
          canResetCredit,
        )}
        openModelProvidersAction={null}
        onSignIn={onSignIn}
      />
    </div>
  );
}

function ProviderRateLimitSettingsCard({
  providerId,
  profileId,
  usageUpdatedAt,
  fetchEligible,
  hostName,
  canResetCredit,
  onOpenModelProviders,
  onSignIn,
}: {
  readonly providerId: RateLimitProviderId;
  readonly profileId: string | null;
  readonly usageUpdatedAt: number | null;
  readonly fetchEligible: boolean;
  readonly hostName: string | null;
  readonly canResetCredit: boolean;
  readonly onOpenModelProviders: (() => void) | null;
  readonly onSignIn: (() => void) | null;
}): ReactNode {
  const query = useHostProviderRateLimitsQuery(
    providerId,
    profileId,
    fetchEligible,
  );
  // Single source of truth for this provider's refresh action + spinner state
  // (fresh-on-open, forced fetch for the ephemeral lane), shared verbatim with
  // the popover's per-provider block.
  const { refresh, isRefreshing } = useProviderRateLimitRefresh({
    providerId,
    profileId,
    usageUpdatedAt,
    hasCachedValue: query.data !== undefined && query.data.lastGood !== null,
    fetchEligible,
    isFetching: query.isFetching,
    refetch: query.refetch,
  });
  useRefreshProviderRateLimitsOnTurn(providerId, profileId, fetchEligible);

  return (
    <div className="mb-3 flex flex-col gap-3 rounded-lg border border-border/60 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <RateLimitsHeading
          updatedAt={shownReadingAt(query, usageUpdatedAt)}
          hostName={hostName}
        />
        {fetchEligible ? (
          <RefreshIconButton
            onRefresh={refresh}
            label="Refresh usage limits"
            refreshing={isRefreshing}
          />
        ) : null}
      </div>
      <ProviderRateLimitBody
        isPending={query.isPending}
        isFetching={query.isFetching}
        isError={query.isError}
        readError={query.error}
        envelope={query.data}
        codexResetAction={resolveCodexResetCreditAction(
          providerId,
          profileId,
          canResetCredit,
        )}
        openModelProvidersAction={onOpenModelProviders}
        onSignIn={onSignIn}
      />
    </div>
  );
}
