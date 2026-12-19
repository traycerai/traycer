import { useMemo } from "react";
import { useActivityDiscoveryDemand } from "@/lib/chats/activity-discovery-demand";
import type { HeaderTab } from "@/stores/tabs/types";
import { taskTabHostIds } from "../header-tab-presentation";
import { useLiveAgentsInStrip } from "./strip-agents-mode";

/**
 * Registers, while this strip form draws live agents, the hosts its indicator
 * scopes ask about each listed task's chats: the tasks' tab hosts, and with
 * `ownOrigins` each chat's own host too.
 */
export function useStripDiscoveryDemand(
  tabs: ReadonlyArray<HeaderTab>,
  ownOrigins: boolean,
): void {
  const live = useLiveAgentsInStrip();
  const tabHostsByTask = useMemo(() => taskTabHostIds(tabs), [tabs]);
  useActivityDiscoveryDemand(
    useMemo(
      () => (live ? { tabHostsByTask, ownOrigins } : null),
      [live, tabHostsByTask, ownOrigins],
    ),
  );
}
