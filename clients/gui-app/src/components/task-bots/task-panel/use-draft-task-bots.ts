import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import {
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useFrontBotTile } from "./use-task-bots";
import type { TaskBotSummary } from "./task-bots-model";

/** A New bot tab of the task, whose bot the task's records do not have yet. */
export interface DraftTaskBot {
  readonly tile: ChatDraftTileRef;
  /** The id its bot is created with, which draws its mascot. */
  readonly chatId: string;
  /** Its first message is on its way, or at its bot already. */
  readonly sent: boolean;
}

/**
 * The New bot tabs open in the task's view tab `tabId`, oldest first, without
 * those whose bot is among `bots`.
 */
export function useDraftTaskBots(
  epicId: string,
  tabId: string,
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<DraftTaskBot> {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const tiles = useEpicCanvasStore(
    useShallow((state) =>
      Object.values(state.canvasByTabId[tabId]?.tilesByInstanceId ?? {}).filter(
        (ref): ref is ChatDraftTileRef => ref?.type === "chat-draft",
      ),
    ),
  );
  const drafts = useChatDrafts(
    useShallow((state) => tiles.map((tile) => state.get(tile.id))),
  );
  const sentChats = useInitialChatHandoffStore(
    useShallow((state) => tiles.map(({ id }) => state.sentDrafts.get(id))),
  );
  // A tab behind another one reads its own draft only once it is shown.
  const unread = tiles
    .filter((_, index) => drafts[index] === undefined)
    .map((tile) => tile.id)
    .join("\n");
  useEffect(() => {
    if (userId === null || unread.length === 0) return;
    for (const id of unread.split("\n"))
      void readChatDraft(userId, id).catch(() => undefined);
  }, [unread, userId]);
  return useMemo(() => {
    const listed = new Set(bots.map((bot) => bot.chat.id));
    const seen = new Set<string>();
    return tiles.flatMap((tile, index): DraftTaskBot[] => {
      const draft = drafts[index];
      if (
        draft === undefined ||
        !startsBotOf(draft, epicId, userId) ||
        seen.has(draft.id)
      )
        return [];
      const sent = sentForDraft(sentChats[index], draft);
      const chatId = sent?.chatId ?? draft.chatId;
      if (listed.has(chatId)) return [];
      seen.add(draft.id);
      return [
        {
          tile,
          chatId,
          sent: draft.destination !== null || sent !== undefined,
        },
      ];
    });
  }, [bots, drafts, epicId, sentChats, tiles, userId]);
}

function startsBotOf(
  draft: ChatDraft,
  epicId: string,
  userId: string | null,
): boolean {
  return (
    draft.thread === null && draft.epicId === epicId && draft.userId === userId
  );
}

function sentForDraft(
  sent: InitialChatHandoff | undefined,
  draft: ChatDraft,
): InitialChatHandoff | undefined {
  return sent?.userId === draft.userId &&
    sent.epicId === draft.epicId &&
    sent.status !== "failed" &&
    sent.hostId !== null
    ? sent
    : undefined;
}

/** The record replaces the draft row before the pane adopts the chat.
 * Only the highlight follows it. Commands still see a draft tile. */
export function useFrontSentBot(
  epicId: string,
  tabId: string,
): InitialChatHandoff | null {
  const front = useFrontBotTile(tabId);
  const id = front?.type === "chat-draft" ? front.id : null;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const draft = useChatDrafts((state) =>
    id === null ? undefined : state.get(id),
  );
  const sent = useInitialChatHandoffStore((state) =>
    draft === undefined
      ? undefined
      : sentForDraft(state.sentDrafts.get(draft.id), draft),
  );
  return draft && sent && startsBotOf(draft, epicId, userId) ? sent : null;
}

export function useFrontSentBotId(
  epicId: string,
  tabId: string,
  bots: ReadonlyArray<TaskBotSummary>,
): string | null {
  const sent = useFrontSentBot(epicId, tabId);
  if (!sent) return null;
  return (
    bots.find(
      ({ chat }) =>
        chat.id === sent.chatId &&
        chat.ownedByViewer &&
        chat.userId === sent.userId &&
        chat.hostId === sent.hostId,
    )?.chat.id ?? null
  );
}
