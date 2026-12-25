import { useMemo } from "react";
import { useActivityDiscoveryDemand } from "@/lib/chats/activity-discovery-demand";
import type { HeaderTab } from "@/stores/tabs/types";
import { taskTabHostIds } from "../header-tab-presentation";
import { useLiveAgentsInStrip } from "./strip-agents-mode";

/**
 * Registers, while this strip form draws live agents, each listed task with
 * the hosts its tabs are on.
 */
export function useStripDiscoveryDemand(tabs: ReadonlyArray<HeaderTab>): void {
  const live = useLiveAgentsInStrip();
  const tabHostsByTask = useMemo(() => taskTabHostIds(tabs), [tabs]);
  useActivityDiscoveryDemand(
    useMemo(() => (live ? { tabHostsByTask } : null), [live, tabHostsByTask]),
  );
}
