import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { useEffect } from "react";
import {
  externalSenderName,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { webhookRequestParts } from "@/components/chat/segments/webhook/webhook-request-parts";
import {
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import type {
  ChatMessage,
  MessageSegment,
  TextSegment,
} from "@/stores/composer/chat-store";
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

/** Who an outside message is from and what it says, for the chip's one line. */
function externalLine(
  external: NonNullable<ChatMessage["externalMessage"]>,
  content: string,
): { readonly name: string; readonly text: string } {
  if (external.webhook === undefined) {
    return { name: externalSenderName(external.sender), text: content };
  }
  const { name, title } = webhookRequestParts(external.webhook);
  return { name, text: title };
}

function isThreadReply(segment: MessageSegment): segment is TextSegment {
  return (
    segment.kind === "text" &&
    isReplyBubble(segment) &&
    segment.markdown.trim().length > 0
  );
}

/**
 * The messages a thread's conversation draws: each of the person's messages
 * and each of the bot's bubbles, in order, with the newest of them. The count is known only
 * when `complete`, every row of the transcript being loaded.
 */
export function courierThreadSummary(
  messages: ReadonlyArray<ChatMessage>,
  judgingApprovalIds: ReadonlySet<string>,
  complete: boolean,
): CourierThreadSummary {
  let count = 0;
  let newest: CourierThreadNewest | null = null;
  // A line naming other bots is no message, so none is drawn here, nor is a
  // note of what happened in a place outside.
  for (const row of projectCourierTranscript({
    messages,
    judgingApprovalIds,
    exchangePeers: NO_EXCHANGE_PEERS,
  })) {
    if (isExternalNoteLine(row)) continue;
    if (row.role === "user") {
      count += 1;
      const external = row.externalMessage;
      if (external !== undefined) {
        const { name, text } = externalLine(external, row.content);
        // Admission time, not the vendor clock: the chip's instant is where
        // the row sits in the thread, and a late event must not rewind it.
        newest = {
          author: "external",
          sender: { userId: "", name, avatarUrl: null },
          text,
          at: row.createdAt,
        };
        continue;
      }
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
      if (!isThreadReply(segment)) continue;
      count += 1;
      newest = {
        author: "bot",
        sender: null,
        text: segment.markdown,
        at: courierSegmentTime(segment) ?? row.completedAt ?? row.createdAt,
      };
    }
  }
  return {
    count: complete ? count : null,
    newest,
    hasHistory: messages.length > 0,
  };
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
  /** `null` off the windowed line, where `messages` is the whole transcript. */
  readonly transcriptWindow: TranscriptWindow | null;
}): void {
  const { loaded, messages, judgingApprovalIds, transcriptWindow } = input;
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
        transcriptWindow === null || unhydratedRowCount(transcriptWindow) === 0,
      ),
    );
  }, [chatId, hostId, judgingApprovalIds, loaded, messages, transcriptWindow]);
}
