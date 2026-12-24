import { v4 as uuidv4 } from "uuid";
import { closeHostList } from "@/components/composer/use-sandbox-staging";
import { handOverComposerFocus } from "@/lib/composer/composer-focus-handover";
import { ownValue } from "@/lib/own-value";
import { endOpeningSend } from "@/lib/sandboxes/opening-send-ending";
import {
  afterOpeningComposed,
  openingTilePlace,
  replaceOpeningTile,
} from "@/lib/sandboxes/opening-tile-place";
import { closeEmptyNewBotBox } from "@/stores/epics/new-conversation-modal-open-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { addTypedToChatDraft } from "@/stores/home/pending-task-stores";
import {
  dropOpeningSend,
  readOpeningSend,
  returnsToOpeningTask,
  useOpeningSendStore,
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
  if (opening.typed !== null)
    addTypedToChatDraft(
      { epicId: opening.epicId, chatId, hostId, userId },
      opening.typed,
      opening.selection,
    );
  handOverComposerFocus(chatId);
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
  const now = usePendingSandboxSendStore.getState();
  settleOpeningSends(now, now);
  const stops = [
    usePendingSandboxSendStore.subscribe(settleOpeningSends),
    useEpicCanvasStore.subscribe(dropClosedNewBots),
  ];
  return () => stops.forEach((stop) => stop());
}

function dropClosedNewBots(): void {
  const openings = Object.entries(useOpeningSendStore.getState().byChatId);
  for (const [chatId, opening] of openings) {
    const { ended } = opening;
    if (ended === null || ended === "returning") continue;
    if (openingTilePlace(opening) !== null) continue;
    closeHostList(newConversationSurfaceKey(opening.epicId));
    dropOpeningSend(chatId);
  }
}

interface HeldSends {
  readonly sends: Readonly<Record<string, PendingSandboxSend>>;
}

function settleOpeningSends(state: HeldSends, previous: HeldSends): void {
  const openings = Object.entries(useOpeningSendStore.getState().byChatId);
  for (const [chatId, { sendId, epicId, ended }] of openings) {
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
