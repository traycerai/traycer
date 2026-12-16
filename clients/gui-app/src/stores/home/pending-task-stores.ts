import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  withdrawUnsentInitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  prepareGuardedEpicTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import type { TaskReservationStores } from "./pending-task";

/** The app's stores, as a Send's task reservation acts on them. */
export const pendingTaskStores: TaskReservationStores = {
  reserveTab: (ids) => {
    const claim = prepareGuardedEpicTab(ids.tabId, ids.epicId, undefined);
    const canvas = useEpicCanvasStore.getState();
    canvas.reserveEpicTab(claim);
    // The task's name is being made from the press, as it is once created.
    canvas.markEpicTitlePending(ids.epicId, "");
    canvas.markChatTitlePending(ids.chatId, "");
    return claim.tab;
  },
  takeBack: ({ ids, hostId, userId }, createSent) => {
    const scope = { hostId, userId, epicId: ids.epicId };
    const paragraphs: JsonContent[] = [];
    try {
      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      if (handoff?.clientActionId === ids.clientActionId) {
        for (const item of handoff.followUps ?? [])
          paragraphs.push(...plainTextParagraphs(item.text));
        // A create that went out keeps its record, minus the queue.
        if (createSent && (handoff.followUps?.length ?? 0) > 0)
          useInitialChatHandoffStore
            .getState()
            .attachFollowUps(scope, ids.chatId, ids.messageId, []);
      }
      if (!createSent)
        withdrawUnsentInitialChatHandoff(scope, ids.chatId, ids.clientActionId);
      const address = { epicId: ids.epicId, chatId: ids.chatId };
      const typed = readComposerDraftSnapshot(address).content;
      if (contentIsSubmittable(typed)) {
        paragraphs.push(...(typed.content ?? []));
        useComposerDraftStore.getState().clearDraft(address);
      }
    } finally {
      if (!createSent) {
        useEpicCanvasStore.getState().clearEpicTitlePending(ids.epicId);
        useEpicCanvasStore.getState().clearChatTitlePending(ids.chatId);
      }
    }
    return paragraphs;
  },
  isTabOpen: (tabId) =>
    useEpicCanvasStore.getState().openTabOrder.includes(tabId),
  releaseTab: (tab) => {
    useEpicCanvasStore.getState().releaseReservedEpicTab(tab);
  },
};
