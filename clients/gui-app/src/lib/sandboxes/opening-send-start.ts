import { v4 as uuidv4 } from "uuid";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { displayTitle } from "@/lib/display-title";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import { recordOpeningSend } from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * Records a held send and answers the one tile that may draw it. The tile goes
 * into a pane after this call: one with no record leaves its pane.
 */
export function openingTileOf(
  send: PendingSandboxSend,
): Omit<ChatOpeningTileRef, "name"> {
  const { id: sendId, epicId, content, settings, createdAt } = send;
  const instanceId = uuidv4();
  recordOpeningSend({
    sendId,
    epicId,
    instanceId,
    content,
    settings,
    accountFollowsDefault: send.accountFollowsDefault,
    createdAt,
    typed: null,
    selection: null,
  });
  return {
    type: "chat-opening",
    id: pendingSandboxSendChatId(sendId),
    instanceId,
    hostId: UNKNOWN_HOST_PLACEHOLDER,
  };
}

/**
 * Fills a new task's tab with its first message's chat. Nothing where the send
 * is over already, or where the tab did not open: it can be refused, or wait
 * for the window's tabs to load. The strip shows the message there.
 */
export function showNewTaskOpening(sendId: string, tabId: string): void {
  const send = readPendingSandboxSend(sendId);
  if (send === null || send.delivery !== null) return;
  const canvas = useEpicCanvasStore.getState();
  if (canvas.tabsById[tabId]?.epicId !== send.epicId) return;
  canvas.prepareSeedBotTabsFocusTarget(tabId, null, [
    { ...openingTileOf(send), name: displayTitle("", "bot") },
  ]);
}
