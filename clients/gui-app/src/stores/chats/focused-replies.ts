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
export function remainingLiveBlocks(
  live: { readonly blocks: readonly Block[]; readonly turnId: string },
  messages: readonly OpenMessage[],
): readonly Block[] {
  const missing = new Set(live.blocks.filter(delivered).map((b) => b.blockId));
  if (!missing.size) return live.blocks;
  for (const m of messages) {
    if (m.role !== "assistant" || m.turnId !== live.turnId) continue;
    for (const block of m.blocks)
      if (!unfinished(block)) missing.delete(block.blockId);
    if (!missing.size) break;
  }
  const remaining = live.blocks.filter(
    (b) => !delivered(b) || missing.has(b.blockId),
  );
  return remaining.length === live.blocks.length ? live.blocks : remaining;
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
  // A range can leave unfinished work in the live copy. Replaying a
  // shared prefix would flush a missing reply ahead of its predecessor.
  const ordered = new Map<
    string,
    { block: Block; original: Body | undefined }
  >();
  function collect(blocks: readonly Block[], original: Body | undefined) {
    for (const block of blocks) {
      const prior = ordered.get(block.blockId);
      if (!prior || (unfinished(prior.block) && delivered(block)))
        ordered.set(block.blockId, { block, original });
    }
  }
  for (const m of held) collect(m.blocks, bodies.get(m.messageId));
  collect(turn.live, bodies.get(records[records.length - 1].messageId));

  // A missing run follows its nearest known predecessor into that record.
  // Flush it before the next shared block, or after any missed progress at the end.
  let predecessor: Body | undefined;
  function place(block: Block, original: Body | undefined) {
    const wire = owners.get(block.blockId);
    if (wire) predecessor = wire.body;
    const target = predecessor ?? original;
    if (!target) return;
    const existing = target.byId.get(block.blockId);
    if (existing && target.pending.length) {
      target.edits.set(existing, [...target.pending, existing]);
      target.pending = [];
    }
    if (!delivered(block)) return;
    if (original && original !== target) original.edits.set(block, []);
    if (!existing)
      target.pending.push(wire && !unfinished(wire.block) ? wire.block : block);
    else if (unfinished(existing)) {
      const group = target.edits.get(existing) ?? [existing];
      group[group.length - 1] = block;
      target.edits.set(existing, group);
    }
  }
  for (const { block, original } of ordered.values()) place(block, original);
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
