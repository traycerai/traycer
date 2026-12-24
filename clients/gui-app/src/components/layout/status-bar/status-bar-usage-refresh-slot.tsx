import {
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { StatusBarRateLimitRefresh } from "@/components/layout/status-bar/status-bar-rate-limit-refresh";
import {
  StatusBarUsageRefreshContext,
  type StatusBarUsageRefresh,
} from "./status-bar-usage-refresh-context";

function sameRefresh(
  previous: StatusBarUsageRefresh | null,
  next: StatusBarUsageRefresh | null,
): boolean {
  if (previous === null || next === null) return previous === next;
  const left = previous.refresh;
  const right = next.refresh;
  return (
    previous.disabled === next.disabled &&
    left.ephemeralFetching === right.ephemeralFetching &&
    left.httpFetching === right.httpFetching &&
    left.ephemeralTargets.length === right.ephemeralTargets.length &&
    left.ephemeralTargets.every(
      (target, index) =>
        target.providerId === right.ephemeralTargets[index]?.providerId &&
        target.profileId === right.ephemeralTargets[index]?.profileId,
    ) &&
    left.httpRefetches.length === right.httpRefetches.length &&
    left.httpRefetches.every(
      (target, index) =>
        target.providerId === right.httpRefetches[index]?.providerId &&
        target.profileId === right.httpRefetches[index]?.profileId &&
        target.refetch === right.httpRefetches[index]?.refetch,
    )
  );
}

export function StatusBarUsageRefreshProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [current, setCurrent] = useState<StatusBarUsageRefresh | null>(null);
  const publish = useCallback((next: StatusBarUsageRefresh | null): void => {
    setCurrent((previous) => (sameRefresh(previous, next) ? previous : next));
  }, []);
  const value = useMemo(() => ({ current, publish }), [current, publish]);
  return (
    <StatusBarUsageRefreshContext.Provider value={value}>
      {props.children}
    </StatusBarUsageRefreshContext.Provider>
  );
}

export function StatusBarUsageRefreshSlot(): ReactNode {
  const current = useContext(StatusBarUsageRefreshContext)?.current ?? null;
  const mobile = useIsMobileViewport();
  if (current === null || mobile) return null;
  return (
    <div className="mb-2 flex items-center justify-between gap-2 text-ui-xs text-muted-foreground">
      <span>Refresh shown profiles</span>
      <StatusBarRateLimitRefresh
        desktopCircularSpinner
        refresh={current.refresh}
        disabled={current.disabled}
        label="Refresh status bar profiles"
      />
    </div>
  );
}
