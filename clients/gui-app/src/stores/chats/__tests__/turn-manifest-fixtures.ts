import type {
  RecordFrame,
  RecordRef,
  TurnBodies,
  TurnFrame,
  TurnManifest,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { turnMessage, turnEvent } from "./range-record-fixtures";

export const scope = {
  chatId: "chat",
  epicId: "epic",
  hasBinaryPayload: false,
} as const;

export function message(id: string, tag: string): RecordRef {
  return { kind: "message", id, tag };
}

export function manifest(turnId: string, ...order: RecordRef[]): TurnManifest {
  return {
    turnId,
    order,
    placement: { epoch: 1, indexRevision: null, afterRowId: null, rows: [] },
    terminal: false,
    state: order.length ? "present" : "removed",
  };
}

export function bodies(...refs: RecordRef[]): TurnBodies {
  const data: TurnBodies = {
    messages: [],
    events: [],
    recordTags: { messages: {}, events: {} },
  };
  for (const { kind, id, tag } of refs) {
    if (kind === "message") {
      data.messages.push(turnMessage(id, tag));
      data.recordTags.messages[id] = tag;
    } else {
      data.events.push(turnEvent(id, "a"));
      data.recordTags.events[id] = tag;
    }
  }
  return data;
}

export function turn(turns: TurnManifest[], ...refs: RecordRef[]): TurnFrame {
  return {
    ...scope,
    kind: "turn",
    turns,
    bodies: bodies(...refs),
    answer: null,
  };
}

export function delta(
  turnId: string,
  base: RecordRef,
  to: string,
  text: string,
): RecordFrame {
  return {
    ...scope,
    kind: "record",
    turnId,
    recordKind: base.kind,
    id: base.id,
    from: base.tag,
    to,
    change: {
      op: "delta",
      event: {
        type: "text.delta",
        blockId: base.id + "-text",
        timestamp: 100,
        delta: text,
      },
    },
  };
}
