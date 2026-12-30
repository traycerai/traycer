import { muxMessageBodySize } from "@traycer/protocol/host-transport/chunking";
import { MAX_MUX_MESSAGE_BYTES } from "@traycer/protocol/host-transport/mux";
import type {
  PartFrame,
  RecordRef,
  TurnFrame,
  TurnSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import {
  openChatSubscribeWindowedServerFrameSchemaV183,
  type OpenChatSubscribeWindowedServerFrameV183,
} from "@traycer/protocol/host/agent/gui/subscribe";

// Same admission limits as the host pump. Cap metadata even for tiny parts.
const MAX_PARTS = 2048;
const MAX_JSON_BYTES = MAX_MUX_MESSAGE_BYTES - muxMessageBodySize(null, null);

export type WireRecordStreamFrame = Extract<
  OpenChatSubscribeWindowedServerFrameV183,
  { kind: PartFrame["frameKind"] }
>;

/** Callbacks only see full manifests, including after multipart transfer. */
export type RecordStreamFrame =
  | Exclude<WireRecordStreamFrame, { kind: "turn" | "snapshot" }>
  | (Omit<Extract<WireRecordStreamFrame, { kind: "snapshot" }>, "snapshot"> & {
      snapshot: TurnSnapshot;
    })
  | TurnFrame;

function matchesRef(a: RecordRef | null, b: RecordRef | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.kind === b.kind &&
      a.id === b.id &&
      a.tag === b.tag)
  );
}

function transferRef(frame: WireRecordStreamFrame): RecordRef | null {
  if (frame.kind === "record")
    return { kind: frame.recordKind, id: frame.id, tag: frame.to };
  if (frame.kind !== "turn") return null;
  const { messages, events, recordTags } = frame.bodies;
  if (messages.length + events.length !== 1) return null;
  if (messages.length) {
    const id = messages[0].messageId;
    return { kind: "message", id, tag: recordTags.messages[id] };
  }
  const id = events[0].eventId;
  return { kind: "event", id, tag: recordTags.events[id] };
}

function transferRequest(frame: WireRecordStreamFrame): string | null {
  if (frame.kind === "range") return frame.range.requestId;
  if (frame.kind === "turn") return frame.answer?.requestId ?? null;
  return null;
}

/** The pump serializes parts. Never reserve an allocation from an untrusted total. */
export class ChatRecordTransfer {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private readonly chunks: string[] = [];
  private received = 0;
  private readonly header: PartFrame;
  constructor(part: PartFrame) {
    // Retain routing facts only. A full first part costs 699052 base64 characters.
    this.header = { ...part, data: "" };
  }

  append(part: PartFrame): WireRecordStreamFrame | null {
    const h = this.header;
    if (
      part.totalBytes > MAX_JSON_BYTES ||
      this.chunks.length >= MAX_PARTS ||
      part.offset !== this.received ||
      part.totalBytes !== h.totalBytes ||
      part.transferId !== h.transferId ||
      part.requestId !== h.requestId ||
      part.frameKind !== h.frameKind ||
      !matchesRef(part.ref, h.ref)
    )
      throw new Error("Invalid record transfer sequence");
    const binary = atob(part.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    this.received += bytes.length;
    if (!bytes.length || this.received > h.totalBytes)
      throw new Error("Invalid record transfer size");
    const more = this.received < h.totalBytes;
    this.chunks.push(this.decoder.decode(bytes, { stream: more }));
    if (more) return null;
    const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse(
      JSON.parse(this.chunks.join("")),
    );
    if (
      frame.kind !== h.frameKind ||
      frame.chatId !== h.chatId ||
      frame.epicId !== h.epicId ||
      transferRequest(frame) !== h.requestId ||
      !matchesRef(transferRef(frame), h.ref)
    )
      throw new Error("Mismatched record transfer");
    return frame;
  }
  get receivedBytes(): number {
    return this.received;
  }
}
