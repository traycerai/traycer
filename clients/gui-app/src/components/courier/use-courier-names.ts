import { useCallback } from "react";
import {
  useCourierChatScope,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import {
  courierDocumentDisplayInput,
  type CourierDocumentChange,
} from "@/components/courier/courier-documents";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { courierDocumentTitleIn } from "@/components/courier/use-courier-document-display";
import { mentionNamesFromOpenTasks } from "@/hooks/composer/use-mention-names-in-text";
import {
  threadPreviewLine,
  threadPreviewTitle,
  viewerThreadsAt,
} from "@/lib/bots-in-tasks/start-thread";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { readCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** The chip of a thread started from a message: its title and its newest words. */
export interface CourierThreadWords {
  readonly threadId: string;
  readonly title: string;
  readonly newest: string;
}

/** What a bot conversation's quiet lines and thread chips say, beside their fixed words. */
export interface CourierNames {
  readonly ofChat: (chatId: string) => string;
  readonly ofDocument: (document: CourierDocumentChange) => string;
  /** The person's threads started from a message, as their chips show them. */
  readonly threadsFrom: (anchorId: string) => ReadonlyArray<CourierThreadWords>;
}

/**
 * Reads them from what the window holds at the call: the caller does not draw
 * again when a title changes.
 */
export function useCourierNames(): () => CourierNames {
  const openTask = useMaybeOpenEpicHandle();
  const indexSession = useArtifactIndexSession();
  const scope = useCourierChatScope();
  return useCallback(() => {
    const task = openTask === null ? null : openTask.store.getState();
    return {
      ofChat: (chatId) => courierPeerNameIn(task, chatId),
      ofDocument: (document) =>
        courierDocumentTitleIn(
          task,
          indexSession,
          courierDocumentDisplayInput(document),
        ),
      threadsFrom: (anchorId) =>
        task === null || scope === null
          ? []
          : threadWordsAt(task, scope, anchorId),
    };
  }, [indexSession, openTask, scope]);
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
      return {
        threadId: thread.id,
        title: displayTitle(thread.title, "thread"),
        newest: threadPreviewTitle(
          mentionNamesFromOpenTasks(
            threadPreviewLine(summary?.newest?.text ?? ""),
            "dropped",
          ),
        ),
      };
    },
  );
}
