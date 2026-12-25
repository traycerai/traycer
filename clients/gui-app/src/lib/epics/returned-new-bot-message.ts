import {
  chatRecoveryDraftId,
  type ChatDraftSendScope,
} from "@traycer-clients/shared/landing-send-operations";
import {
  consumeMainDraftHandBack,
  returnDesktopDraftTake,
} from "@/lib/persist/landing-sends-port";
import {
  type ReturnedNewBotMessage,
  showReturnedNewBotMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  isNewConversationDraftOccupied,
  recordNewChatAuthoredEdit,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { redrawNewBotBoxes } from "@/stores/sandboxes/opening-send-store";

/** By the action that sent them, the creates this window heard a refusal of. */
const refusedCreates = new Set<string>();

export function newBotCreateRefused(clientActionId: string): boolean {
  return refusedCreates.has(clientActionId);
}

/**
 * Gives a refused message back to its task's New bot box. When the box holds
 * another draft by now, main hands it to `startHeldChatDraftTakes` for Drafts.
 */
export function returnRefusedNewBotMessage(
  scope: ChatDraftSendScope,
  message: ReturnedNewBotMessage & {
    readonly messageId: string;
    readonly clientActionId: string;
  },
  sentDraftId: string | null,
): void {
  const { epicId, userId, messageId, clientActionId } = message;
  refusedCreates.add(clientActionId);
  const box =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  // Main decides by the draft it holds, and the last keys here may not be in it.
  if (
    box?.draftId !== sentDraftId &&
    isNewConversationDraftOccupied(box, userId)
  )
    recordNewChatAuthoredEdit(epicId);
  if (returnDesktopDraftTake(scope, messageId, { clientActionId }) !== "slot")
    return;
  consumeMainDraftHandBack(messageId, clientActionId);
  showReturnedNewBotMessage(message, null, chatRecoveryDraftId(clientActionId));
  redrawNewBotBoxes(epicId);
}
