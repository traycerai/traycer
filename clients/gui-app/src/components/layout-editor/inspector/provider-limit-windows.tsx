import {
  LayoutUsageContext,
  EMPTY_USAGE,
  useLayoutUsage,
} from "@/components/layout-editor/inspector/use-layout-usage";
import { use, type ReactNode } from "react";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { isWindowedRateLimitProvider } from "@/lib/rate-limits/rate-limit-window-catalog";
import { useWatchHostScope } from "@/hooks/host-scope/use-watch-host-scope";
import { useRateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import {
  useStatusBarRateLimitSegments,
  useStatusBarWindowedProviders,
  type StatusBarRateLimitWindow,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";

export interface ProviderLimitWindows {
  readonly windows: ReadonlyArray<StatusBarRateLimitWindow>;
  readonly drawnKeys: ReadonlyArray<string>;
}

const NO_WINDOWS: ProviderLimitWindows = { windows: [], drawnKeys: [] };

/** One passive read for a whole editor: lists, examples and provider picks share it. */
export function LayoutUsageProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const { scope, hasExplicitPick } = useWatchHostScope();
  const scopedBinding = useScopedHostBinding(scope);
  const ambientBinding = useHostBinding();
  const hostName = scope.host?.name ?? "the watched host";
  const unreachable =
    scope.status === "unreachable" || scope.status === "vanished";
  return (
    <HostRuntimeContext.Provider value={scopedBinding ?? ambientBinding}>
      {hasExplicitPick && !isHostScopeUsable(scope.status) ? (
        <LayoutUsageContext
          value={{
            ...EMPTY_USAGE,
            hostName,
            providerList: unreachable ? "unavailable" : "loading",
          }}
        >
          {props.children}
        </LayoutUsageContext>
      ) : (
        <ReadLayoutUsage
          hostId={scope.hostId}
          hostName={hostName}
          unreachable={unreachable}
        >
          {props.children}
        </ReadLayoutUsage>
      )}
    </HostRuntimeContext.Provider>
  );
}

function ReadLayoutUsage(props: {
  readonly hostId: string | null;
  readonly hostName: string;
  /** The watched host is known not to be reachable, so no list is coming. */
  readonly unreachable: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const providers = useStatusBarWindowedProviders();
  const { computerNeeded, isPending, isError } = useProvidersList({
    enabled: true,
    subscribed: true,
  });
  const unavailable = isError || computerNeeded || props.unreachable;
  const loadedList = isPending ? "loading" : "read";
  const providerList = unavailable ? "unavailable" : loadedList;
  const profileSelection = useRateLimitProfileSelection(props.hostId);
  const { cluster } = useStatusBarRateLimitSegments({
    providers,
    profileSelection,
    mode: "passive",
    editing: true,
    // The Choose picker lists what the provider really reports.
    sample: false,
    // The picker lists windows; a click in it picks one, and never reads.
    retryHostId: null,
  });
  const profilesByProvider: Partial<
    Record<RateLimitProviderId, ReadonlyArray<ProviderProfile>>
  > = {};
  for (const provider of providers) {
    profilesByProvider[provider.providerId] = provider.profiles;
  }
  return (
    <LayoutUsageContext
      value={{
        providerIds: providers.map((provider) => provider.providerId),
        profilesByProvider,
        hostId: props.hostId,
        profileSelection,
        cluster,
        computerNeeded,
        hostName: props.hostName,
        providerList,
      }}
    >
      {props.children}
    </LayoutUsageContext>
  );
}

interface ProviderLimitWindowsReaderProps {
  readonly providerId: RateLimitProviderId;
  readonly children: (limits: ProviderLimitWindows) => ReactNode;
}

/** Standalone provider controls resolve a scope; controls in an editor reuse its read. */
export function ProviderLimitWindowsReader(
  props: ProviderLimitWindowsReaderProps,
): ReactNode {
  const usage = use(LayoutUsageContext);
  if (!isWindowedRateLimitProvider(props.providerId))
    return props.children(NO_WINDOWS);
  if (usage === null) {
    return (
      <LayoutUsageProvider>
        <ProviderLimitWindowsReader {...props} />
      </LayoutUsageProvider>
    );
  }
  if (usage.cluster.kind !== "segments") return props.children(NO_WINDOWS);
  const windows = new Map<string, StatusBarRateLimitWindow>();
  const drawn = new Set<string>();
  for (const segment of usage.cluster.segments) {
    if (segment.providerId !== props.providerId) continue;
    for (const window of segment.windows) {
      if (!windows.has(window.windowKey)) windows.set(window.windowKey, window);
    }
    for (const window of segment.shown) drawn.add(window.windowKey);
  }
  return props.children({
    windows: [...windows.values()],
    drawnKeys: [...drawn],
  });
}

export function NoLayoutUsageProviders(): ReactNode {
  const { hostName, computerNeeded } = useLayoutUsage();
  // "No providers report" would claim a list no computer was asked for.
  if (computerNeeded) {
    return <ComputerNeededState testId="layout-usage-computer-needed" />;
  }
  return (
    <p className="text-ui-xs text-muted-foreground">
      No providers on {hostName} report usage limits.
    </p>
  );
}
