import type {
  ChatIndexChange,
  HeldTurnOffer,
  OpenChatRangeResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { skeletonResumeBlockDigest } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import {
  insertHeldTurnSpan,
  rangeRecordsInstalled,
  transcriptHydrationGaps,
  type HydratedSpan,
  type OrdinalRange,
  type TranscriptWindow,
} from "./transcript-window";

type Assistant = Extract<
  OpenChatRangeResponse["messages"][number],
  { role: "assistant" }
>;

type Coverage = Extract<
  NonNullable<OpenChatRangeResponse["heldTurn"]>,
  { kind: "coverage" }
>;

interface CoveredRow {
  readonly entry: RowSkeletonEntry;
  readonly blocks: readonly { index: number; block: WeakRef<object> }[];
}

interface Group {
  readonly coverage: Coverage;
  readonly epoch: number;
  readonly stream: TranscriptWindow["screenStream"];
  readonly focused: TranscriptWindow["focused"];
  readonly peers: TranscriptWindow["exchangePeers"];
  readonly revision: number;
  readonly source: WeakRef<HydratedSpan>;
  readonly sliceId: string;
  readonly rows: Map<number, CoveredRow>;
  readonly pictures: WeakRef<object>;
  readonly blockCount: number;
  readonly events: readonly { id: string; record: WeakRef<object> }[];
  readonly shared: readonly { id: string; record: WeakRef<object> }[];
}

function usable(window: TranscriptWindow): boolean {
  return (
    window.skeletonComplete &&
    !window.invalidated &&
    !window.indexRevisionRebuilding &&
    window.retainedBodyRestream === null &&
    window.staleSpans.length === 0 &&
    window.retainedAssistantSiblings.size === 0 &&
    window.passiveFollowBodyFences.size === 0 &&
    window.unavailableRowOrdinals.length === 0
  );
}

function sameOffer(a: HeldTurnOffer, b: HeldTurnOffer): boolean {
  return (
    a.generation === b.generation &&
    a.messageId === b.messageId &&
    a.turnId === b.turnId &&
    a.blocksVersion === b.blocksVersion &&
    a.digest === b.digest
  );
}

/** A whole answer can advance the window clock even if an existing body won. */
function installedSpan(
  before: TranscriptWindow,
  after: TranscriptWindow,
  response: OpenChatRangeResponse,
): HydratedSpan | undefined {
  const span = after.spans.find(
    (s) =>
      s.fromOrdinal === response.fromOrdinal &&
      s.rowIds.length === response.rowIds.length,
  );
  if (
    !span ||
    span.positionalServesByOrdinal?.size ||
    span.messageIds.length !== response.messages.length ||
    span.eventIds.length !== response.events.length ||
    !response.messages.every((m, i) => {
      const e = after.records.messages.get(m.messageId);
      return (
        span.messageIds[i] === m.messageId &&
        e?.record === m &&
        e.servedAt > before.clock
      );
    }) ||
    !response.events.every((e, i) => {
      const v = after.records.events.get(e.eventId);
      return (
        span.eventIds[i] === e.eventId &&
        v?.record === e &&
        v.servedAt > before.clock
      );
    })
  )
    return;

  return span;
}

/** Match physical index identities. Joining parts is lossy for the body digest. */
type Installation = {
  c: Coverage;
  assistant: Assistant;
  span: HydratedSpan;
  after: TranscriptWindow;
  response: OpenChatRangeResponse;
};
function writerBlockIndexes(
  assistant: Assistant,
  response: OpenChatRangeResponse,
  turnId: string,
): Map<string, number> | undefined {
  // A steer can start another logical assistant in the same turn. The
  // earlier records must remain immutable. Only the named writer may advance.
  const indexes = new Map<string, number>();
  for (const message of response.messages) {
    if (message.role === "user") continue;
    if (message.turnId !== turnId) return;
    for (const [i, block] of message.blocks.entries()) {
      if (
        indexes.has(block.blockId) ||
        block.type === "interview" ||
        ("parentBlockId" in block && typeof block.parentBlockId === "string")
      )
        return;
      indexes.set(block.blockId, message === assistant ? i : -1);
    }
  }
  return indexes;
}

function coveredRows(
  input: Installation,
): Pick<Group, "sliceId" | "rows"> | undefined {
  const { c, assistant, span, after, response } = input;
  const turnId = c.turnId;
  const projected = projectTranscriptRows({
    chatId: "",
    messages: response.messages,
    events: response.events,
    activeTurnId: turnId,
  });
  const start = c.fromOrdinal,
    end = start + c.count;
  if (
    projected.length !== c.count ||
    end > after.rowCount ||
    span.fromOrdinal < start ||
    span.fromOrdinal + span.rowIds.length > end
  )
    return;
  const anchor = after.skeleton[start]?.createdAt;
  if (
    [start - 1, end].some(
      (i) =>
        i >= 0 &&
        i < after.rowCount &&
        (!after.skeleton[i] || after.skeleton[i]?.createdAt === anchor),
    )
  )
    return;
  const indexes = writerBlockIndexes(assistant, response, turnId);
  if (!indexes) return;
  const rows = new Map<number, CoveredRow>();
  const entries: RowSkeletonEntry[] = [];
  let sliceId: string | undefined;
  for (const [i, row] of projected.entries()) {
    const ordinal = start + i;
    const covered = coveredRow(input, row, ordinal, indexes);
    if (!covered) return;
    if (
      row.source.kind === "assistant-slice" &&
      ordinal >= span.fromOrdinal &&
      ordinal < span.fromOrdinal + span.rowIds.length
    )
      sliceId = covered.entry.rowId;
    entries.push(covered.entry);
    rows.set(ordinal, covered);
  }
  if (sliceId === undefined || skeletonResumeBlockDigest(entries) !== c.digest)
    return;

  return { sliceId, rows };
}

function completeGap(window: TranscriptWindow, range: OrdinalRange): boolean {
  if (
    range.fromOrdinal >= range.toOrdinal ||
    range.runs !== undefined ||
    window.spans.some(
      (s) =>
        s.fromOrdinal < range.toOrdinal &&
        s.fromOrdinal + s.rowIds.length > range.fromOrdinal,
    )
  )
    return false;
  const gaps = transcriptHydrationGaps(window, range);
  return (
    gaps.length === 1 &&
    gaps[0].fromOrdinal === range.fromOrdinal &&
    gaps[0].toOrdinal === range.toOrdinal
  );
}

function matchesPlan(
  response: OpenChatRangeResponse,
  window: TranscriptWindow,
  range: OrdinalRange,
): boolean {
  const end = response.fromOrdinal + response.rowIds.length;
  return !(
    response.epoch !== window.epoch ||
    response.fromOrdinal !== range.fromOrdinal ||
    !response.rowIds.length ||
    end > range.toOrdinal ||
    (end < range.toOrdinal
      ? response.truncatedAtOrdinal !== end
      : response.truncatedAtOrdinal !== undefined) ||
    response.reachedStart !== (response.fromOrdinal === 0) ||
    response.reachedEnd !== (end === window.rowCount) ||
    !response.rowIds.every(
      (id, i) => id === window.skeleton[response.fromOrdinal + i]?.rowId,
    )
  );
}

function certifiedAssistant(
  after: TranscriptWindow,
  c: Coverage,
): Assistant | undefined {
  const assistant = after.records.messages.get(c.messageId)?.record;
  if (
    assistant?.role !== "assistant" ||
    assistant.turnId !== c.turnId ||
    assistant.blocksVersion !== c.blocksVersion
  )
    return;
  return assistant;
}

function matchesWindow(
  g: Group,
  window: TranscriptWindow,
  turnId: string | null,
): boolean {
  return !(
    !usable(window) ||
    window.epoch !== g.epoch ||
    window.screenStream !== g.stream ||
    window.focused !== g.focused ||
    window.exchangePeers !== g.peers ||
    window.records.revision !== g.revision ||
    g.coverage.turnId !== turnId
  );
}

function proofDigest(
  g: Group,
  window: TranscriptWindow,
  range: OrdinalRange,
  message: Assistant,
): string | undefined {
  const entries: RowSkeletonEntry[] = [];
  for (let i = range.fromOrdinal; i < range.toOrdinal; i++) {
    const known = g.rows.get(i);
    if (
      !known ||
      (i === g.coverage.fromOrdinal + g.coverage.count - 1 &&
        message.blocks.length !== g.blockCount) ||
      known.entry !== window.skeleton[i] ||
      !known.blocks.every(
        ({ block, index }) =>
          index < message.blocks.length &&
          block.deref() === message.blocks[index],
      )
    )
      return;
    entries.push(known.entry);
  }
  return skeletonResumeBlockDigest(entries);
}

function matchesInstalledRow(
  { span, response }: Installation,
  ordinal: number,
  id: string,
): boolean {
  const offset = ordinal - span.fromOrdinal;
  if (offset < 0 || offset >= span.rowIds.length) return true;
  return (
    span.rowIds[offset] === id &&
    response.rowIds[offset] === id &&
    span.rowContext[id] === response.rowContext[id]
  );
}

function coveredRow(
  input: Installation,
  row: TranscriptRowDescriptor,
  ordinal: number,
  indexes: ReadonlyMap<string, number>,
): CoveredRow | undefined {
  const { c, assistant, after } = input;
  const turnId = c.turnId;
  const anchor = after.skeleton[c.fromOrdinal]?.createdAt;
  const entry = after.skeleton[ordinal],
    source = row.source;
  if (
    !entry?.bodyDigest ||
    entry.createdAt !== anchor ||
    entry.rowId !== row.rowId ||
    (source.kind !== "assistant-slice" && source.kind !== "steer") ||
    source.turnKey !== turnId
  )
    return;
  if (!matchesInstalledRow(input, ordinal, entry.rowId)) return;
  const blocks: CoveredRow["blocks"][number][] = [];
  for (const id of source.kind === "steer"
    ? [source.blockId]
    : source.blockIds) {
    const index = indexes.get(id);
    if (index === undefined) return;
    if (index >= 0)
      blocks.push({ index, block: new WeakRef(assistant.blocks[index]) });
  }
  return { entry, blocks };
}
/** One active installation. No record is retained here after the window evicts it. */
export class HeldTurnRanges {
  private group: Group | null = null;
  private pending: {
    requestId: string;
    range: OrdinalRange;
    offer: HeldTurnOffer;
  } | null = null;

  clear(): void {
    this.group = null;
    this.pending = null;
  }

  invalidate(changes: readonly ChatIndexChange[]): void {
    for (const change of changes) {
      if (change.type === "reindexed") this.clear();
      if (change.type === "updated")
        for (const { ordinal } of change.entries)
          this.group?.rows.delete(ordinal);
    }
  }

  certify(
    before: TranscriptWindow,
    after: TranscriptWindow,
    response: OpenChatRangeResponse,
    turnId: string | null,
  ): void {
    this.clear();
    const c = response.heldTurn;
    if (
      c?.kind !== "coverage" ||
      c.turnId !== turnId ||
      response.epoch !== after.epoch ||
      before.epoch !== after.epoch ||
      !usable(after) ||
      response.incompleteRowIds?.length ||
      response.omitted?.length ||
      !rangeRecordsInstalled(before, after, response.messages, turnId)
    )
      return;
    const assistant = certifiedAssistant(after, c);
    if (!assistant) return;
    const span = installedSpan(before, after, response);
    if (!span) return;
    const covered = coveredRows({ c, assistant, span, after, response });
    if (!covered) return;
    this.group = {
      coverage: c,
      epoch: after.epoch,
      stream: after.screenStream,
      focused: after.focused,
      peers: after.exchangePeers,
      revision: after.records.revision,
      source: new WeakRef(span),
      ...covered,
      pictures: new WeakRef(assistant.imageResolutions),
      blockCount: assistant.blocks.length,
      events: response.events.map((e) => ({
        id: e.eventId,
        record: new WeakRef(e),
      })),
      shared: response.messages
        .filter((m) => m !== assistant)
        .map((m) => ({ id: m.messageId, record: new WeakRef(m) })),
    };
  }

  private proof(
    window: TranscriptWindow,
    range: OrdinalRange,
    turnId: string | null,
  ): HeldTurnOffer | undefined {
    const g = this.group;
    if (!g || !matchesWindow(g, window, turnId) || !completeGap(window, range))
      return;
    const { messageId, generation } = g.coverage;
    const message = window.records.messages.get(messageId)?.record;
    const span = g.source.deref();
    if (
      !span ||
      !window.spans.includes(span) ||
      message?.role !== "assistant" ||
      message.blocksVersion === undefined ||
      message.blocksVersion < g.coverage.blocksVersion ||
      message.turnId !== turnId ||
      message.imageResolutions !== g.pictures.deref() ||
      !g.events.every(
        ({ id, record }) =>
          window.records.events.has(id) &&
          window.records.events.get(id)?.record === record.deref(),
      ) ||
      !g.shared.every(
        ({ id, record }) =>
          window.records.messages.has(id) &&
          window.records.messages.get(id)?.record === record.deref(),
      )
    )
      return;
    const digest = proofDigest(g, window, range, message);
    if (!digest) return;
    return {
      generation,
      messageId,
      turnId: g.coverage.turnId,
      blocksVersion: message.blocksVersion,
      digest,
    };
  }

  offer(
    window: TranscriptWindow,
    requestId: string,
    range: OrdinalRange,
    turnId: string | null,
  ): HeldTurnOffer | undefined {
    const offer = this.proof(window, range, turnId);
    this.pending = offer ? { requestId, range, offer } : null;
    return offer;
  }

  seat(
    window: TranscriptWindow,
    response: OpenChatRangeResponse,
    turnId: string | null,
  ): TranscriptWindow | null {
    const pending = this.pending,
      g = this.group,
      answer = response.heldTurn;
    if (!pending || pending.requestId !== response.requestId) return null;
    this.pending = null;
    const span = g?.source.deref();
    const current = this.proof(window, pending.range, turnId);
    if (
      !g ||
      !span ||
      !current ||
      answer?.kind !== "unchanged" ||
      !sameOffer(current, answer) ||
      pending.offer.blocksVersion > answer.blocksVersion ||
      !sameOffer(
        { ...pending.offer, blocksVersion: answer.blocksVersion },
        answer,
      ) ||
      !matchesPlan(response, window, pending.range)
    )
      return null;
    return insertHeldTurnSpan(window, span, g.sliceId, response);
  }
}
