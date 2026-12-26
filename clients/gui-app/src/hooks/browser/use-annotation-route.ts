import { useMemo, useState } from "react";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore, useTaskTiles } from "@/stores/epics/canvas/store";
import { useKnownChatTileOwnersRevision } from "@/lib/chats/known-chat-tile-owner";
import { displayTitle } from "@/lib/display-title";
import { create, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import type {
  BrowserAnnotationSetTargetChatLabelInput,
  BrowserAnnotationTargetOption,
} from "@traycer-clients/shared/platform/browser-annotation";
import type { BrowserViewTileKey } from "@traycer-clients/shared/platform/browser-view";
import {
  botBehindChat,
  preferredRecipient,
  recipientsInBotOrder,
  taskRecipients,
  type Recipient,
  type RecipientsState,
} from "@/components/task-bots/recipients";
import { useLastUsedChatId } from "@/components/task-bots/use-send-to-recipients";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
} from "@/lib/task-bots/mascot-mark";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";

export type AnnotationRoute = Omit<
  BrowserAnnotationSetTargetChatLabelInput,
  keyof BrowserViewTileKey
>;

/**
 * The task's store where no task is open: a Start Page browser tab belongs to
 * none, and the tile reads its route there too. With no session nobody can
 * receive, so it holds nothing.
 */
const noTask = create<RecipientsState>()(() => ({
  epicId: "",
  chats: EMPTY_CHATS_SLICE,
  chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
}));

/**
 * Where a note on this browser's page can go: the task's recipients on the
 * browser's computer, whose agents are the ones that can open this browser,
 * and the one the Send to button names and Enter sends to. That is the chat
 * that last drove this browser, or the bot behind it when it is a worker, else
 * the recipient whose message box the person used last, else the first bot.
 * The list shows the bots in the person's Bots order, drafts last.
 */
export function useAnnotationRoute(input: {
  readonly epicId: string;
  readonly tileInstanceId: string;
  readonly browserHostId: string;
  readonly driverChatId: string | null;
}): AnnotationRoute {
  const sessionHostId = useEpicSessionHostId();
  const userId = useAuthStore((s) => s.profile?.userId);
  const open = useEpicCanvasStore(
    useShallow((s) =>
      Object.values(s.canvasByTabId).flatMap((canvas) =>
        Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
          tile?.type === "chat-draft" ? [tile.id] : [],
        ),
      ),
    ),
  );
  const drafts = useChatDrafts(
    useShallow((state) => {
      const targets = new Map<string, "bot" | "thread">();
      for (const id of open) {
        const draft = state.get(id);
        if (
          draft &&
          draft.epicId === input.epicId &&
          draft.userId === userId &&
          draft.hostId === input.browserHostId &&
          draft.submission === null
        ) {
          targets.set(id, draft.thread === null ? "bot" : "thread");
        }
      }
      return targets;
    }),
  );
  const task = useStore(
    useMaybeOpenEpicHandle()?.store ?? noTask,
    useShallow((state: RecipientsState): RecipientsState => ({
      epicId: state.epicId,
      chats: state.chats,
      chatMigration: state.chatMigration,
    })),
  );
  const lastUsedChatId = useLastUsedChatId(input.epicId);
  const order = useTaskBotOrder(input.epicId);
  const lastDriverChatId = useLastDriverChatId(
    input.tileInstanceId,
    input.driverChatId,
  );
  const tiles = useTaskTiles(input.epicId);
  const tabOwners = useKnownChatTileOwnersRevision();
  const route = useMemo((): AnnotationRoute => {
    // A chat that opens as a copy beside another tab has no message box.
    void tiles;
    void tabOwners;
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
      targets: [
        ...recipientsInBotOrder(recipients, order).map((recipient) =>
          annotationTarget(recipient, recipient.chatId === lastUsedChatId),
        ),
        ...Array.from(drafts, ([chatId, kind]) => {
          return annotationTarget(
            {
              kind,
              chatId,
              title: displayTitle("", kind),
              appearance: null,
              canReceive: true,
            },
            false,
          );
        }),
      ],
      defaultChatId: sendTo?.chatId ?? null,
    };
  }, [
    input.browserHostId,
    drafts,
    lastDriverChatId,
    lastUsedChatId,
    order,
    sessionHostId,
    tabOwners,
    task,
    tiles,
  ]);
  // A chat's record is re-made on every streamed reply, and with it the task's
  // chats and this route. The page rebuilds its list, closing it, on every
  // route it is sent, so only a route that says something new may reach it.
  return useStableValue(route, jsonValuesEqual);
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
