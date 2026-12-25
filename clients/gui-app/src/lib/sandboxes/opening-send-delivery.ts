import { v4 as uuidv4 } from "uuid";
import { closeHostList } from "@/components/composer/use-sandbox-staging";
import { handOverComposerFocus } from "@/lib/composer/composer-focus-handover";
import { dropEmptyNewBotPick } from "@/lib/composer/new-bot-pick";
import { ownValue } from "@/lib/own-value";
import {
  draftOwnerLifetimeCurrent,
  subscribeDraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { endOpeningSend } from "@/lib/sandboxes/opening-send-ending";
import {
  afterOpeningComposed,
  endedAsNewBotBox,
  openingTilePlace,
  replaceOpeningTile,
} from "@/lib/sandboxes/opening-tile-place";
import { dropTypedCopy } from "@/lib/sandboxes/opening-typed-copy";
import { readReturnedStartPageDraft } from "@/lib/sandboxes/take-returned-draft";
import {
  closeEmptyNewBotBox,
  useNewConversationModalOpenStore,
  type NewConversationModalOpenRequest,
} from "@/stores/epics/new-conversation-modal-open-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { addTypedToChatDraft } from "@/stores/home/pending-task-stores";
import {
  dropOpeningSend,
  markReturnedDraftSeen,
  readOpeningSend,
  returnsToOpeningTask,
  useOpeningSendStore,
  type OpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * The first message was taken by `chat`'s computer: what was typed meanwhile
 * becomes the chat's draft, whether or not the opening tile is still open,
 * and the chat's own tile takes the opening tile's place. Nothing for a chat
 * this window holds no opening of, or has delivered.
 */
export function deliverOpeningSend(chat: {
  readonly chatId: string;
  readonly hostId: string;
  readonly userId: string | null;
}): void {
  const { chatId, hostId, userId } = chat;
  const opening = readOpeningSend(chatId);
  if (opening === null) return;
  const dropCopy = (): void => dropTypedCopy(opening);
  if (opening.typed === null) dropCopy();
  else
    addTypedToChatDraft(
      { epicId: opening.epicId, chatId, hostId, userId },
      opening.typed,
      opening.selection,
      dropCopy,
    );
  handOverComposerFocus(chatId, chatId);
  const tile = openingTilePlace(opening);
  if (tile !== null)
    replaceOpeningTile(tile, {
      type: "chat",
      id: chatId,
      instanceId: uuidv4(),
      hostId,
    });
  dropOpeningSend(chatId);
}

/**
 * Follows each opening's held send, whichever window drives it: one that was
 * delivered hands its opening over to the chat, and one that ended with no
 * chat ends it. An opening is recorded once its send is held. From then on
 * the opening is its tile's, and goes with it.
 */
export function followOpeningSends(): () => void {
  noteReturnedDrafts();
  const now = usePendingSandboxSendStore.getState();
  settleOpeningSends(now, now);
  const stops = [
    // Before its send ends: gone by then, the draft is told from one to come.
    useLandingDraftStore.subscribe(noteReturnedDrafts),
    usePendingSandboxSendStore.subscribe(settleOpeningSends),
    useEpicCanvasStore.subscribe(dropClosedNewBots),
    useNewConversationModalOpenStore.subscribe(closeLeftHostList),
    subscribeDraftOwnerLifetime(dropClearedOpenings),
  ];
  return () => stops.forEach((stop) => stop());
}

function openings(): ReadonlyArray<[string, OpeningSend]> {
  return Object.entries(useOpeningSendStore.getState().byChatId);
}

function noteReturnedDrafts(): void {
  for (const [chatId, { sendId, returnedDraftSeen }] of openings())
    if (!returnedDraftSeen && readReturnedStartPageDraft(sendId) !== null)
      markReturnedDraftSeen(chatId);
}

/** A tile with no record leaves its pane by itself. */
function dropClearedOpenings(): void {
  for (const [chatId, { drafts }] of openings())
    if (!draftOwnerLifetimeCurrent(drafts)) dropOpeningSend(chatId);
}

/** A host list asked for in a dialog goes with it: the next one opens without it. */
function closeLeftHostList(
  { request }: OpenRequest,
  { request: left }: OpenRequest,
): void {
  if (left !== null && request?.epicId !== left.epicId)
    closeHostList(newConversationSurfaceKey(left.epicId));
}

interface OpenRequest {
  readonly request: NewConversationModalOpenRequest | null;
}

interface OpenTabs {
  readonly openTabOrder: readonly string[];
}

function dropClosedNewBots(now: OpenTabs, before: OpenTabs): void {
  for (const [chatId, opening] of openings()) {
    if (!endedAsNewBotBox(opening)) continue;
    const place = openingTilePlace(opening);
    const leftWithTab =
      place !== null &&
      before.openTabOrder.includes(place.tabId) &&
      !now.openTabOrder.includes(place.tabId);
    if (place !== null && !leftWithTab) continue;
    closeHostList(newConversationSurfaceKey(opening.epicId));
    dropEmptyNewBotPick(opening.epicId);
    // A closed task tab keeps its tiles, for when it is opened again.
    if (place === null) dropOpeningSend(chatId);
  }
}

interface HeldSends {
  readonly sends: Readonly<Record<string, PendingSandboxSend>>;
}

function settleOpeningSends(state: HeldSends, previous: HeldSends): void {
  for (const [chatId, { sendId, epicId, ended }] of openings()) {
    if (ended !== null) continue;
    const held = ownValue(state.sends, sendId) ?? null;
    if (held !== null && held.delivery === null) {
      if (held.returnRequested !== undefined && returnsToOpeningTask(held))
        closeEmptyNewBotBox(epicId, held.userId);
      continue;
    }
    const last = held ?? ownValue(previous.sends, sendId) ?? null;
    afterOpeningComposed(chatId, () => {
      // It can move on while a word is composed; one delivered and forgotten
      // since was still delivered.
      const now = readPendingSandboxSend(sendId);
      const send = now ?? last;
      if (send !== null && send.delivery !== null)
        deliverOpeningSend({
          chatId,
          hostId: send.delivery.hostId,
          userId: send.userId,
        });
      else if (now === null) endOpeningSend(chatId, send);
    });
  }
}
