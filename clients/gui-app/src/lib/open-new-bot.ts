import { openIntroDraftWithText } from "@/components/task-bots/intro-drafts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isNewConversationDraftOccupied,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import {
  activateTabIntent,
  openExactEpicTabIntent,
} from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  closeEmptyNewBotBox,
  useNewConversationModalOpenStore,
} from "@/stores/epics/new-conversation-modal-open-store";

/**
 * From Settings to a new bot: in the task that is open behind it, or on the
 * start page while none is.
 */
export function openNewBot(
  navigate: Parameters<typeof activateTabIntent>[0],
  text: string,
): void {
  const { activeTabId, tabsById } = useEpicCanvasStore.getState();
  const tab = activeTabId === null ? undefined : tabsById[activeTabId];
  closeSystemOverlay();
  if (tab === undefined || tab.surfaceMode?.kind === "phase-migration") {
    openIntroDraftWithText(navigate, text, null);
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
  const drafts = useNewConversationModalStore.getState();
  const userId = useAuthStore.getState().profile?.userId ?? null;
  if (
    !isNewConversationDraftOccupied(drafts.draftPatchesByEpicId[epicId], userId)
  ) {
    closeEmptyNewBotBox(epicId, userId);
    drafts.setContent(epicId, {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    drafts.setSelection(epicId, { from: 1, to: text.length + 1 });
  }
  useNewConversationModalOpenStore.getState().open({
    epicId,
    tabId,
    placement: null,
    parentId: null,
    hostId: null,
  });
}
