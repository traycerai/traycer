import { useCallback, type ReactNode } from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import {
  useRefreshEnvironmentProviders,
  useRefreshProviders,
} from "@/hooks/providers/use-refresh-providers";
import { useRelativeTimestamp } from "@/lib/relative-time";

function hasPendingProviderProbe(
  providers: readonly ProviderCliState[],
): boolean {
  return providers.some(
    (provider) =>
      // A disabled provider's probes are irrelevant (the host clears these
      // flags for disabled providers at the wire boundary); don't render a
      // stuck "checking…" for one, and stay correct against an older host that
      // still surfaces the flags.
      provider.enabled &&
      (provider.authPending ||
        provider.availabilityPending ||
        provider.candidates.some((candidate) => candidate.versionPending)),
  );
}

function latestProviderCheckedAt(
  providers: readonly ProviderCliState[],
): number | null {
  return providers.reduce<number | null>((latest, provider) => {
    if (provider.checkedAt === null) return latest;
    if (latest === null) return provider.checkedAt;
    return Math.max(latest, provider.checkedAt);
  }, null);
}

function ProviderLastChecked({
  checkedAt,
  checking,
}: {
  readonly checkedAt: number | null;
  readonly checking: boolean;
}): ReactNode {
  if (checking) {
    return (
      <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
        <MutedAgentSpinner />
        Checking providers
      </span>
    );
  }
  if (checkedAt === null) return null;
  return <ProviderCheckedTimestamp checkedAt={checkedAt} />;
}

function ProviderCheckedTimestamp({
  checkedAt,
}: {
  readonly checkedAt: number;
}): ReactNode {
  const relative = useRelativeTimestamp(checkedAt);
  return (
    <span className="text-ui-xs text-muted-foreground">
      Checked {relative.toLocaleLowerCase()}
    </span>
  );
}

function ProvidersGlobalStatusView({
  providers,
  isFetching,
  onRefresh,
}: {
  readonly providers: readonly ProviderCliState[];
  readonly isFetching: boolean;
  readonly onRefresh: () => Promise<void>;
}): ReactNode {
  const checking = isFetching || hasPendingProviderProbe(providers);
  return (
    <div
      className="flex items-center gap-2"
      data-testid="providers-global-status"
    >
      <span className="text-ui-xs font-medium text-muted-foreground">
        All providers
      </span>
      <ProviderLastChecked
        checkedAt={latestProviderCheckedAt(providers)}
        checking={checking}
      />
      <RefreshIconButton
        onRefresh={onRefresh}
        label="Refresh all providers"
        refreshing={checking}
      />
    </div>
  );
}

/**
 * "All providers · Checked …" plus Refresh, for the host panel heading row.
 *
 * Mounted only inside a usable host scope: its hooks resolve `useHostClient()`,
 * so mounting it without a bound host would probe the ambient host instead.
 */
export function ProvidersGlobalStatus(): ReactNode {
  // SUBSCRIBED, like the body's instance. An unsubscribed observer renders the
  // cache at mount and ignores updates, leaving "Checked …" and its spinner
  // frozen on the old answer after a refresh.
  const query = useProvidersList({ enabled: true, subscribed: true });
  const providers = query.data?.providers ?? [];
  const refreshProviders = useRefreshProviders();
  return (
    <ProvidersGlobalStatusView
      providers={providers}
      isFetching={query.isFetching}
      onRefresh={refreshProviders}
    />
  );
}

/**
 * Environment-page variant: reuses the viewing computer's already-observed
 * provider list instead of opening a second `providers.list` query observer on
 * host switch, while force-refreshing the bound host with
 * `expectedEnvironmentId` and then refetching the viewing computer's list and
 * environment reads.
 */
export function EnvironmentProvidersGlobalStatus({
  expectedEnvironmentId,
  providers,
  isFetching,
  refetchComputer,
  onAfterRefresh,
}: {
  readonly expectedEnvironmentId: string;
  readonly providers: readonly ProviderCliState[];
  readonly isFetching: boolean;
  readonly refetchComputer: (() => Promise<unknown>) | null;
  readonly onAfterRefresh: () => Promise<unknown>;
}): ReactNode {
  const { refresh, isRefreshing } = useRefreshEnvironmentProviders(
    expectedEnvironmentId,
  );
  const handleRefresh = useCallback(async () => {
    try {
      await refresh();
    } finally {
      await Promise.all([refetchComputer?.(), onAfterRefresh()]);
    }
  }, [onAfterRefresh, refetchComputer, refresh]);
  return (
    <ProvidersGlobalStatusView
      providers={providers}
      isFetching={isFetching || isRefreshing}
      onRefresh={handleRefresh}
    />
  );
}
