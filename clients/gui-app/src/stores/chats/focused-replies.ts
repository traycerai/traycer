import type {
  OpenContentBlock as Block,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { drawsRequestCard } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { isReplySend } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";

type Assistant = Extract<OpenMessage, { role: "assistant" }>;

export interface FocusedTurn {
  readonly turnId: string;
  readonly held: (id: string) => OpenMessage | null;
  readonly live: readonly Block[];
}

function delivered(block: Block): boolean {
  return (
    block.type === "tool_call" &&
    isReplySend(personMessageOf(block), drawsRequestCard(block))
  );
}

function unfinished(block: Block): boolean {
  return (
    block.type === "tool_call" &&
    block.status === "streaming" &&
    block.error === null
  );
}

// A range can be withheld or evicted. Check the records actually published.
export function seatedLiveReplies(
  live: { readonly blocks: readonly Block[]; readonly turnId: string },
  messages: readonly OpenMessage[],
): boolean {
  const missing = new Set(live.blocks.filter(delivered).map((b) => b.blockId));
  if (!missing.size) return false;
  for (const m of messages) {
    if (m.role !== "assistant" || m.turnId !== live.turnId) continue;
    for (const block of m.blocks)
      if (!unfinished(block)) missing.delete(block.blockId);
    if (!missing.size) return true;
  }
  return false;
}

interface Body {
  readonly chosen: Assistant;
  readonly byId: Map<string, Block>;
  readonly edits: Map<Block, Block[]>;
  pending: Block[];
}

/**
 * Versions order writes within one record. A reconnect can miss earlier
 * writes, and a steer can send deltas to a temporary owner. Follow the
 * host's block placement without disturbing the version choice for any
 * other work. Both inputs stay intact for repair and byte accounting.
 */
export function carryFocusedReplies(
  turn: FocusedTurn | undefined,
  served: readonly OpenMessage[],
  selected: readonly OpenMessage[],
): readonly OpenMessage[] {
  if (!turn) return selected;
  const records = served.filter(
    (m): m is Assistant => m.role === "assistant" && m.turnId === turn.turnId,
  );
  if (!records.length) return selected;
  const held = records
    .map((m) => turn.held(m.messageId))
    .filter(
      (m): m is Assistant =>
        m?.role === "assistant" && m.turnId === turn.turnId,
    );
  const chosen = selected.filter(
    (m): m is Assistant => m.role === "assistant" && m.turnId === turn.turnId,
  );
  if (!turn.live.length && records.length === 1 && chosen[0] === held[0])
    return selected;
  if (!turn.live.some(delivered) && !held.some((m) => m.blocks.some(delivered)))
    return selected;
  const bodies = new Map<string, Body>();
  for (const m of chosen)
    bodies.set(m.messageId, {
      chosen: m,
      byId: new Map(m.blocks.map((b) => [b.blockId, b])),
      edits: new Map(),
      pending: [],
    });
  const owners = new Map<string, { body: Body; block: Block }>();
  for (const m of records) {
    const body = bodies.get(m.messageId);
    if (body)
      for (const block of m.blocks) owners.set(block.blockId, { body, block });
  }
  // A missing run follows its nearest known predecessor into that record.
  // Flush it before the next shared block, or after any missed progress at the end.
  let predecessor: Body | undefined;
  function visit(blocks: readonly Block[], original: Body | undefined) {
    for (const block of blocks) {
      const wire = owners.get(block.blockId);
      if (wire) predecessor = wire.body;
      const target = predecessor ?? original;
      if (!target) continue;
      const existing = target.byId.get(block.blockId);
      if (existing && target.pending.length) {
        target.edits.set(existing, [...target.pending, existing]);
        target.pending = [];
      }
      if (!delivered(block)) continue;
      if (original && original !== target) original.edits.set(block, []);
      if (!existing)
        target.pending.push(
          wire && !unfinished(wire.block) ? wire.block : block,
        );
      else if (unfinished(existing)) {
        const group = target.edits.get(existing) ?? [existing];
        group[group.length - 1] = block;
        target.edits.set(existing, group);
      }
    }
  }
  for (const m of held) visit(m.blocks, bodies.get(m.messageId));
  visit(turn.live, bodies.get(records[records.length - 1].messageId));
  if (![...bodies.values()].some((b) => b.edits.size || b.pending.length))
    return selected;
  return selected.map((m) => {
    const body = bodies.get(m.messageId);
    if (!body || (!body.edits.size && !body.pending.length)) return m;
    const blocks = body.chosen.blocks.flatMap(
      (block) => body.edits.get(block) ?? [block],
    );
    return { ...body.chosen, blocks: blocks.concat(body.pending) };
  });
}
