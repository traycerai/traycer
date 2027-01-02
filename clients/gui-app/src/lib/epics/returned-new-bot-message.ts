import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import {
  consumeMainDraftHandBack,
  desktopLandingSends,
  readDesktopDraftReturn,
  returnDesktopDraftTake,
} from "@/lib/persist/landing-sends-port";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
} from "@/lib/persist/preference-storage";
import {
  type ReturnedNewBotMessage,
  showReturnedNewBotMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { recordNewChatEditsSinceSend } from "@/stores/epics/new-conversation-modal-store";
import { redrawNewBotBoxes } from "@/stores/sandboxes/opening-send-store";

interface ReturningMessage {
  readonly onBack: () => void;
  /** Whether main has put it in the box, or a window has saved it to Drafts. */
  readonly isBack: () => boolean;
}

/**
 * By the action that sent them, the creates this window heard a refusal of,
 * each with its message until that is back.
 */
const refusedCreates = new Map<string, ReturningMessage | null>();

export function newBotCreateRefused(clientActionId: string): boolean {
  return refusedCreates.has(clientActionId);
}

/** Its message is back, in the New bot box or in Drafts. */
export function newBotMessageBack(clientActionId: string): void {
  const message = refusedCreates.get(clientActionId);
  if (!message) return;
  refusedCreates.set(clientActionId, null);
  message.onBack();
}

/** Another window can be the one that saves a message refused here. */
export function noteNewBotMessagesBack(): void {
  for (const [clientActionId, message] of refusedCreates)
    if (message?.isBack()) newBotMessageBack(clientActionId);
}

/**
 * Main forgets a send once its message is in a box or in Drafts, and also when
 * the person clears the drafts or signs out: then nothing is back.
 */
function messageIsBack(
  scope: ChatDraftSendScope,
  messageId: string,
  clientActionId: string,
): () => boolean {
  const lifetime = captureAccountWriteLifetime();
  const clearRevision = currentDesktopClearRevision();
  return () => {
    const returned = readDesktopDraftReturn(scope, messageId, clientActionId);
    return (
      (returned === "slot" || returned === "saved" || returned === "gone") &&
      accountWriteLifetimeCurrent(lifetime) &&
      currentDesktopClearRevision() === clearRevision
    );
  };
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
  recordNewChatEditsSinceSend(epicId, userId, sentDraftId);
  const returned = returnDesktopDraftTake(scope, messageId, { clientActionId });
  const mainHasIt = returned === "displaced" || returned === "held";
  refusedCreates.set(clientActionId, {
    onBack,
    isBack: mainHasIt
      ? messageIsBack(scope, messageId, clientActionId)
      : () => false,
  });
  if (returned !== "slot") {
    if (!desktopLandingSends()) newBotMessageBack(clientActionId);
    return;
  }
  const handBack = consumeMainDraftHandBack(messageId, clientActionId);
  showReturnedNewBotMessage(message, null, handBack?.returnedTo?.draftId);
  redrawNewBotBoxes(epicId);
  newBotMessageBack(clientActionId);
}
