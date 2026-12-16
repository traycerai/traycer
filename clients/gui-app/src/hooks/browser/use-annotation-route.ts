import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import type {
  BrowserAnnotationSetTargetChatLabelInput,
  BrowserAnnotationTargetOption,
} from "@traycer-clients/shared/platform/browser-annotation";
import type { BrowserViewTileKey } from "@traycer-clients/shared/platform/browser-view";
import {
  botBehindChat,
  preferredRecipient,
  taskRecipients,
  type Recipient,
  type RecipientsState,
} from "@/components/task-bots/recipients";
import { useLastUsedChatId } from "@/components/task-bots/use-send-to-recipients";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
} from "@/lib/task-bots/mascot-mark";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

export type AnnotationRoute = Omit<
  BrowserAnnotationSetTargetChatLabelInput,
  keyof BrowserViewTileKey
>;

const NO_ROUTE: AnnotationRoute = { targets: [], defaultChatId: null };

/**
 * Where a note on this browser's page can go: the task's recipients on the
 * browser's computer, whose agents are the ones that can open this browser,
 * and the one the Send to button names and Enter sends to. That is the chat
 * that last drove this browser, or the bot behind it when it is a worker, else
 * the recipient whose message box the person used last, else the first bot.
 */
export function useAnnotationRoute(input: {
  readonly epicId: string;
  readonly tileInstanceId: string;
  readonly browserHostId: string;
  readonly driverChatId: string | null;
}): AnnotationRoute {
  const sessionHostId = useEpicSessionHostId();
  const task = useMaybeTaskChats();
  const lastUsedChatId = useLastUsedChatId(input.epicId);
  const lastDriverChatId = useLastDriverChatId(
    input.tileInstanceId,
    input.driverChatId,
  );
  return useMemo(() => {
    if (task === null) return NO_ROUTE;
    const recipients = taskRecipients(
      task,
      sessionHostId,
      input.browserHostId,
    ).filter((recipient) => recipient.canReceive);
    const sendTo = preferredRecipient(recipients, [
      lastDriverChatId,
      lastDriverChatId === null ? null : botBehindChat(task, lastDriverChatId),
      lastUsedChatId,
    ]);
    return {
      targets: recipients.map((recipient) =>
        annotationTarget(recipient, recipient.chatId === lastUsedChatId),
      ),
      defaultChatId: sendTo?.chatId ?? null,
    };
  }, [
    input.browserHostId,
    lastDriverChatId,
    lastUsedChatId,
    sessionHostId,
    task,
  ]);
}

/**
 * The open task's chats, or `null` outside a task: a Start Page browser tab
 * belongs to none, and the tile reads its route there too.
 */
function useMaybeTaskChats(): RecipientsState | null {
  const handle = useMaybeOpenEpicHandle();
  const select = useShallow((state: OpenEpicState): RecipientsState => ({
    epicId: state.epicId,
    chats: state.chats,
    artifacts: state.artifacts,
    deletedArtifacts: state.deletedArtifacts,
    chatMigration: state.chatMigration,
  }));
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const getSnapshot = useCallback(
    () => (handle === null ? null : select(handle.store.getState())),
    [handle, select],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The chat that last drove this tile's browser. A driver that stops driving
 * leaves the browser to the person, so the note still goes where that work
 * was going.
 */
function useLastDriverChatId(
  tileInstanceId: string,
  driverChatId: string | null,
): string | null {
  const [remembered, setRemembered] = useState({
    tileInstanceId,
    chatId: driverChatId,
  });
  const rememberedChatId =
    remembered.tileInstanceId === tileInstanceId ? remembered.chatId : null;
  const lastDriverChatId = driverChatId ?? rememberedChatId;
  if (
    remembered.tileInstanceId !== tileInstanceId ||
    remembered.chatId !== lastDriverChatId
  ) {
    setRemembered({ tileInstanceId, chatId: lastDriverChatId });
  }
  return lastDriverChatId;
}

function annotationTarget(
  recipient: Recipient,
  lastUsed: boolean,
): BrowserAnnotationTargetOption {
  const { chatId, title: label } = recipient;
  if (recipient.kind === "thread") {
    return { kind: "thread", chatId, label, lastUsed };
  }
  return {
    kind: "bot",
    chatId,
    label,
    lastUsed,
    // The size the other Send to lists draw a bot's mascot at.
    mascot: drawMascotMark(
      chatMascot(chatId, recipient.appearance),
      16,
      MASCOT_AT_REST,
    ),
  };
}
