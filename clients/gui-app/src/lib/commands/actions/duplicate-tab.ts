import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicViewTab } from "@/stores/epics/canvas/types";
import { copyEpicSidebarTabState } from "@/lib/epics/copy-epic-sidebar-tab-state";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { isTabStructurallyLocked } from "@/stores/tabs/tab-structural-lock";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";

export function duplicateEpicTab(tabId: string): EpicViewTab | null {
  if (isTabStructurallyLocked({ kind: "epic", id: tabId })) return null;
  const { tabsById, duplicateTab } = useEpicCanvasStore.getState();
  // The assistant's task has one tab.
  if (tabsById[tabId]?.epicId === readAssistantTaskId()) return null;
  const newTabId = duplicateTab(tabId);
  if (newTabId === null) return null;
  Analytics.getInstance().track(AnalyticsEvent.TabDuplicated, {
    target: "task",
  });
  copyEpicSidebarTabState(tabId, newTabId);
  return useEpicCanvasStore.getState().tabsById[newTabId] ?? null;
}
