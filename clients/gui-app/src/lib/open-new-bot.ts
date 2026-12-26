import { LANDING_ROUTE } from "@/lib/routes";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import {
  activateTabIntent,
  homeTabIntent,
  openExactEpicTabIntent,
} from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { isHomeTabEnabled } from "@/stores/layout/layout-store";

/**
 * From Settings to a new bot: in the task that is open behind it, or on the
 * start page while none is.
 */
export function openNewBot(
  navigate: Parameters<typeof activateTabIntent>[0],
): void {
  const { activeTabId, tabsById } = useEpicCanvasStore.getState();
  const tab = activeTabId === null ? undefined : tabsById[activeTabId];
  closeSystemOverlay();
  if (tab === undefined || tab.surfaceMode?.kind === "phase-migration") {
    if (isHomeTabEnabled())
      activateTabIntent(navigate, homeTabIntent(), undefined);
    else void navigate(LANDING_ROUTE);
    return;
  }
  const { epicId, tabId } = tab;
  activateTabIntent(
    navigate,
    openExactEpicTabIntent({
      epicId,
      tabId,
      name: undefined,
      focus: undefined,
    }),
    undefined,
  );
  useNewConversationModalOpenStore.getState().open({
    epicId,
    tabId,
    placement: null,
    parentId: null,
    hostId: null,
  });
}
