import { useEffect } from "react";
import {
  courierSegmentTime,
  isCourierPersonSegment,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  publishCourierThreadSummary,
  type CourierThreadNewest,
  type CourierThreadSummary,
} from "@/stores/courier/courier-thread-summary-store";

/**
 * The messages a thread's conversation draws: each of the person's messages
 * and each bubble, in order, with the newest of them.
 */
export function courierThreadSummary(
  messages: ReadonlyArray<ChatMessage>,
): CourierThreadSummary {
  let count = 0;
  let newest: CourierThreadNewest | null = null;
  for (const row of projectCourierTranscript({ messages })) {
    if (row.role === "user") {
      count += 1;
      newest = {
        mine: true,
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
        mine: isCourierPersonSegment(segment),
        text: segment.markdown,
        at: courierSegmentTime(segment) ?? row.completedAt ?? row.createdAt,
      };
    }
  }
  return { count, newest };
}

/** Keeps this thread's chip in step with the conversation drawn here. */
export function usePublishCourierThreadSummary(
  chatId: string,
  messages: ReadonlyArray<ChatMessage>,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled) return;
    publishCourierThreadSummary(chatId, courierThreadSummary(messages));
  }, [chatId, enabled, messages]);
}
