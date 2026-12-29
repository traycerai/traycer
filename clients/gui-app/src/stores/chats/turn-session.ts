import type { RecordStreamFrame } from "@traycer-clients/shared/host-transport/chat-record-transfer";
import type {
  ReadTurnFrame,
  ReleaseTurnFrame,
  TurnFrame,
  RecordFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { createTurnReducer } from "./turn-manifests";
import { createTurnReadPlanner } from "./turn-record-reads";
import {
  installTurnPublication,
  type TranscriptWindow,
  type OrdinalRange,
} from "./transcript-window";
import {
  declareTurnRecords,
  type RangeDeclaration,
} from "./range-record-cache";
import { validateTurnRange } from "./range-answer-validation";
import type { TurnInput, TurnReadPlanner, TurnReduction } from "./turn-records";

type Opening = Pick<
  Extract<RecordStreamFrame, { kind: "snapshot" }>["snapshot"],
  "turns" | "liveTurnIds" | "tail" | "openingRows"
>;
type Request = ReadTurnFrame | ReleaseTurnFrame;
export interface TurnSession {
  snapshot(window: TranscriptWindow, snapshot: Opening): TranscriptWindow;
  frame(
    window: TranscriptWindow,
    frame: TurnFrame | RecordFrame,
  ): TranscriptWindow | null;
  range(
    window: TranscriptWindow,
    range: OpenChatRangeResponse,
    decl: RangeDeclaration | null,
  ): TranscriptWindow | null;
  declare(
    window: TranscriptWindow,
    range: OrdinalRange,
  ): RangeDeclaration | null;
  plan(
    window: TranscriptWindow,
    visible: OrdinalRange | null,
    activeTurnId: string | null,
    required: readonly number[],
  ): number | null;
  evicted(window: TranscriptWindow): TranscriptWindow;
  disconnect(window: TranscriptWindow): TranscriptWindow | undefined;
  rest(): void;
  readonly pins: readonly RangeDeclaration[];
}

function intersects(range: OrdinalRange, ordinal: number): boolean {
  if (range.runs)
    return range.runs.some(
      (run) => ordinal >= run.fromOrdinal && ordinal < run.toOrdinal,
    );
  return ordinal >= range.fromOrdinal && ordinal < range.toOrdinal;
}

/** Only anchors asserted together constrain one another. A retained row's
 * previous anchor is history once a later frame edits the order. */
export function cyclicTurnAnchors(turns: TurnFrame["turns"]): boolean {
  const edges = new Map<string, string>();
  for (const { placement } of turns) {
    let after = placement.afterRowId;
    for (const { rowId } of placement.rows) {
      if (after !== null) edges.set(rowId, after);
      after = rowId;
    }
  }
  // Each row has at most one predecessor. Consume each edge once, even for
  // a long chain whose anchors appear after their dependants on the wire.
  const path = new Set<string>();
  for (const first of edges.keys()) {
    path.clear();
    let current: string | undefined = first;
    while (current !== undefined && edges.has(current)) {
      path.add(current);
      const next: string | undefined = edges.get(current);
      edges.delete(current);
      if (next !== undefined && path.has(next)) return true;
      current = next;
    }
  }
  return false;
}

/** One reducer per subscription. Each install advances the window's incremental ledger.
 * Only the final window of a group of offers goes out to subscribers. */
export function createTurnSession(
  scope: { epicId: string; chatId: string },
  send: (request: Request) => boolean,
): TurnSession {
  const reducer = createTurnReducer();
  const reads: TurnReadPlanner & Pick<TurnSession, "pins"> =
    createTurnReadPlanner(scope);

  let state: TurnReduction | null = null;
  let reconnect = true;

  function apply(window: TranscriptWindow, input: TurnInput): TranscriptWindow {
    state = reducer.apply(input);
    return installTurnPublication(window, state.publication);
  }
  function snapshot(
    window: TranscriptWindow,
    snapshot: Opening,
  ): TranscriptWindow {
    let next = apply(window, {
      kind: "snapshot",
      turns: snapshot.turns,
      liveTurnIds: snapshot.liveTurnIds,
      bodies: snapshot.tail,
      // disconnect() already froze the previous picture, before any new reads.
      revalidate: false,
    });
    reconnect = false;
    for (const run of snapshot.openingRows ?? [])
      next = apply(next, { kind: "offer", bodies: run });
    return next;
  }
  function frame(
    window: TranscriptWindow,
    frame: TurnFrame | RecordFrame,
  ): TranscriptWindow | null {
    if (reconnect) return window;
    const pins =
      frame.kind === "turn" && frame.answer ? reads.answered(frame) : [];
    if (pins === null) return null;
    const next = apply(window, frame);
    return pins.length
      ? apply(next, { kind: "offerPinned", entries: pins })
      : next;
  }
  function range(
    window: TranscriptWindow,
    range: OpenChatRangeResponse,
    decl: RangeDeclaration | null,
  ): TranscriptWindow | null {
    if (reconnect) return window;
    const verified = validateTurnRange(range, decl);
    if (!verified) return null;
    const next = apply(window, { kind: "offer", bodies: verified.bodies });
    return verified.entries.length
      ? apply(next, { kind: "offerPinned", entries: verified.entries })
      : next;
  }
  function groups(window: TranscriptWindow, range: OrdinalRange): Set<string> {
    const ids = new Set<string>();
    for (const row of window.turnLayout?.rows ?? []) {
      if (!row.hidden && intersects(range, row.ordinal ?? row.at))
        ids.add(row.turnId);
    }
    return ids;
  }
  function declare(window: TranscriptWindow, range: OrdinalRange) {
    if (!state || reconnect) return null;
    return declareTurnRecords(state, groups(window, range));
  }
  function plan(
    window: TranscriptWindow,
    visible: OrdinalRange | null,
    activeTurnId: string | null,
    required: readonly number[],
  ): number | null {
    if (!state || reconnect) return null;
    const screen = visible ?? {
      fromOrdinal: Math.max(0, window.rowCount - 1),
      toOrdinal: window.rowCount,
    };
    const demand = groups(window, screen);
    const mustLoad = new Set(required);
    for (const row of window.turnLayout?.rows ?? []) {
      if (row.ordinal !== null && mustLoad.has(row.ordinal))
        demand.add(row.turnId);
    }
    for (const [id, target] of state.targets) {
      if (
        target.manifest.placement.rows.some(
          (row) =>
            !row.hidden &&
            (row.ordinal === null
              ? !visible || screen.toOrdinal >= window.rowCount
              : intersects(screen, row.ordinal) || mustLoad.has(row.ordinal)),
        )
      )
        demand.add(id);
    }
    if (activeTurnId !== null && state.targets.has("t/" + activeTurnId))
      demand.add("t/" + activeTurnId);
    sendReads(reads.plan(state, demand));
    return reads.retryDelayMs;
  }
  // A refused release stops its dependent reads just as a thrown send does.
  // Leave every unsent frame eligible for the next writable notification.
  function sendReads(batch: readonly Request[]) {
    let index = 0;
    try {
      while (index < batch.length && send(batch[index])) index++;
    } finally {
      for (; index < batch.length; index++) reads.sendFailed(batch[index]);
    }
  }
  function evicted(window: TranscriptWindow): TranscriptWindow {
    if (
      !state ||
      !window.turns ||
      (state.publication.published.size === window.turns.published.size &&
        state.publication.frozen.size === window.turns.frozen.size)
    )
      return window;
    const retained = window.turns;
    const previous = new Set([
      ...state.publication.published.keys(),
      ...state.publication.frozen,
    ]);
    const ids = [...previous].filter(
      (id) => !retained.published.has(id) && !retained.frozen.has(id),
    );
    if (!ids.length) return window;
    const next = apply(window, { kind: "evict", turnIds: ids });
    sendReads(reads.release(ids));
    return next;
  }
  function disconnect(window: TranscriptWindow) {
    if (reconnect) return;
    reconnect = true;
    reads.reset();
    return apply(window, { kind: "reconnect" });
  }
  return {
    snapshot,
    frame,
    range,
    declare,
    plan,
    evicted,
    disconnect,
    rest() {
      if (state && !reconnect) sendReads(reads.plan(state, new Set()));
    },
    get pins() {
      return reads.pins;
    },
  };
}
