import { issueMessage } from "@/components/courier/__tests__/issue-message-fixture";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  bubbleRow,
  sendTool,
  userRow,
} from "./chat-messages-old-history-helpers";

export function activityArrival(index: number): ChatMessage {
  const title = `Incident ${String(index)}`;
  const issue = issueMessage(index, `CHECKOUT-${String(index)}`, 100 + index);
  const external = issue.externalMessage;
  if (!external?.event) throw new Error("Expected an issue");
  return {
    ...issue,
    content: title,
    externalMessage: { ...external, event: { ...external.event, title } },
  };
}

/** The same row as a message somebody wrote in a service, not an event. */
export function activityPost(index: number): ChatMessage {
  return {
    ...activityArrival(index),
    externalMessage: {
      sender: { displayName: "Grace", provider: "slack" },
      replyable: true,
      late: false,
    },
  };
}

export function activityNote(index: number): ChatMessage {
  const row = bubbleRow(index, "A note for you", 110, false);
  return {
    ...row,
    outsideInputs: {
      origins: undefined,
      byRow: new Map([[row.id, { outsideOnly: true, target: "message-0" }]]),
    },
    segments: [
      {
        ...sendTool("diagnosis", "A note for you"),
        startedAt: 110,
        reading: "skippable",
        answersEvent: { messageId: "message-0" },
      },
    ],
  };
}

/** Enough rows to scroll away from the activity after them. */
export const ROWS_BEFORE_ACTIVITY: readonly ChatMessage[] = Array.from(
  { length: 22 },
  (_, index) => userRow(index, "Before", index),
);

export function indexedIssue(row: ChatMessage): RowSkeletonEntry {
  if (!row.externalMessage) throw new Error("Missing issue");
  const outside = outsideArrival(row.externalMessage, row.id, "unknown");
  if (!outside) throw new Error("Missing arrival");
  return {
    ...skeletonEntry(row.id),
    role: "user",
    preview: row.content,
    outside,
  };
}
