import type { RecordStreamFrame } from "@traycer-clients/shared/host-transport/chat-record-transfer";
import type {
  ReadTurnFrame,
  ReleaseTurnFrame,
  TurnFrame,
  RecordFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { openingSelection } from "./opening-records";
import { createTurnReducer, precedesIndex } from "./turn-manifests";
import { createTurnReadPlanner } from "./turn-record-reads";
import {
  installTurnPublication,
  skeletonOrdinalByRowId,
  withUnavailableTurnRows,
  type TranscriptWindow,
  type OrdinalRange,
} from "./transcript-window";
import {
  declareTurnRecords,
  type RangeDeclaration,
} from "./range-record-cache";
import { validateTurnRange } from "./range-answer-validation";
import type { TurnInput, TurnReduction, TurnSelection } from "./turn-records";

type Opening = Pick<
  Extract<RecordStreamFrame, { kind: "snapshot" }>["snapshot"],
  "turns" | "liveTurnIds" | "tail" | "openingRows"
>;
type Request = ReadTurnFrame | ReleaseTurnFrame;
export interface TurnSession {
  opening(preview: TranscriptWindow): TranscriptWindow;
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
  indexed(window: TranscriptWindow): TranscriptWindow;
  evicted(window: TranscriptWindow): TranscriptWindow;
  disconnect(window: TranscriptWindow): TranscriptWindow | undefined;
  rest(): void;
  readonly pins: readonly RangeDeclaration[];
}

function missingPlacements(
  window: TranscriptWindow,
  turnLayout: NonNullable<TranscriptWindow["turnLayout"]>,
  targets: TurnReduction["targets"],
) {
  const index = window.skeletonComplete
    ? skeletonOrdinalByRowId(window.skeleton)
    : null;
  const absent = new Map<string, Set<string>>();
  const seated = turnLayout.preview.size
    ? new Set(turnLayout.rows.map((row) => row.ordinal))
    : null;
  for (const { turnId, rowId, ordinal, at } of turnLayout.rows) {
    if (turnLayout.preview.has(turnId)) {
      // Before a replacement body arrives the old one is the only row
      // drawable here. A smaller count retires out-of-bounds rows at once.
      if (ordinal !== null || (at < window.rowCount && !seated?.has(at)))
        continue;
    } else if (!index || index.has(rowId)) continue;
    // Only targets are from this subscription. A frozen previous host
    // can have a much higher revision at the very same epoch.
    const target = targets.get(turnId)?.manifest.placement;
    if (target && !precedesIndex(target, window)) continue;
    const rows = absent.get(turnId) ?? new Set<string>();
    rows.add(rowId);
    absent.set(turnId, rows);
  }
  return absent;
}

function intersects(range: OrdinalRange, ordinal: number): boolean {
  if (range.runs)
    return range.runs.some(
      (run) => ordinal >= run.fromOrdinal && ordinal < run.toOrdinal,
    );
  return ordinal >= range.fromOrdinal && ordinal < range.toOrdinal;
}

/** One reducer per subscription. Each install advances the window's incremental ledger.
 * Only the final window of a group of offers goes out to subscribers. */
export function createTurnSession(
  scope: { epicId: string; chatId: string },
  send: (request: Request) => boolean,
): TurnSession {
  const reducer = createTurnReducer();
  const reads = createTurnReadPlanner(scope);

  let state: TurnReduction | null = null;
  let reconnect = true;

  function apply(window: TranscriptWindow, input: TurnInput): TranscriptWindow {
    state = reducer.apply(input);
    return installTurnPublication(window, state.publication);
  }
  // The body replacing a preview can arrive after its index entry.
  // A word inside an already seated row cannot change placement.
  function reconcilePreview(before: TranscriptWindow, next: TranscriptWindow) {
    return before.turnLayout?.preview.size &&
      before.turnLayout.rows !== next.turnLayout?.rows
      ? indexed(next)
      : next;
  }
  function opening(preview: TranscriptWindow) {
    const held = apply(preview, openingSelection(preview, scope.chatId));
    return apply(held, { kind: "reconnect" });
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
    return indexed(next);
  }
  function frame(
    window: TranscriptWindow,
    frame: TurnFrame | RecordFrame,
  ): TranscriptWindow | null {
    if (reconnect) return window;
    const pins =
      frame.kind === "turn" && frame.answer ? reads.answered(frame) : [];
    if (pins === null) return null;
    let next = apply(window, frame);
    if (pins.length) next = apply(next, { kind: "offerPinned", entries: pins });
    next = reconcilePreview(window, next);
    if (frame.kind !== "turn" || frame.answer?.status !== "unavailable")
      return next;
    const id = frame.answer.turnId;
    const target = next.turns?.targets?.get(id);
    if (
      target?.manifest.placement.epoch !== next.epoch ||
      !reads.denied(id, target.missing)
    )
      return next;
    return withUnavailableTurnRows(next, target.manifest.placement.rows);
  }
  function range(
    window: TranscriptWindow,
    range: OpenChatRangeResponse,
    decl: RangeDeclaration | null,
  ): TranscriptWindow | null {
    if (reconnect) return window;
    const verified = validateTurnRange(range, decl);
    if (!verified) return null;
    let next = apply(window, { kind: "offer", bodies: verified.bodies });
    if (verified.entries.length)
      next = apply(next, { kind: "offerPinned", entries: verified.entries });
    next = reconcilePreview(window, next);
    if (!range.incompleteRowIds?.length) return next;
    const incomplete = new Set(range.incompleteRowIds);
    return withUnavailableTurnRows(
      next,
      range.rowIds.flatMap((rowId, offset) =>
        incomplete.has(rowId)
          ? [{ rowId, ordinal: range.fromOrdinal + offset, hidden: false }]
          : [],
      ),
    );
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
  function readInterest(
    window: TranscriptWindow,
    screen: OrdinalRange,
    required: readonly number[],
    targets: TurnReduction["targets"],
  ) {
    const onScreen = groups(window, screen);
    const demand = new Set(onScreen);
    const mustLoad = new Set(required);
    const unplaced = new Set<string>();
    for (const row of window.turnLayout?.rows ?? []) {
      if (row.ordinal === null) unplaced.add(row.turnId);
      else if (mustLoad.has(row.ordinal)) demand.add(row.turnId);
    }
    function includePlacement(id: string, selection: TurnSelection) {
      for (const row of selection.manifest.placement.rows) {
        if (row.hidden || row.ordinal === null) continue;
        if (intersects(screen, row.ordinal)) {
          onScreen.add(id);
          demand.add(id);
          break;
        }
        if (mustLoad.has(row.ordinal)) demand.add(id);
      }
    }
    // Before the index reaches the viewport a frozen row can have no
    // current ordinal. The last reported viewport still refers to its old seat.
    for (const id of unplaced) {
      const old = window.turns?.published.get(id);
      if (old && !onScreen.has(id)) includePlacement(id, old);
    }
    for (const [id, target] of targets) includePlacement(id, target);
    return { visible: onScreen, all: demand };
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
    const interest = readInterest(window, screen, required, state.targets);
    if (activeTurnId !== null && state.targets.has("t/" + activeTurnId))
      interest.all.add("t/" + activeTurnId);
    sendReads(reads.plan(state, interest));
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
  function indexed(window: TranscriptWindow): TranscriptWindow {
    const {
      skeletonComplete,
      invalidated,
      recordParts,
      epoch,
      indexRevision,
      turnLayout,
    } = window;
    // A final chunk can end at the opening row count even if a later part
    // was read after an append. Wait for the matching index deltas.
    if (
      !state ||
      reconnect ||
      !turnLayout ||
      (!skeletonComplete && !turnLayout.preview.size) ||
      invalidated ||
      recordParts?.length
    )
      return window;
    const absent = missingPlacements(window, turnLayout, state.targets);
    if (!absent.size) return window;
    const next = apply(window, { kind: "prune", epoch, indexRevision, absent });
    sendReads(
      reads.release(
        [...absent.keys()].filter((id) => !next.turns?.published.has(id)),
      ),
    );
    return next;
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
    opening,
    snapshot,
    frame,
    range,
    declare,
    plan,
    indexed,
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
