import { useEffect, useLayoutEffect, useRef } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxUsage,
  registerOpenUsageMenuDialog,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
export function useTaskUsageNavigation(epicId: string, active: boolean) {
  const request = useSandboxUsageNavigation((state) => state.request);
  const viewerId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const matchingRequest = request?.epicId === epicId ? request : null;
  const selectedSandboxId =
    viewerId !== null && matchingRequest?.viewerId === viewerId
      ? matchingRequest.sandboxId
      : null;
  const ownedRequestRef = useRef(active ? matchingRequest : null);
  useLayoutEffect(() => {
    ownedRequestRef.current = active ? matchingRequest : null;
  }, [active, matchingRequest]);
  // The visible Usage surface owns sandbox requests for this task,
  // keeping the same report (and its window, metric and grouping)
  // while `EpicUsageRequestDialog` stays silent.
  useLayoutEffect(() => {
    if (!active) return;
    const unregister = registerOpenUsageMenuDialog(epicId);
    return () => {
      const current = ownedRequestRef.current;
      const { request, openMenuDialogCounts } =
        useSandboxUsageNavigation.getState();
      if (
        openMenuDialogCounts[epicId] === 1 &&
        current !== null &&
        request === current
      )
        clearSandboxUsage();
      unregister();
    };
  }, [active, epicId]);
  useEffect(() => {
    if (
      active &&
      matchingRequest !== null &&
      (viewerId === null || matchingRequest.viewerId !== viewerId)
    ) {
      if (useSandboxUsageNavigation.getState().request === matchingRequest)
        clearSandboxUsage();
    }
  }, [active, matchingRequest, viewerId]);
  const clearOwnRequest = (): void => {
    if (useSandboxUsageNavigation.getState().request?.epicId === epicId)
      clearSandboxUsage();
  };
  return { selectedSandboxId, clearOwnRequest };
}
