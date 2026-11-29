import { useEffect } from "react";
import {
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  isTailHydrated,
  unhydratedRowCount,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  publishCourierThreadSummary,
  type CourierThreadKey,
  type CourierThreadNewest,
  type CourierThreadSummary,
} from "@/stores/courier/courier-thread-summary-store";

/**
 * The messages a thread's conversation draws: each of the person's messages
 * and each of the bot's bubbles, in order, with the newest of them. The count is known only
 * when `complete`, every row of the transcript being loaded.
 */
export function courierThreadSummary(
  messages: ReadonlyArray<ChatMessage>,
  judgingApprovalIds: ReadonlySet<string>,
  working: boolean,
  complete: boolean,
): CourierThreadSummary {
  let count = 0;
  let newest: CourierThreadNewest | null = null;
  for (const row of projectCourierTranscript({
    messages,
    judgingApprovalIds,
    working,
  })) {
    if (row.role === "user") {
      count += 1;
      // A user row names its sender only when another person wrote it.
      const userId = row.senderUserId;
      newest = {
        author: userId === undefined ? "you" : "someone",
        sender:
          userId === undefined
            ? null
            : {
                userId,
                name: row.senderLabel ?? "",
                avatarUrl: row.senderAvatarUrl ?? null,
              },
        text: row.content,
        at: row.sentAt ?? row.createdAt,
      };
      continue;
    }
    for (const segment of row.segments) {
      if (segment.kind !== "text" || segment.markdown.trim().length === 0) {
        continue;
      }
      count += 1;
      newest = {
        author: "bot",
        sender: null,
        text: segment.markdown,
        at: courierSegmentTime(segment) ?? row.completedAt ?? row.createdAt,
      };
    }
  }
  return { count: complete ? count : null, newest };
}

/**
 * Keeps this thread's chip in step with the conversation drawn here, once
 * the conversation and its newest rows are loaded.
 */
export function usePublishCourierThreadSummary(input: {
  /** `null` for a chat that is not a thread. */
  readonly key: CourierThreadKey | null;
  readonly loaded: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly judgingApprovalIds: ReadonlySet<string>;
  readonly working: boolean;
  /** `null` off the windowed line, where `messages` is the whole transcript. */
  readonly transcriptWindow: TranscriptWindow | null;
}): void {
  const { loaded, messages, judgingApprovalIds, working, transcriptWindow } =
    input;
  const hostId = input.key?.hostId ?? null;
  const chatId = input.key?.chatId ?? null;
  useEffect(() => {
    if (chatId === null || !loaded) return;
    if (transcriptWindow !== null && !isTailHydrated(transcriptWindow)) return;
    publishCourierThreadSummary(
      { hostId, chatId },
      courierThreadSummary(
        messages,
        judgingApprovalIds,
        working,
        transcriptWindow === null || unhydratedRowCount(transcriptWindow) === 0,
      ),
    );
  }, [
    chatId,
    hostId,
    judgingApprovalIds,
    loaded,
    messages,
    transcriptWindow,
    working,
  ]);
}
