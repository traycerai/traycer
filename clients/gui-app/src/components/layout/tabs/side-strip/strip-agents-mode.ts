import { createContext, useContext } from "react";
import {
  useMobileStripForm,
  useSideStripDrawnCollapsed,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";

/**
 * Whether the strip's own rows list their tasks' live agents (D9): the
 * desktop's split pairs, and the phone shell's task history by its own word.
 * Only an expanded vertical strip has room for them. Whether any list draws
 * them is the person's choice, {@link useBotsUnderTasks}.
 */
export function useLiveAgentsInStrip(): boolean {
  const listed = useContext(LiveAgentsListedContext);
  const placement = useTabStripPlacement();
  const collapsed = useSideStripDrawnCollapsed();
  return listed ?? (placement !== "top" && !collapsed);
}

/**
 * Set by a list that nests its tasks' live agents wherever it is drawn: the
 * phone shell's task history, which the upright phone's menu holds with no
 * strip around it.
 */
export const LiveAgentsListedContext = createContext<boolean | null>(null);

/**
 * Whether the reader sits in the phone shell's task list: its strip, or the
 * upright phone's menu, which holds the same list with no strip around it.
 * There a live session answers for a request the feed has not cleared.
 */
export function usePhoneTaskList(): boolean {
  const listed = useContext(LiveAgentsListedContext);
  return useMobileStripForm() !== null || listed === true;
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
 * runs of tiles. The phone shell's strip does not: it draws its task history.
 */
export function useSectionedStrip(): boolean {
  const placement = useTabStripPlacement();
  const phone = useMobileStripForm() !== null;
  // Off on the phone for now, until the task list's own grouping replaces it.
  return !phone && placement !== "top";
}
