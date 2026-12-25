import { createContext, useContext } from "react";
import {
  useMobileStripForm,
  useSideStripDrawnCollapsed,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";

/**
 * Whether the strip's own rows list their tasks' live agents (D9): the
 * desktop's split pairs, and the phone shell's task history by its own word. Only an expanded vertical strip has
 * room for them. The desktop's lone tasks are the task list's rows, which list
 * none.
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
 * Whether a vertical strip draws its rows in sections: the collapsed rail's
 * runs of tiles. The phone shell's strip does not: it draws its task history.
 */
export function useSectionedStrip(): boolean {
  const placement = useTabStripPlacement();
  const phone = useMobileStripForm() !== null;
  // Off on the phone for now, until the task list's own grouping replaces it.
  return !phone && placement !== "top";
}
