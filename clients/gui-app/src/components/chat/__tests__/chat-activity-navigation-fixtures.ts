import { issueMessage } from "@/components/courier/__tests__/issue-message-fixture";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { bubbleRow, sendTool } from "./chat-messages-old-history-helpers";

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
