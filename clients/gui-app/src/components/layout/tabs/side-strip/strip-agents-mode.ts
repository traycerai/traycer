import {
  useMobileStripForm,
  useSideStripDrawnCollapsed,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";

/**
 * Whether the strip's own rows list their tasks' live agents (D9): the phone's
 * open tabs and the desktop's split pairs. Only an expanded vertical strip has
 * room for them. Whether any list draws them is the person's choice,
 * {@link useBotsUnderTasks}.
 */
export function useLiveAgentsInStrip(): boolean {
  const placement = useTabStripPlacement();
  const collapsed = useSideStripDrawnCollapsed();
  return placement !== "top" && !collapsed;
}

/**
 * Whether the person chose to see each task's live bots and threads under its
 * row (Side tab view's "Tabs, bots and threads"), on this device. Off until
 * they turn it on; every list that nests them reads it.
 */
export function useBotsUnderTasks(): boolean {
  return useLayoutStore((state) => state.arrangement.sideTabView === "bots");
}

/**
 * Whether a vertical strip draws its rows in sections: the collapsed rail's
 * runs of tiles. The phone shell's strip does not: it is a plain list of task
 * rows, each with the desktop task row's counts, and still lists its agents.
 */
export function useSectionedStrip(): boolean {
  const placement = useTabStripPlacement();
  const phone = useMobileStripForm() !== null;
  // Off on the phone for now, until the task list's own grouping replaces it.
  return !phone && placement !== "top";
}
