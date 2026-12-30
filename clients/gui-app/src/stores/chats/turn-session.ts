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
  transcriptTailEnd,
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
type TurnViewport = OrdinalRange & {
  readonly readAheadFrom?: number | undefined;
};

interface RangeResult {
  readonly window: TranscriptWindow;
  readonly accepted: ReadonlySet<string>;
  /** A verified page proves its cut even when no offered tag matched.
   * An ignored answer proves neither the cut nor any content. */
  readonly response: OpenChatRangeResponse | null;
}

// An offer can be valid without satisfying a single current target. Only
// count rows selected by this subscription, with this answer's exact tags.
function acceptedRows(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
): RangeResult {
  const accepted = new Set<string>();
  if (window.invalidated) return { window, accepted, response: null };
  const messages = new Set<string>();
  const events = new Set<string>();
  const unavailable = new Set(response.incompleteRowIds);
  const tags = response.recordTags;
  const turns = window.turns;
  const matched = new Map<string, boolean>();
  function matches(turnId: string) {
    const known = matched.get(turnId);
    if (known !== undefined) return known;
    if (!tags || !turns || turns.frozen.has(turnId)) return false;
    const order = turns.published.get(turnId)?.manifest.order;
    if (!order?.length) return false;
    const same = order.every(
      ({ kind, id, tag }) =>
        (kind === "message" ? tags.messages : tags.events)[id] === tag,
    );
    matched.set(turnId, same);
    if (same) {
      for (const { kind, id } of order)
        (kind === "message" ? messages : events).add(id);
    }
    return same;
  }
  for (const { turnId, rowId, ordinal } of window.turnLayout?.rows ?? []) {
    if (
      ordinal !== null &&
      response.rowIds[ordinal - response.fromOrdinal] === rowId &&
      !unavailable.has(rowId) &&
      matches(turnId)
    )
      accepted.add(rowId);
  }
  return {
    window,
    accepted,
    response: {
      ...response,
      messages: response.messages.filter((m) => messages.has(m.messageId)),
      events: response.events.filter((e) => events.has(e.eventId)),
      incompleteRowIds: response.rowIds.filter((id) => !accepted.has(id)),
    },
  };
}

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
  ): RangeResult | null;
  declare(
    window: TranscriptWindow,
    range: OrdinalRange,
  ): RangeDeclaration | null;
  plan(
    window: TranscriptWindow,
    visible: TurnViewport | null,
    activeTurnId: string | null,
    required: readonly number[],
  ): number | null;
  indexed(window: TranscriptWindow): TranscriptWindow;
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

// A steer-only page carries every message but no decorating events. Once the
// opening hook has named its screen, finish such owners in the background,
// nearest first. Earlier planning would fill the eight slots before that hook
// could name the rows the reader is waiting for.
function addReadAhead(
  window: TranscriptWindow,
  state: TurnReduction,
  visible: TurnViewport | null,
  demand: Set<string>,
) {
  const ahead: [string, number][] = [];
  const steers: [string, number][] = [];
  const start = visible?.fromOrdinal ?? window.rowCount;
  const from = visible?.readAheadFrom ?? start;
  for (const id of state.publication.frozen) {
    if (demand.has(id)) continue;
    const target = state.targets.get(id);
    if (!target || target.manifest.state !== "present") continue;
    const missing = target.missing;
    if (!missing.length) continue;
    const { distance, steerOnly, inPage } = readAheadPosition(
      window,
      target,
      from,
      start,
    );
    if (inPage) ahead.push([id, distance]);
    else if (
      distance !== Infinity &&
      steerOnly &&
      missing.every((ref) => ref.kind === "event")
    )
      steers.push([id, distance]);
  }
  for (const group of [ahead, steers]) {
    group.sort((a, b) => a[1] - b[1]);
    for (const [id] of group) demand.add(id);
  }
}

function readAheadPosition(
  window: TranscriptWindow,
  selection: TurnSelection,
  from: number,
  start: number,
) {
  let distance = Infinity;
  let steerOnly = true;
  let inPage = false;
  for (const row of selection.manifest.placement.rows) {
    if (row.hidden || row.ordinal === null) continue;
    const at = row.ordinal;
    const entry = window.skeleton[at];
    if (entry && entry.rowId !== row.rowId) continue;
    if (entry?.role !== "user") steerOnly = false;
    distance = Math.min(distance, Math.abs(start - at));
    if (at >= from && at < start) inPage = true;
  }
  return { distance, steerOnly, inPage };
}

// Only targets come from this subscription. A held picture can have a
// higher revision from a previous host even at the very same epoch.
function missingRows(
  window: TranscriptWindow,
  { publication, targets }: TurnReduction,
) {
  const index = skeletonOrdinalByRowId(window.skeleton);
  const absent = new Map<string, Set<string>>();
  function linkedReplacement(id: string) {
    // A rename can also change the owner ID. Keep the predecessor
    // until the replacement named by this index can be published.
    if (publication.published.has(id) && publication.frozen.has(id)) {
      for (const peer of publication.linked.get(id) ?? []) {
        if (peer === id) continue;
        const replacement = targets.get(peer)?.manifest.placement;
        if (
          replacement &&
          (!precedesIndex(replacement, window) ||
            replacement.rows.some((row) => index.has(row.rowId)))
        )
          return true;
      }
    }
    return false;
  }
  function check(id: string) {
    const held = publication.published.get(id);
    const target = targets.get(id);
    const current = target?.manifest.placement;
    if (current && !precedesIndex(current, window)) return;
    if (linkedReplacement(id)) return;
    const rows = (held ?? target)?.manifest.placement.rows;
    if (!rows) return;
    // A steer can rename every row in the group. The old picture stays
    // intact until the staged replacement can take its place.
    if (
      target &&
      target !== held &&
      (target.manifest.placement.rows.some((row) => index.has(row.rowId)) ||
        rows.some((row) => index.has(row.rowId)))
    )
      return;
    for (const { rowId, ordinal } of rows) {
      if (ordinal === null || index.has(rowId)) continue;
      const removed = absent.get(id) ?? new Set<string>();
      removed.add(rowId);
      absent.set(id, removed);
    }
  }
  for (const id of publication.published.keys()) check(id);
  // A pending read can also lose its last row before the first paint.
  for (const id of publication.frozen)
    if (!publication.published.has(id)) check(id);
  return absent;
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
      position: { epoch: window.epoch, indexRevision: window.indexRevision },
      bodies: snapshot.tail,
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
  ): RangeResult | null {
    if (reconnect) return { window, accepted: new Set(), response: null };
    const verified = validateTurnRange(range, decl);
    if (!verified) return null;
    let next = apply(window, { kind: "offer", bodies: verified.bodies });
    if (verified.entries.length)
      next = apply(next, { kind: "offerPinned", entries: verified.entries });
    if (range.incompleteRowIds?.length) {
      const incomplete = new Set(range.incompleteRowIds);
      next = withUnavailableTurnRows(
        next,
        range.rowIds.flatMap((rowId, offset) =>
          incomplete.has(rowId)
            ? [{ rowId, ordinal: range.fromOrdinal + offset, hidden: false }]
            : [],
        ),
      );
    }
    return acceptedRows(next, verified.complete);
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
    const replacements = new Set<string>();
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
          // A covered place awaiting its replacement is the first visible
          // read, ahead of rechecking frozen bodies already on screen.
          if (!onScreen.has(id) && !window.turns?.published.has(id))
            replacements.add(id);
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
    // Preserve manifest order without creating a generator for each
    // branch of the immutable slot tree on every viewport report.
    for (const id of targets.keys()) {
      const target = targets.get(id);
      if (target) includePlacement(id, target);
    }
    return {
      visible: replacements.size
        ? new Set([...replacements, ...onScreen])
        : onScreen,
      all: demand,
    };
  }
  function plan(
    window: TranscriptWindow,
    visible: TurnViewport | null,
    activeTurnId: string | null,
    required: readonly number[],
  ): number | null {
    if (!state || reconnect) return null;
    // The reducer freezes every owner still missing a body or a check.
    // Even a fully loaded screen can owe a release or have a read in
    // flight when a range reached us first. Let the planner handle those.
    if (!state.publication.frozen.size && reads.idle) return null;
    const end = visible?.toOrdinal ?? transcriptTailEnd(window);
    const screen = visible ?? {
      fromOrdinal: Math.max(0, end - 1),
      toOrdinal: end,
    };
    const interest = readInterest(window, screen, required, state.targets);
    if (activeTurnId !== null && state.targets.has("t/" + activeTurnId))
      interest.all.add("t/" + activeTurnId);
    if (visible || required.length)
      addReadAhead(window, state, visible, interest.all);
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
      !skeletonComplete ||
      invalidated ||
      recordParts?.length
    )
      return window;
    const absent = missingRows(window, state);
    if (!absent.size) return window;
    const next = apply(window, { kind: "prune", epoch, indexRevision, absent });
    sendReads(reads.release(state, [...absent.keys()]));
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
    sendReads(reads.release(state, ids));
    return next;
  }
  function disconnect(window: TranscriptWindow) {
    if (reconnect) return;
    reconnect = true;
    reads.reset();
    // Keep the last picture until the new stream supplies its own count.
    // A live send may already be past the previous index's end.
    if (window.opening && window.turnLayout) {
      const positions = { fallback: window.turnLayout.rows, parts: [] };
      return apply({ ...window, opening: positions }, { kind: "reconnect" });
    }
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
