import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type {
  OpenContentBlock,
  OpenMessage,
  OpenRuntimeEvent,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatQueueState,
  OpenChatWindowedSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Message } from "../client";

function assistantText(blocks: OpenContentBlock[]): string {
  return blocks
    .flatMap((block) =>
      block.type === "text" && !block.parentBlockId ? [block.text] : [],
    )
    .join("\n\n");
}

// A same-epoch snapshot may contain only changed rows, or no rows at all.
// Keep the recent text and just the blocks needed for the next streaming delta.
export class Transcript {
  private readonly rows = new Map<string, Message>();
  private queued: Message[] = [];
  private epoch: number | null = null;
  private active: {
    turnId: string;
    id: string;
    blocks: OpenContentBlock[];
  } | null = null;

  constructor(private readonly userId: string) {}

  messages(): Message[] {
    const messages = Array.from(this.rows.values()).filter(
      (message) => message.text.length > 0,
    );
    return messages.concat(
      this.queued.filter((item) => !this.rows.has(item.id)),
    );
  }

  snapshot(snapshot: OpenChatWindowedSnapshot): boolean {
    if (
      this.epoch !== null &&
      snapshot.indexRevision !== null &&
      snapshot.transcriptEpoch < this.epoch
    )
      return false;
    if (
      this.epoch !== snapshot.transcriptEpoch ||
      snapshot.indexRevision === null
    ) {
      this.rows.clear();
      this.active = null;
      this.epoch = snapshot.transcriptEpoch;
    }
    this.turn(snapshot.activeTurn?.turnId ?? null);
    for (const message of snapshot.tail.messages) this.accept(message);
    this.queue(snapshot.queue);
    return true;
  }

  queue(queue: OpenChatQueueState): void {
    this.queued = queue.items.flatMap((item) => {
      if (
        item.kind !== "prompt" ||
        item.message.kind !== "user" ||
        item.sender.type !== "user" ||
        item.sender.userId !== this.userId
      )
        return [];
      const text = extractPlainTextFromComposerJSONContent(
        item.message.content,
      );
      return [
        {
          id: "user:" + item.messageId,
          timestamp: item.createdAt,
          role: "system",
          text: "Queued · " + text,
        },
      ];
    });
  }

  turn(turnId: string | null): void {
    if (turnId === this.active?.turnId) return;
    this.active =
      turnId === null ? null : { turnId, id: "live:" + turnId, blocks: [] };
  }

  accept(record: OpenMessage): void {
    if (record.role === "user") {
      const role =
        record.message.kind === "user" &&
        record.sender.type === "user" &&
        record.sender.userId === this.userId
          ? "user"
          : "system";
      this.put({
        id: "user:" + record.messageId,
        timestamp: record.timestamp,
        role,
        text: extractPlainTextFromComposerJSONContent(record.message.content),
      });
      return;
    }
    const id = "assistant:" + record.messageId;
    if (record.turnId !== null) {
      this.rows.delete("live:" + record.turnId);
      if (this.active?.turnId === record.turnId) {
        this.active = {
          turnId: record.turnId,
          id,
          blocks: record.blocks.filter((b) => b.type === "text"),
        };
      }
    }
    this.put({
      id,
      timestamp: record.timestamp,
      role: "assistant",
      text: assistantText(record.blocks),
    });
  }

  delta(event: OpenRuntimeEvent): boolean {
    if (event.type === "turn.started") this.turn(event.turnId);
    if (!this.active || event.type !== "text.delta" || event.parentBlockId)
      return false;
    this.active.blocks = accumulateEvent(this.active.blocks, event);
    this.put({
      id: this.active.id,
      timestamp: this.rows.get(this.active.id)?.timestamp ?? event.timestamp,
      role: "assistant",
      text: assistantText(this.active.blocks),
    });
    return true;
  }

  private put(message: Message): void {
    this.rows.set(message.id, message);
    if (this.rows.size > 100) {
      const oldest = this.rows.keys().next();
      if (!oldest.done) this.rows.delete(oldest.value);
    }
  }
}
