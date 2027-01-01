import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import {
  consumeMainDraftHandBack,
  desktopLandingSends,
  returnDesktopDraftTake,
} from "@/lib/persist/landing-sends-port";
import {
  type ReturnedNewBotMessage,
  showReturnedNewBotMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { recordNewChatEditsSinceSend } from "@/stores/epics/new-conversation-modal-store";
import { redrawNewBotBoxes } from "@/stores/sandboxes/opening-send-store";

/**
 * By the action that sent them, the creates this window heard a refusal of,
 * each with what to run once its message is back.
 */
const refusedCreates = new Map<string, () => void>();

export function newBotCreateRefused(clientActionId: string): boolean {
  return refusedCreates.has(clientActionId);
}

/** Its message is back, in the New bot box or in Drafts. */
export function newBotMessageBack(clientActionId: string): void {
  const onBack = refusedCreates.get(clientActionId);
  if (onBack === undefined) return;
  refusedCreates.set(clientActionId, () => undefined);
  onBack();
}

/**
 * Gives a refused message back to its task's New bot box. When the box holds
 * another draft by now, main hands it to `startHeldChatDraftTakes` for Drafts.
 * `onBack` runs once it is back. A browser's box never let it go.
 */
export function returnRefusedNewBotMessage(
  scope: ChatDraftSendScope,
  message: ReturnedNewBotMessage & {
    readonly messageId: string;
    readonly clientActionId: string;
  },
  sentDraftId: string | null,
  onBack: () => void,
): void {
  const { epicId, userId, messageId, clientActionId } = message;
  refusedCreates.set(clientActionId, onBack);
  recordNewChatEditsSinceSend(epicId, userId, sentDraftId);
  const returned = returnDesktopDraftTake(scope, messageId, { clientActionId });
  if (returned !== "slot") {
    if (!desktopLandingSends()) newBotMessageBack(clientActionId);
    return;
  }
  const handBack = consumeMainDraftHandBack(messageId, clientActionId);
  showReturnedNewBotMessage(message, null, handBack?.returnedTo?.draftId);
  redrawNewBotBoxes(epicId);
  newBotMessageBack(clientActionId);
}
