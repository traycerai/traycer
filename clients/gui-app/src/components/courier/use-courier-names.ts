import { useCallback } from "react";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { CHAT_FIND_MAX_IDS } from "@traycer/protocol/host/chat-find/schemas";
import type { ChatFindSearch } from "@/components/chat/chat-find-index";
import {
  useCourierChatScope,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import {
  courierDocumentDisplayInput,
  type CourierDocumentChange,
} from "@/components/courier/courier-documents";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { threadChipWords } from "@/components/courier/courier-thread-chip-words";
import { courierDocumentTitleIn } from "@/components/courier/use-courier-document-display";
import { exchangePeersSelector } from "@/components/courier/use-courier-exchange-peers";
import { mentionNamesFromOpenTasks } from "@/hooks/composer/use-mention-names-in-text";
import {
  threadPreviewLine,
  viewerThreadsAt,
} from "@/lib/bots-in-tasks/start-thread";
import { searchableLine } from "@/lib/find-engine/searchable-text";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { readCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** The chip of a thread started from a message: its title and its newest words. */
export interface CourierThreadWords {
  readonly threadId: string;
  readonly title: string;
  readonly newest: string;
}

/** What a bot conversation's quiet lines and thread chips say, beside their fixed words. */
export interface CourierNames {
  readonly botName: string | null;
  readonly ofChat: (chatId: string) => string;
  readonly ofDocument: (document: CourierDocumentChange) => string;
  /** The person's threads started from a message, as their chips show them. */
  readonly threadsFrom: (anchorId: string) => ReadonlyArray<CourierThreadWords>;
  /**
   * What an older message's record holds where a name `search` finds is drawn:
   * the id of the chat a line names, its own id over the chip of a thread.
   */
  readonly idsNamed: (search: ChatFindSearch) => string[];
}

/**
 * Reads them from what the window holds at the call: the caller does not draw
 * again when a title changes.
 */
export function useCourierNames(): () => CourierNames {
  const openTask = useMaybeOpenEpicHandle();
  // The session the lines draw their titles from, so a search matches what
  // they show.
  const indexSession = useArtifactIndexDisplaySession();
  const scope = useCourierChatScope();
  const botName = useReplyQuoteBot()?.botName ?? null;
  return useCallback(() => {
    const task =
      openTask === null ? null : taskAsDrawn(openTask.store.getState());
    const ofChat = (chatId: string): string => courierPeerNameIn(task, chatId);
    const threadsFrom: CourierNames["threadsFrom"] = (anchorId) =>
      task === null || scope === null
        ? []
        : threadWordsAt(task, scope, anchorId);
    return {
      botName,
      ofChat,
      threadsFrom,
      ofDocument: (document) =>
        courierDocumentTitleIn(
          task,
          indexSession,
          courierDocumentDisplayInput(document),
        ),
      idsNamed: ({ query, matchCase }) => {
        if (task === null || scope === null) return [];
        const peersIn = exchangePeersSelector(scope.chatId, scope.botChatId);
        const peers = peersIn(task);
        const isFound = (name: string): boolean =>
          findTextMatches(searchableLine(name), query, matchCase).length > 0;
        // A bot before its threads, which lines call by the bot's name too.
        const hasOwnName = (id: string): number => Number(peers.get(id) === id);
        const chats = Object.values(task.chats.byId).toSorted(
          (left, right) =>
            hasOwnName(right.id) - hasOwnName(left.id) ||
            right.updatedAt - left.updatedAt,
        );
        const ids = chats.flatMap(({ id, anchorMessageId = "" }) => {
          const named = peers.get(id);
          const chips = threadsFrom(anchorMessageId);
          return [
            named !== undefined && isFound(ofChat(named)) ? id : "",
            chips.some(({ title }) => isFound(title)) ? anchorMessageId : "",
          ];
        });
        return [...new Set(ids)]
          .filter((id) => id !== "")
          .slice(0, CHAT_FIND_MAX_IDS);
      },
    };
  }, [botName, indexSession, openTask, scope]);
}

function threadWordsAt(
  task: OpenEpicState,
  scope: CourierChatScope,
  anchorId: string,
): ReadonlyArray<CourierThreadWords> {
  return viewerThreadsAt(task.chats.byId, scope.botChatId, anchorId).map(
    (thread) => {
      const summary = readCourierThreadSummary({
        hostId: thread.hostId,
        chatId: thread.id,
      });
      const newestLine = mentionNamesFromOpenTasks(
        threadPreviewLine(summary?.newest?.text ?? ""),
        "dropped",
      );
      return { threadId: thread.id, ...threadChipWords(thread, newestLine) };
    },
  );
}
