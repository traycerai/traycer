import { use, useMemo, useState } from "react";
import type { ChatDockCompactChipModel } from "@/components/chat/chat-dock-compact-context";
import {
  isWaitingPersonSend,
  queueSummary,
} from "@/components/chat/chat-queue-utils";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemClientActionId } from "@/stores/chats/optimistic-queue";

/**
 * The Message queue's chip: how many messages wait, or `null` with none.
 *
 * Its count takes the attention tone while a closed list would hide something
 * the person has to know: the queue is paused, or whether a message was sent
 * could not be checked.
 */
export function useChatQueueChip(input: {
  readonly queue: ChatSessionState["queue"];
  readonly hotspotRef: ((node: HTMLElement | null) => void) | null;
}): ChatDockCompactChipModel | null {
  const { items, status } = input.queue;
  const { unconfirmedSendActionIds } = use(QueuedMessageStagesContext);
  const arrivals = usePersonSendArrivals(
    items.filter(isWaitingPersonSend).length,
  );
  const { hotspotRef } = input;
  // Kept while nothing it says changes: the strip it stands in is a context
  // the message box reads.
  return useMemo(() => {
    if (items.length === 0) return null;
    const summary = queueSummary(items);
    const paused = status === "paused";
    const unconfirmed = items.some((item) => {
      const actionId = optimisticQueuedItemClientActionId(item.queueItemId);
      return actionId !== null && unconfirmedSendActionIds.has(actionId);
    });
    const facts = [summary];
    if (paused) facts.push("paused");
    if (unconfirmed) facts.push("couldn't check whether one was sent");
    return {
      section: "queue",
      glyph: "queue",
      hotspotRef,
      working: false,
      tone: paused || unconfirmed ? "attention" : "default",
      text: `${items.length}`,
      lineDeltas: null,
      awake: false,
      label: `Message queue. ${facts.join(", ")}.`,
      detail: facts.join(" · "),
      // Every message a person queues rings, since a closed list shows them
      // nothing else; a run of replies from agents only moves the count.
      pulseToken: `queue:${arrivals}`,
    };
  }, [items, status, unconfirmedSendActionIds, arrivals, hotspotRef]);
}

/** How many times the number of messages people have waiting has gone up. */
function usePersonSendArrivals(count: number): number {
  const [seen, setSeen] = useState({ count, arrivals: 0 });
  if (seen.count === count) return seen.arrivals;
  const arrivals = seen.arrivals + (count > seen.count ? 1 : 0);
  setSeen({ count, arrivals });
  return arrivals;
}
