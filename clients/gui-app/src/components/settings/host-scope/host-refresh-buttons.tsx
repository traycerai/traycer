import type { ReactNode } from "react";
import { useHostBinding } from "@/lib/host";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import {
  useHostPickerRefresh,
  useSandboxListRefresh,
} from "@/hooks/host/use-host-status-refresh";

/**
 * The refresh button of a host picker, the size of its Close button. The
 * caller says what it re-reads: it must be what the picker shows.
 */
export function HostChoiceRefreshButton(props: {
  readonly onRefresh: () => Promise<void>;
  readonly refreshing: boolean;
}): ReactNode {
  return (
    <RefreshIconButton
      label="Refresh hosts"
      className="size-6"
      onRefresh={props.onRefresh}
      refreshing={props.refreshing}
    />
  );
}

function HostPickerRefresh(): ReactNode {
  const refresh = useHostPickerRefresh();
  return refresh === undefined ? null : (
    <HostChoiceRefreshButton
      onRefresh={refresh.onRefresh}
      refreshing={refresh.refreshing}
    />
  );
}

/**
 * For a picker that lists the app's hosts: re-reads the directory, the
 * registered hosts and the sandbox list. Nothing without a host runtime.
 */
export function HostPickerRefreshControl(): ReactNode {
  return useHostBinding() === null ? null : <HostPickerRefresh />;
}

/** Re-reads the sandbox list the Sandboxes page shows. */
export function SandboxListRefreshButton(): ReactNode {
  const refresh = useSandboxListRefresh();
  return refresh === undefined ? null : (
    <RefreshIconButton
      label="Refresh sandboxes"
      onRefresh={refresh.onRefresh}
      refreshing={refresh.refreshing}
    />
  );
}
