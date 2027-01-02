import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import {
  consumeMainDraftHandBack,
  desktopLandingSends,
  readDesktopChatDraftTakes,
  readDesktopDraftReturn,
  returnDesktopDraftTake,
} from "@/lib/persist/landing-sends-port";
import {
  type AccountWriteLifetime,
  accountWriteLifetimeCurrent,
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
  /** Its press's session; `onBack` runs only within it. */
  readonly lifetime: AccountWriteLifetime;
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
  if (sessionGoesOn(message.lifetime)) message.onBack();
}

/** Another window can be the one that saves a message refused here. */
export function noteNewBotMessagesBack(): void {
  for (const [clientActionId, message] of refusedCreates)
    if (message && (!sessionGoesOn(message.lifetime) || message.isBack()))
      newBotMessageBack(clientActionId);
}

/** No sign-out and no clear of the drafts since, this window's or main's. */
function sessionGoesOn(lifetime: AccountWriteLifetime): boolean {
  if (!accountWriteLifetimeCurrent(lifetime)) return false;
  const clears = currentDesktopClearRevision();
  return clears === null || clears === lifetime.clearRevision;
}

/**
 * Main forgets a send once its message is in a box or in Drafts. It also does
 * after a clear or a sign-out, which `sessionGoesOn` tells apart, and once the
 * message arrived, which one with an `onBack` never does.
 */
function messageIsBack(
  scope: ChatDraftSendScope,
  messageId: string,
  clientActionId: string,
): boolean {
  const returned = readDesktopDraftReturn(scope, messageId, clientActionId);
  return returned === "slot" || returned === "saved" || returned === "gone";
}

/**
 * Gives a refused message back to its task's New bot box. When the box holds
 * another draft by now, main hands it to `startHeldChatDraftTakes` for Drafts.
 * `onBack` is for a create known never to have left. It runs once the message
 * is back, unless the session of its press has ended. Another window can have
 * saved it before the refusal. A browser's box never let it go.
 */
export function returnRefusedNewBotMessage(
  scope: ChatDraftSendScope,
  message: ReturnedNewBotMessage & {
    readonly messageId: string;
    readonly clientActionId: string;
  },
  sentDraftId: string | null,
  lifetime: AccountWriteLifetime,
  onBack: () => void,
): void {
  const { epicId, userId, messageId, clientActionId } = message;
  recordNewChatEditsSinceSend(epicId, userId, sentDraftId);
  const returned = returnDesktopDraftTake(scope, messageId, { clientActionId });
  refusedCreates.set(clientActionId, {
    onBack,
    lifetime,
    isBack: () => messageIsBack(scope, messageId, clientActionId),
  });
  if (returned !== "slot") {
    if (!desktopLandingSends()) newBotMessageBack(clientActionId);
    // Main cannot say where a message is while it cannot read its takes.
    else if (readDesktopChatDraftTakes(scope.accountId) !== null)
      noteNewBotMessagesBack();
    return;
  }
  const handBack = consumeMainDraftHandBack(messageId, clientActionId);
  showReturnedNewBotMessage(message, null, handBack?.returnedTo?.draftId);
  redrawNewBotBoxes(epicId);
  newBotMessageBack(clientActionId);
}
