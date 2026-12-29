import type {
  ReadTurnFrame,
  RecordKey,
  RecordRef,
  ReleaseTurnFrame,
  TurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "./recovery-ledger";
import {
  declareTurnRecords,
  heldRecordKey,
  type RangeDeclaration,
} from "./range-record-cache";
import { validateTurnAnswer } from "./range-answer-validation";
import type {
  TaggedLedgerEntry,
  TurnReadPlanner,
  TurnReduction,
} from "./turn-records";

interface Pending {
  readonly request: ReadTurnFrame["request"];
  readonly declaration: RangeDeclaration | null;
  readonly oversized: boolean;
}

interface Retry {
  readonly at: number;
  readonly delay: number;
}

function key({ kind, id }: RecordKey): string {
  return heldRecordKey(kind, id);
}

function orderedDemand(
  state: TurnReduction,
  demand: ReadonlySet<string>,
): Set<string> {
  const ordered = new Set<string>();
  for (const id of demand) {
    if (ordered.has(id)) continue;
    ordered.add(id);
    for (const other of state.publication.linked.get(id) ?? [])
      ordered.add(other);
  }
  return ordered;
}

function heldRecords(declaration: RangeDeclaration | null): RecordRef[] {
  if (!declaration) return [];
  return Array.from(declaration.copies.values(), ({ kind, id, tag }) => ({
    kind,
    id,
    tag,
  }));
}

/**
 * One planner per attached view. On each viewport or demand change pass
 * plan() the complete set, visible groups before prefetch, even when empty.
 * Report each rejected read to sendFailed(frame) immediately. On writable,
 * plan again. Accepted reads stay pending until answered(frame), preempted
 * by a later plan or evicted with release(ids). Send those releases and
 * reset() on close. Only an explicit retry answer schedules a timed retry.
 */
export function createTurnReadPlanner(
  scope: Pick<ReadTurnFrame, "epicId" | "chatId">,
): TurnReadPlanner & {
  readonly pins: readonly RangeDeclaration[];
  sendFailed(frame: ReadTurnFrame): void;
} {
  const address = {
    epicId: scope.epicId,
    chatId: scope.chatId,
    hasBinaryPayload: false,
  } as const;
  let pending = new Map<string, Pending>();
  const unavailable = new Map<string, Map<string, string>>();
  const retries = new Map<string, Retry>();
  let sequence = 0;

  function wanted(
    state: TurnReduction,
    id: string,
  ): ReadTurnFrame["request"]["want"] {
    const target = state.targets.get(id);
    if (!target || state.check.has(id)) {
      unavailable.delete(id);
      return "all";
    }
    const denied = unavailable.get(id);
    const missing = target.missing;
    if (!denied) return missing.map(({ kind, id }) => ({ kind, id }));
    const remaining = new Map<string, string>();
    const want: RecordKey[] = [];
    for (const ref of missing) {
      const k = key(ref);
      if (denied.get(k) === ref.tag) remaining.set(k, ref.tag);
      else want.push({ kind: ref.kind, id: ref.id });
    }
    if (remaining.size) unavailable.set(id, remaining);
    else unavailable.delete(id);
    return want;
  }

  function prepare(
    state: TurnReduction,
    turnId: string,
    large: boolean,
  ): Pending | null {
    const want = wanted(state, turnId);
    if (want !== "all" && !want.length) {
      retries.delete(turnId);
      return null;
    }
    const retry = retries.get(turnId);
    if (retry && retry.at > Date.now()) return null;
    const declaration = declareTurnRecords(state, new Set([turnId]));
    let bytes = 0;
    if (declaration)
      for (const copy of declaration.copies.values()) bytes += copy.bytes;
    const oversized = bytes > TRANSCRIPT_WINDOW_MAX_BYTES;
    if (oversized && large) {
      // The active large read will wake planning. An expired retry timer
      // would otherwise continually wake it while the slot is occupied.
      retries.delete(turnId);
      return null;
    }
    sequence++;
    const request = {
      turnId,
      requestId: "turn_" + sequence,
      want,
      held: heldRecords(declaration),
    };
    return { request, declaration, oversized };
  }

  function keepPending(
    state: TurnReduction,
    read: Pending,
    large: boolean,
  ): boolean {
    const { turnId } = read.request;
    if (large && read.oversized) return false;
    return (
      state.check.has(turnId) || state.targets.get(turnId)?.missing.length !== 0
    );
  }

  function plan(
    state: TurnReduction,
    demand: ReadonlySet<string>,
  ): ReadTurnFrame[] {
    const ordered = orderedDemand(state, demand);
    for (const id of unavailable.keys())
      if (!ordered.has(id)) unavailable.delete(id);
    for (const id of retries.keys()) if (!ordered.has(id)) retries.delete(id);
    const frames: ReadTurnFrame[] = [];
    // Reassign the bounded slots in current priority order. Retiring the
    // request also drops its pins and stops a late denial from suppressing
    // a later visit. A stale reply can still carry ordered manifests.
    const selected = new Map<string, Pending>();
    let large = false;
    for (const turnId of ordered) {
      if (selected.size === MAX_OUTSTANDING_HYDRATION_REQUESTS) break;
      const previous = pending.get(turnId);
      if (previous && !keepPending(state, previous, large)) {
        retries.delete(turnId);
        continue;
      }
      const read: Pending | null = previous ?? prepare(state, turnId, large);
      if (!read) continue;
      large ||= read.oversized;
      selected.set(turnId, read);
      if (!previous)
        frames.push({ kind: "readTurn", ...address, request: read.request });
    }
    pending = selected;
    return frames;
  }

  function stopUnavailable(frame: TurnFrame): void {
    const answer = frame.answer;
    if (!answer || !answer.unavailable.length) return;
    const denied = unavailable.get(answer.turnId) ?? new Map<string, string>();
    const keys = new Set(answer.unavailable.map(key));
    for (const t of frame.turns)
      for (const ref of t.order)
        if (keys.has(key(ref))) denied.set(key(ref), ref.tag);
    unavailable.set(answer.turnId, denied);
  }

  function answered(frame: TurnFrame): readonly TaggedLedgerEntry[] | null {
    const { answer } = frame;
    if (
      !answer ||
      frame.epicId !== scope.epicId ||
      frame.chatId !== scope.chatId
    )
      return null;
    const { turnId, requestId } = answer;
    const read = pending.get(turnId);
    // A retired request cannot release a newer pin or confirm its bytes.
    // Its ordered manifests still pass through the session's normal fold.
    if (!read || read.request.requestId !== requestId) {
      if ([...pending.values()].some((p) => p.request.requestId === requestId))
        return null;
      return [];
    }
    pending.delete(turnId);
    const entries = validateTurnAnswer(frame, read.request, read.declaration);
    if (!entries) return null;
    if (answer.status === "retry") {
      const delay = Math.min(5000, (retries.get(turnId)?.delay ?? 50) * 2);
      retries.set(turnId, { delay, at: Date.now() + delay });
    } else {
      retries.delete(turnId);
      stopUnavailable(frame);
    }
    return entries;
  }

  function release(turnIds: readonly string[]): ReleaseTurnFrame[] {
    const frames: ReleaseTurnFrame[] = [];
    for (const turnId of new Set(turnIds)) {
      pending.delete(turnId);
      retries.delete(turnId);
      unavailable.delete(turnId);
      frames.push({
        kind: "releaseTurn",
        ...address,
        turnId,
      });
    }
    return frames;
  }

  return {
    plan,
    answered,
    sendFailed({ request }) {
      const { turnId, requestId } = request;
      if (pending.get(turnId)?.request.requestId !== requestId) return;
      pending.delete(turnId);
      retries.delete(turnId);
    },
    release,
    get pins() {
      return [...pending.values()].flatMap((p) =>
        p.declaration ? [p.declaration] : [],
      );
    },
    get retryDelayMs() {
      if (pending.size >= MAX_OUTSTANDING_HYDRATION_REQUESTS) return null;
      let next = Infinity;
      for (const [id, retry] of retries)
        if (!pending.has(id)) next = Math.min(next, retry.at);
      return Number.isFinite(next) ? Math.max(0, next - Date.now()) : null;
    },
    reset() {
      pending.clear();
      retries.clear();
      unavailable.clear();
    },
  };
}
