import type { ReactNode } from "react";
import { useHostBinding } from "@/lib/host";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import {
  useHostPickerRefresh,
  useSandboxListRefresh,
} from "@/hooks/host/use-host-status-refresh";

/** Re-reads what a host picker shows. */
export function HostPickerRefreshButton(props: {
  readonly className: string | undefined;
}): ReactNode {
  const refresh = useHostPickerRefresh();
  return refresh === undefined ? null : (
    <RefreshIconButton
      label="Refresh hosts"
      className={props.className}
      onRefresh={refresh.onRefresh}
      refreshing={refresh.refreshing}
    />
  );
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

/** The refresh button every host picker carries; nothing without a host runtime. */
export function HostPickerRefreshSlot(props: {
  readonly className: string;
}): ReactNode {
  return useHostBinding() === null ? null : (
    <HostPickerRefreshButton className={props.className} />
  );
}
