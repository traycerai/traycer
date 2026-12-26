import { useSyncExternalStore } from "react";
import { useIsMobileViewportWhen } from "@/hooks/ui/use-mobile-viewport";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";

function subscribe(listener: () => void) {
  return getEpicSessionController().subscribe(listener);
}

function noSubscription() {
  return () => {};
}

// Only a full-page failure replaces the surface that mounts the drawer.
// A starting task can still honor a press when its session arrives.
export function useTaskDrawerUnavailable(
  epicId: string | null,
  tabId: string | null,
): boolean {
  const phone = useIsMobileViewportWhen(tabId !== null);
  const enabled = phone && epicId !== null && tabId !== null;
  return useSyncExternalStore(enabled ? subscribe : noSubscription, () => {
    if (!enabled) return false;
    const { handle, presentation } = getEpicSessionController().readTabSnapshot(
      epicId,
      tabId,
    );
    return (
      handle === null &&
      presentation.kind === "failed" &&
      !presentation.successorPending
    );
  });
}
