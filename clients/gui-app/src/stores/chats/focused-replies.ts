import { jsonValuesEqual } from "@/lib/json-values-equal";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { drawsRequestCard } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { isReplySend } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";

type Assistant = Extract<OpenMessage, { role: "assistant" }>;

export interface FocusedTurn {
  readonly turnId: string;
  readonly messages: readonly OpenMessage[];
  readonly live: readonly OpenContentBlock[];
}

function delivered(block: OpenContentBlock): boolean {
  return (
    block.type === "tool_call" &&
    isReplySend(personMessageOf(block), drawsRequestCard(block))
  );
}

function unfinished(block: OpenContentBlock): boolean {
  return (
    block.type === "tool_call" &&
    block.status === "streaming" &&
    block.error === null
  );
}

// A range can be withheld or evicted before publication. Retire the live
// copy only when its replies (or their corrections) actually made it.
export function seatedLiveReplies(turn: FocusedTurn): boolean {
  const replies = turn.live.filter(delivered);
  return (
    replies.length > 0 &&
    replies.every((reply) =>
      turn.messages.some(
        (message) =>
          message.role === "assistant" &&
          message.turnId === turn.turnId &&
          message.blocks.some(
            (block) => block.blockId === reply.blockId && !unfinished(block),
          ),
      ),
    )
  );
}

/**
 * Each side counts writes to its own record.
 * A higher version can include work we missed but predate our latest reply.
 * A locally advanced version can include writes to a new record we haven't
 * seen yet. Reconcile by block ID across this one turn before the ledger
 * charges the bodies. Keep the raw answer intact for repair certification.
 */
export function carryFocusedReplies(
  turn: FocusedTurn | undefined,
  served: readonly OpenMessage[],
  selected: readonly OpenMessage[],
): readonly OpenMessage[] {
  if (!turn) return selected;
  const matches = (m: OpenMessage): m is Assistant =>
    m.role === "assistant" && m.turnId === turn.turnId;
  const incoming = served.filter(matches);
  if (!incoming.length) return selected;
  const previous = [
    ...turn.messages.filter(matches).flatMap((m) => m.blocks),
    ...turn.live,
  ];
  const { owners, replies } = replyOwners(incoming, previous);
  if (!replies.size) return selected;

  const bodies = new Map<string, OpenContentBlock[]>();
  for (const record of selected.filter(matches)) {
    const blocks: OpenContentBlock[] = [];
    for (const block of record.blocks) {
      const owner = owners.get(block.blockId);
      if (owner && owner.messageId !== record.messageId) continue;
      blocks.push(replies.get(block.blockId) ?? block);
      replies.delete(block.blockId);
    }
    bodies.set(record.messageId, blocks);
  }

  // A preferred local record can itself lack a reply that the host now
  // places here. Restore those first, then insert missing local sends in
  // their held order, before the next surviving block or at the tail.
  for (const owner of incoming) {
    if (!replies.size) break;
    const body = bodies.get(owner.messageId);
    if (body) insertReplies([body], owner.blocks, replies);
  }
  if (replies.size) insertReplies([...bodies.values()], previous, replies);
  return selected.map((record, i) => {
    if (!matches(record)) return record;
    const blocks = bodies.get(record.messageId);
    if (
      !blocks ||
      (blocks.length === record.blocks.length &&
        blocks.every((block, j) => block === record.blocks[j]))
    )
      return record;
    // Moving the post-steer writes off their temporary owner also retires
    // its local counter. One block can have consumed several deltas.
    const wire = served[i];
    if (
      wire.role === "assistant" &&
      jsonValuesEqual(blocks, wire.blocks) &&
      jsonValuesEqual(record.imageResolutions, wire.imageResolutions)
    )
      return wire;
    return { ...record, blocks };
  });
}

function replyOwners(
  incoming: readonly Assistant[],
  previous: readonly OpenContentBlock[],
) {
  const replies = new Map(
    previous.filter(delivered).map((block) => [block.blockId, block]),
  );
  const owners = new Map<string, Assistant>();
  for (const record of incoming) {
    for (const block of record.blocks) {
      owners.set(block.blockId, record);
      // A delayed start is not a correction. A failure or a finished
      // replacement is, even if another reply is still missing.
      if (
        delivered(block) ||
        (replies.has(block.blockId) && !unfinished(block))
      )
        replies.set(block.blockId, block);
    }
  }
  return { owners, replies };
}

function insertReplies(
  bodies: OpenContentBlock[][],
  order: readonly OpenContentBlock[],
  missing: Map<string, OpenContentBlock>,
) {
  const tail = bodies.at(-1);
  if (!tail) return;
  const present = new Set(
    bodies.flatMap((blocks) => blocks.map((block) => block.blockId)),
  );
  const before = new Map<string, OpenContentBlock[]>();
  let pending: OpenContentBlock[] = [];
  for (const { blockId } of order) {
    const reply = missing.get(blockId);
    if (reply) {
      pending.push(reply);
      missing.delete(blockId);
    } else if (pending.length && present.has(blockId)) {
      before.set(blockId, pending);
      pending = [];
    }
  }
  for (const body of bodies) {
    for (let i = body.length - 1; i >= 0 && before.size; i--) {
      const group = before.get(body[i].blockId);
      if (group) body.splice(i, 0, ...group);
    }
  }
  tail.push(...pending);
}
