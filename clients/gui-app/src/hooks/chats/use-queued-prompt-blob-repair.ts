import {
  blobClientOnPress,
  useWritePress,
  writePressEnded,
} from "@/hooks/use-write-press";
import { useEffect } from "react";
import { toast } from "sonner";
import { queuedPreparationFailureFromEventMetadata } from "@traycer/protocol/persistence/epic/chat-events";
import type { OpenChatQueueState } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  currentDraftBlobOwnerId,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { repairQueuedPromptBlobs } from "@/lib/drafts/queued-prompt-blob-repair";
import type { OpenChatEvent } from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * What this arm reads of the queue, and nothing more: whether it is paused, and
 * which items are still in it.
 *
 * Structural rather than `ChatQueueState` itself - the real state is assignable
 * to it - so the arm cannot quietly start depending on a queued item's message,
 * sender or settings, and so a test can state the two facts that matter without
 * standing up a full `ChatQueuedItem` it would then have to keep in sync.
 */
export interface QueueRepairView {
  readonly status: OpenChatQueueState["status"];
  readonly items: ReadonlyArray<{ readonly queueItemId: string }>;
}

// Events replay across reconnects and remounts. Each item gets one successful
// upload so a repeated refusal cannot trigger an endless repair cycle.
const handledEvents = new Set<string>();
const attemptedItems = new Set<string>();

export function resetQueuedPromptBlobRepairForTests(): void {
  handledEvents.clear();
  attemptedItems.clear();
}

function repairKey(eventId: string, queueItemId: string): string {
  return `${eventId}\0${queueItemId}`;
}

// The host owns delivery. An upload only restores the bytes requested by a
// queued preparation failure. Cancellation and newer holds remain authoritative.
export function useQueuedPromptBlobRepair(input: {
  readonly hostId: string;
  readonly client: DraftBlobClient | null;
  readonly events: ReadonlyArray<OpenChatEvent>;
  readonly queue: QueueRepairView;
  readonly canAct: boolean;
}): void {
  const { hostId, client, events, queue, canAct } = input;
  const takeWritePress = useWritePress();
  useEffect(() => {
    if (client === null || !canAct || queue.status !== "paused") return;
    for (const event of events) {
      if (event.type !== "send.failed") continue;
      const failure = queuedPreparationFailureFromEventMetadata(event.metadata);
      if (failure?.code !== "MISSING_ATTACHMENT_BYTES") continue;
      const id = failure.queueItemId;
      if (!queue.items.some((item) => item.queueItemId === id)) continue;
      const key = repairKey(event.eventId, id);
      if (handledEvents.has(key)) continue;
      handledEvents.add(key);
      if (attemptedItems.has(id)) {
        toast.error("Couldn't attach an image");
        continue;
      }
      // Claim before the first await. A second refusal can arrive during a put.
      attemptedItems.add(id);
      const press = takeWritePress();
      const failed = (): void => {
        attemptedItems.delete(id);
        if (!writePressEnded(press)) toast.error("Couldn't attach an image");
      };
      void repairQueuedPromptBlobs({
        hostId,
        client: blobClientOnPress(press, client),
        missingHashes: failure.missingHashes,
        ownerUserId: currentDraftBlobOwnerId(),
      }).then((verdict) => {
        if (verdict !== "repaired" || writePressEnded(press)) failed();
      }, failed);
    }
  }, [canAct, client, events, hostId, queue, takeWritePress]);
}
