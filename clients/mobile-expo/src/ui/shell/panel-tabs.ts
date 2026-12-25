import { useMemo } from "react";
import { visibleRailPanelIds } from "@/lib/layout/rail";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import type { Panel } from "../navigation";

/**
 * The task panel's tabs in the person's own order, and the ones they switched
 * off, which stay behind More. The bots' tab brings its two neighbours, which
 * have no setting of their own.
 */
export function usePanelTabs() {
  const rail = useLayoutRail();
  const overrides = usePanelVisibilityOverrides();
  return useMemo(() => {
    const bar: Panel[] = [];
    const more: Panel[] = [];
    for (const id of visibleRailPanelIds(rail, () => true)) {
      if (id === "bots") bar.push("bots", "threads", "chats");
      else (overrides[id] === false ? more : bar).push(id);
    }
    return { bar, more };
  }, [rail, overrides]);
}
