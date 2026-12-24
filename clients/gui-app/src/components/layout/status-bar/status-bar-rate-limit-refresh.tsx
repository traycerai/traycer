import type { ReactNode } from "react";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { useProviderRateLimitFetchScope } from "@/hooks/rate-limits/use-provider-rate-limit-fetch-scope";
import type { StatusBarRateLimitRefreshModel } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { fetchProviderRateLimits } from "@/lib/rate-limits/provider-rate-limit-fetch";
import { refetchProvidersListAfterRefresh } from "@/lib/rate-limits/refetch-providers-list-after-refresh";

export function StatusBarRateLimitRefresh(props: {
  readonly refresh: StatusBarRateLimitRefreshModel;
  readonly label: string;
  readonly disabled: boolean;
  readonly desktopCircularSpinner?: boolean;
}): ReactNode {
  const fetchScope = useProviderRateLimitFetchScope();
  const hasTarget =
    props.refresh.ephemeralTargets.length > 0 ||
    props.refresh.httpRefetches.length > 0;
  // Fire-and-forget, exactly as the popover's Refresh all is: the spinner is
  // driven by the observers' own fetching state, not by awaiting a round whose
  // slowest target would hold every other one's spinner.
  const refreshAll = (): Promise<void> => {
    const reads = [
      ...props.refresh.ephemeralTargets.map((target) =>
        fetchProviderRateLimits(
          fetchScope,
          {
            providerId: target.providerId,
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            profileId: target.profileId,
          },
          { force: true },
        ),
      ),
      ...props.refresh.httpRefetches.map((entry) => entry.refetch()),
    ];
    void refetchProvidersListAfterRefresh(fetchScope, reads);
    return Promise.resolve();
  };
  return (
    <RefreshIconButton
      desktopCircularSpinner={props.desktopCircularSpinner}
      onRefresh={refreshAll}
      label={props.label}
      refreshing={props.refresh.ephemeralFetching || props.refresh.httpFetching}
      disabledReason={
        props.disabled || !hasTarget ? "nothing to refresh" : undefined
      }
      className="size-5 rounded-md"
    />
  );
}
