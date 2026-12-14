import { useCallback, useSyncExternalStore } from "react";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";

/** Stable across reconnects and shared by the viewport and screencast. */
export function useBrowserViewerId(
  instanceId: string,
  boundViewerId: string | undefined,
): string {
  const desktopWindowId = useDesktopWindowId();
  const readWindowId = useCallback(
    () => desktopWindowId ?? browserTabId(),
    [desktopWindowId],
  );
  const windowId = useSyncExternalStore(subscribeBrowserTabId, readWindowId);
  return boundViewerId ?? JSON.stringify([windowId, instanceId]);
}
