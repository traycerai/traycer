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
  recordKey,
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
  wanted: boolean;
}

interface Retry {
  readonly at: number;
  readonly delay: number;
}

type RequestFrame = ReadTurnFrame | ReleaseTurnFrame;
type Demand =
  | ReadonlySet<string>
  | {
      readonly visible: ReadonlySet<string>;
      readonly all: ReadonlySet<string>;
    };

function addGroups(
  state: TurnReduction,
  demand: ReadonlySet<string>,
  ordered: Set<string>,
): void {
  for (const id of demand) {
    if (ordered.has(id)) continue;
    ordered.add(id);
    for (const other of state.publication.linked.get(id) ?? [])
      ordered.add(other);
  }
}

function orderedDemand(state: TurnReduction, demand: Demand): Set<string> {
  const ordered = new Set<string>();
  addGroups(state, "visible" in demand ? demand.visible : demand, ordered);
  if ("all" in demand) addGroups(state, demand.all, ordered);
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
 * One planner per subscription. Pass plan() the union of all views' demand,
 * even when empty. A set means all visible. Pass { visible, all } when
 * demand also includes offscreen prefetch. Use release(state, ids) only
 * for shared window evictions. Send either batch synchronously in order.
 * On refusal call sendFailed(frame) for the refused and all skipped frames.
 * Never send reads past a failed release. Plan again on writable, call
 * answered(frame) on replies and reset() on close.
 */
export function createTurnReadPlanner(
  scope: Pick<ReadTurnFrame, "epicId" | "chatId">,
): TurnReadPlanner & {
  readonly pins: readonly RangeDeclaration[];
  readonly idle: boolean;
  denied(turnId: string, missing: readonly RecordRef[]): boolean;
  plan(state: TurnReduction, demand: Demand): readonly RequestFrame[];
  sendFailed(frame: RequestFrame): void;
} {
  const address = {
    epicId: scope.epicId,
    chatId: scope.chatId,
    hasBinaryPayload: false,
  } as const;
  const pending = new Map<string, Pending>();
  // A release can also evict a group with no active read. Keep the old pin
  // only for the lifetime of the outgoing frame unless its send failed.
  let outgoingReleases = new WeakMap<ReleaseTurnFrame, Pending | null>();
  const retryReleases = new Map<string, Pending | null>();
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
      const key = recordKey(ref);
      if (denied.get(key) === ref.tag) remaining.set(key, ref.tag);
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
    // Explicit keys are missing at the requested tag. Only a full check
    // can reuse a held copy and needs to pin it through the reply.
    const declaration =
      want === "all" ? declareTurnRecords(state, new Set([turnId])) : null;
    let bytes = 0;
    if (declaration)
      for (const copy of declaration.copies.values()) bytes += copy.bytes;
    else if (want !== "all") {
      const old = state.publication.published.get(turnId);
      if (old) for (const key of want) bytes += old.get(key)?.bytes ?? 0;
    }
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
    return { request, declaration, oversized, wanted: true };
  }

  function plan(state: TurnReduction, demand: Demand): RequestFrame[] {
    const ordered = orderedDemand(state, demand);
    for (const id of unavailable.keys())
      if (!ordered.has(id)) unavailable.delete(id);
    for (const id of retries.keys()) if (!ordered.has(id)) retries.delete(id);
    // releaseTurn forgets membership at the host. Finish reads for held
    // owners even if a range supplied their last body or they scrolled away.
    const retired = [...pending.keys()].filter((id) => !ordered.has(id));
    const frames: RequestFrame[] = release(state, [
      ...retryReleases.keys(),
      ...retired,
    ]);
    let large = false;
    for (const [id, read] of pending) {
      read.wanted = ordered.has(id);
      large ||= read.oversized;
    }
    for (const turnId of ordered) {
      if (pending.size === MAX_OUTSTANDING_HYDRATION_REQUESTS) break;
      if (pending.has(turnId)) continue;
      const read = prepare(state, turnId, large);
      if (!read) continue;
      large ||= read.oversized;
      pending.set(turnId, read);
      frames.push({ kind: "readTurn", ...address, request: read.request });
    }
    return frames;
  }

  function stopUnavailable(frame: TurnFrame): void {
    const answer = frame.answer;
    if (!answer || !answer.unavailable.length) return;
    const denied = unavailable.get(answer.turnId) ?? new Map<string, string>();
    const keys = new Set(answer.unavailable.map(recordKey));
    for (const t of frame.turns)
      for (const ref of t.order) {
        const key = recordKey(ref);
        if (keys.has(key)) denied.set(key, ref.tag);
      }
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
      if (retryReleases.get(turnId)?.request.requestId === requestId)
        retryReleases.set(turnId, null);
      return [];
    }
    pending.delete(turnId);
    const entries = validateTurnAnswer(frame, read.request, read.declaration);
    if (!entries) return null;
    if (!read.wanted) return entries;
    if (answer.status === "retry") {
      const delay = Math.min(5000, (retries.get(turnId)?.delay ?? 50) * 2);
      retries.set(turnId, { delay, at: Date.now() + delay });
    } else {
      retries.delete(turnId);
      stopUnavailable(frame);
    }
    return entries;
  }

  function release(
    state: TurnReduction,
    turnIds: readonly string[],
  ): ReleaseTurnFrame[] {
    const frames: ReleaseTurnFrame[] = [];
    outgoingReleases = new WeakMap();
    for (const turnId of new Set(turnIds)) {
      if (
        state.targets.has(turnId) ||
        state.publication.published.has(turnId)
      ) {
        // A failed release may have been overtaken by a new manifest.
        const previous = retryReleases.get(turnId);
        if (previous) pending.set(turnId, previous);
        retryReleases.delete(turnId);
        continue;
      }
      const frame = { kind: "releaseTurn", ...address, turnId } as const;
      outgoingReleases.set(
        frame,
        pending.get(turnId) ?? retryReleases.get(turnId) ?? null,
      );
      retryReleases.delete(turnId);
      pending.delete(turnId);
      retries.delete(turnId);
      unavailable.delete(turnId);
      frames.push(frame);
    }
    return frames;
  }

  return {
    plan,
    answered,
    denied(turnId, missing) {
      const denied = unavailable.get(turnId);
      return (
        !!denied &&
        missing.some((ref) => denied.get(recordKey(ref)) === ref.tag)
      );
    },
    sendFailed(frame) {
      if (frame.kind === "releaseTurn") {
        const read = outgoingReleases.get(frame);
        if (read !== undefined) retryReleases.set(frame.turnId, read);
        return;
      }
      const { turnId, requestId } = frame.request;
      if (pending.get(turnId)?.request.requestId !== requestId) return;
      pending.delete(turnId);
      retries.delete(turnId);
    },
    release,
    get idle() {
      return (
        !pending.size &&
        !retryReleases.size &&
        !retries.size &&
        !unavailable.size
      );
    },
    get pins() {
      return [...pending.values(), ...retryReleases.values()].flatMap((p) =>
        p?.declaration ? [p.declaration] : [],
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
      outgoingReleases = new WeakMap();
      retryReleases.clear();
      retries.clear();
      unavailable.clear();
    },
  };
}
