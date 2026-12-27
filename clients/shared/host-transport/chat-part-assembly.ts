import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  CHAT_PART_DESCRIPTOR_BYTES,
  chatPartManifestSchema,
  type ChatPartDefinition,
  type ChatPartFragment,
  type ChatPartManifest,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import {
  openChatSubscribeWindowedServerFrameSchema,
  type OpenChatSubscribeWindowedServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";

type Begin = NonNullable<ChatPartFragment["begin"]>;
interface Slice {
  readonly packet: ChatPartFragment;
  readonly bytes: Uint8Array;
}
export interface PartValue {
  readonly definition: ChatPartDefinition;
  readonly bytes: Uint8Array;
}
export interface AssemblyScope {
  readonly epicId: string;
  readonly chatId: string;
  readonly limit: number;
  readonly framing?: (packet: ChatPartFragment, bytes: Uint8Array) => number;
  readonly held: (definition: ChatPartDefinition) => PartValue | null;
}
export interface SealedChatFrame {
  readonly projectedBytes: number;
  readonly decode: () => OpenChatSubscribeWindowedServerFrame;
  readonly definitions: readonly PartValue[];
}

function requireProof(proven: boolean): asserts proven {
  if (!proven) throw new Error("Invalid chat transfer");
}

export function sameDefinition(
  a: ChatPartDefinition,
  b: ChatPartDefinition,
): boolean {
  return (
    a.handle.slot === b.handle.slot &&
    a.handle.incarnation === b.handle.incarnation &&
    a.kind === b.kind &&
    a.revision === b.revision &&
    a.bytes === b.bytes &&
    a.witness === b.witness
  );
}

function readManifest(
  bytes: Uint8Array,
  scope: AssemblyScope,
  begin: Begin,
): ChatPartManifest {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed = chatPartManifestSchema.parse(JSON.parse(text));
  requireProof(
    parsed.chatId === scope.chatId && parsed.epicId === scope.epicId,
  );
  let supplied = bytes.length,
    count = 1,
    projected = 0;
  for (const { object, definition } of parsed.pieces) {
    projected += definition.bytes;
    requireProof(projected <= scope.limit);
    if (begin.purpose.type === "snapshot") requireProof(object !== null);
    if (object !== null) {
      supplied += definition.bytes;
      count++;
    }
  }
  requireProof(supplied === begin.bytes && count === begin.objects);
  requireProof(projected <= (begin.projectedBytes ?? begin.bytes));
  requireProof(projected + bytes.length <= scope.limit);
  requireProof(supplied - bytes.length <= (begin.installBytes ?? begin.bytes));
  return parsed;
}

function proveTail(
  frame: Extract<OpenChatSubscribeWindowedServerFrame, { kind: "snapshot" }>,
): void {
  const { tail, rowCount, activeTurn, chat } = frame.snapshot;
  const { messages, events, fromOrdinal, rowIds, incompleteRowIds } = tail;
  const { indexSuffix, indexRevision } = frame.snapshot;
  const supplied = new Set(rowIds);
  requireProof(
    Object.keys(tail.rowContext ?? {}).every((key) => supplied.has(key)),
  );
  for (const { ordinal } of frame.snapshot.derived.interviewAnswerability)
    requireProof(ordinal === null || ordinal < rowCount);
  requireProof(
    indexRevision === null &&
      !indexSuffix?.base &&
      !indexSuffix?.updated?.length &&
      !incompleteRowIds?.length,
  );
  if (indexSuffix) {
    requireProof(
      indexSuffix.fromOrdinal + indexSuffix.entries.length === rowCount,
    );
    for (const [i, entry] of indexSuffix.entries.entries()) {
      const at = indexSuffix.fromOrdinal + i - fromOrdinal;
      if (at >= 0) requireProof(entry.rowId === rowIds?.[at]);
    }
  }
  if (rowCount === 0) {
    requireProof(
      fromOrdinal === 0 &&
        !rowIds?.length &&
        !messages.length &&
        !events.length,
    );
    return;
  }
  requireProof(
    rowIds !== undefined &&
      rowIds.length > 0 &&
      rowIds.length === rowCount - fromOrdinal &&
      supplied.size === rowIds.length,
  );
  // The same turn may contribute several rows, or include siblings before
  // the requested suffix. Prove the actual suffix in projection order.
  const rows = projectTranscriptRows({
    chatId: chat.id,
    messages,
    events,
    activeTurnId: activeTurn?.turnId ?? null,
  });
  const start = rows.length - rowIds.length;
  requireProof(
    start >= 0 && rowIds.every((id, i) => rows[start + i].rowId === id),
  );
}

// These pages are bytes of the canonical projected frame. A physical
// continuation never becomes another message in the application's ledger.
function checkProjection(
  frame: OpenChatSubscribeWindowedServerFrame,
  purpose: Begin["purpose"],
): void {
  if (purpose.type === "state" && purpose.continuation) {
    requireProof(
      (frame.kind === "skeletonChunk" || frame.kind === "accumulatedChanges") &&
        frame.kind === purpose.continuation.kind &&
        frame.chunk.epoch === purpose.continuation.epoch,
    );
  }
  const source =
    frame.kind === "snapshot"
      ? frame.snapshot.tail
      : frame.kind === "openingTranscript"
        ? frame.tail
        : frame.kind === "range"
          ? frame.range
          : null;
  if (!source) return;
  if (frame.kind === "range") requireProof(!frame.range.omitted?.length);
  requireProof(
    new Set(source.events.map((e) => e.eventId)).size === source.events.length,
  );
  // Only the host may join physical parts. The final part owns metadata,
  // older parts can own images and a steer can straddle the boundary.
  // Legacy user messages may legitimately use a continuation-shaped id.
  const seen = new Set<string>();
  for (const message of source.messages) {
    requireProof(!seen.has(message.messageId));
    if (message.role === "assistant")
      requireProof(!/:cont:[0-9]+$/.test(message.messageId));
    seen.add(message.messageId);
  }
}

// The open-frame schema accepts additional keys for compatibility. A
// bootstrap cannot borrow coverage through an extension it would strip.
function proveIndependent(value: unknown): void {
  requireProof(typeof value === "object" && value !== null);
  for (const key of [
    "held",
    "retainedRows",
    "omitted",
    "resume",
    "resumeBase",
  ]) {
    if (!Object.hasOwn(value, key)) continue;
    const dependency: unknown = Reflect.get(value, key);
    requireProof(Array.isArray(dependency) && dependency.length === 0);
  }
}

function proveBootstrapFields(value: unknown): void {
  requireProof(
    typeof value === "object" && value !== null && "snapshot" in value,
  );
  proveIndependent(value);
  const snapshot = value.snapshot;
  requireProof(
    typeof snapshot === "object" && snapshot !== null && "tail" in snapshot,
  );
  proveIndependent(snapshot);
  proveIndependent(snapshot.tail);
}
function decode(
  scope: AssemblyScope,
  begin: Begin,
  plan: ChatPartManifest,
  definitions: readonly PartValue[],
): OpenChatSubscribeWindowedServerFrame {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  for (const piece of plan.pieces) {
    const value =
      piece.object === null
        ? scope.held(piece.definition)
        : definitions[piece.object - 1];
    if (!value || !sameDefinition(value.definition, piece.definition))
      throw new Error("Missing chat definition");
    chunks.push(decoder.decode(value.bytes, { stream: true }));
  }
  chunks.push(decoder.decode());
  const raw: unknown = JSON.parse(chunks.join(""));
  return validateEffect(scope, begin.purpose, raw);
}
export function validateEffect(
  scope: Pick<AssemblyScope, "chatId" | "epicId">,
  purpose: Begin["purpose"],
  raw: unknown,
): OpenChatSubscribeWindowedServerFrame {
  if (purpose.type === "snapshot") proveBootstrapFields(raw);
  const frame = openChatSubscribeWindowedServerFrameSchema.parse(raw);
  requireProof(
    !frame.hasBinaryPayload &&
      (!("chatId" in frame) || frame.chatId === scope.chatId) &&
      (!("epicId" in frame) || frame.epicId === scope.epicId),
  );
  checkProjection(frame, purpose);
  switch (purpose.type) {
    case "snapshot":
    case "resnapshot":
      requireProof(
        frame.kind === "snapshot" && frame.snapshot.chat.id === scope.chatId,
      );
      // A producer must decline before begin if the bootstrap would
      // need its own post-Applied continuation to seat the tail.
      if (purpose.type === "snapshot") proveTail(frame);
      if (purpose.type === "resnapshot" && purpose.rebuild)
        requireProof(frame.snapshot.indexRevision === null);
      break;
    case "opening":
      requireProof(
        frame.kind === "openingTranscript" && frame.chat.id === scope.chatId,
      );
      break;
    case "range":
    case "repair":
      requireProof(
        frame.kind === "range" && frame.range.requestId === purpose.requestId,
      );
      break;
    case "state":
      requireProof(
        frame.kind !== "snapshot" &&
          frame.kind !== "openingTranscript" &&
          frame.kind !== "openingTranscriptState" &&
          frame.kind !== "range",
      );
      break;
  }
  return frame;
}

export class ChatPartAssembly {
  private readonly gaps = new Map<number, Slice>();
  private readonly definitions: PartValue[] = [];
  private manifest: ChatPartManifest | null = null;
  private expected: ChatPartDefinition[] = [];
  private index = 0;
  private start = 0;
  private cursor = 0;
  private buffer: Uint8Array | null = null;
  private descriptor = new Uint8Array(0);
  private ended = false;
  private framing = 0;
  constructor(
    private readonly scope: AssemblyScope,
    readonly begin: Begin,
  ) {
    requireProof(begin.bytes <= scope.limit + CHAT_PART_DESCRIPTOR_BYTES);
  }
  get contiguous(): number {
    return this.cursor;
  }
  get hole(): { start: number; end: number }[] {
    if (!this.gaps.size) return [];
    return [{ start: this.cursor, end: Math.min(...this.gaps.keys()) }];
  }

  // Never allocate a body from an unverified definition. The transport
  // bounds the high-water distance across all transfers, including holes.
  accept(packet: ChatPartFragment, bytes: Uint8Array): SealedChatFrame | null {
    const end = packet.offset + packet.length;
    requireProof(
      !this.ended && end <= this.begin.bytes && bytes.length === packet.length,
    );
    if (end <= this.cursor) return null;
    requireProof(packet.offset >= this.cursor);
    if (packet.offset > this.cursor) {
      const previous = this.gaps.get(packet.offset);
      if (previous) {
        requireProof(
          JSON.stringify(packet) === JSON.stringify(previous.packet) &&
            bytes.every((b, i) => previous.bytes[i] === b),
        );
        return null;
      }
      if (this.gaps.size >= 64) return null;
      for (const { packet: p } of this.gaps.values())
        requireProof(end <= p.offset || packet.offset >= p.offset + p.length);
      this.gaps.set(packet.offset, { packet, bytes: bytes.slice() });
      return null;
    }
    this.append(packet, bytes);
    while (this.gaps.size) {
      const next = this.gaps.get(this.cursor);
      if (!next) {
        requireProof(this.hole[0].end > this.cursor);
        break;
      }
      this.gaps.delete(this.cursor);
      this.append(next.packet, next.bytes);
    }
    if (!this.ended) return null;
    if (!this.manifest || this.gaps.size || this.index !== this.begin.objects)
      throw new Error("Incomplete chat transfer");
    // A sealed successor owns encoded bytes only. A held reference can be
    // much larger than the frame that names it. Resolve at ordered dispatch.
    const plan = this.manifest;
    return {
      projectedBytes: plan.pieces.reduce(
        (n, piece) => n + piece.definition.bytes,
        0,
      ),
      decode: () => decode(this.scope, this.begin, plan, this.definitions),
      definitions: this.definitions,
    };
  }

  private append(p: ChatPartFragment, bytes: Uint8Array): void {
    requireProof(
      p.object === this.index && p.objectOffset === this.cursor - this.start,
    );
    // Charge once in contiguous order, including formerly buffered holes.
    this.framing += this.scope.framing?.(p, bytes) ?? 0;
    requireProof(this.framing <= (this.begin.framingBytes ?? 65536));
    this.cursor += bytes.length;
    requireProof(p.end === (this.cursor === this.begin.bytes));
    if (!this.index) {
      requireProof(this.cursor <= CHAT_PART_DESCRIPTOR_BYTES);
      if (this.descriptor.length < this.cursor) {
        const page = new Uint8Array(
          Math.min(
            this.begin.bytes,
            CHAT_PART_DESCRIPTOR_BYTES,
            Math.max(1024, this.cursor, 2 * this.descriptor.length),
          ),
        );
        page.set(this.descriptor);
        this.descriptor = page;
      }
      this.descriptor.set(bytes, p.offset);
      if (!p.objectEnd) return;
      this.manifest = readManifest(
        this.descriptor.subarray(0, this.cursor),
        this.scope,
        this.begin,
      );
      this.descriptor = new Uint8Array(0);
      this.expected = this.manifest.pieces
        .filter((piece) => piece.object !== null)
        .map((piece) => piece.definition);
    } else {
      const def = this.expected[this.index - 1];
      requireProof(
        !!def &&
          p.objectOffset + bytes.length <= def.bytes &&
          p.objectEnd === (p.objectOffset + bytes.length === def.bytes),
      );
      if (!this.buffer) {
        requireProof(
          p.definition !== null && sameDefinition(def, p.definition),
        );
        this.buffer = new Uint8Array(def.bytes);
      }
      this.buffer.set(bytes, p.objectOffset);
      if (!p.objectEnd) return;
      requireProof(bytesToHex(sha256(this.buffer)) === def.witness);
      this.definitions.push({ definition: def, bytes: this.buffer });
      this.buffer = null;
    }
    this.start = this.cursor;
    this.index++;
    this.ended = p.end;
  }
}
