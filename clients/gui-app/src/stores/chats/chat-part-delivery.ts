import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  isTailHydrated,
  isOrdinalSeated,
  transcriptTailEnd,
  type OrdinalRange,
  type TranscriptWindow,
} from "./transcript-window";
import {
  chatPartReader,
  type ChatPartDestination,
} from "@traycer-clients/shared/host-transport/chat-part-receiver";
import type { ChatPartReader } from "@traycer-clients/shared/host-transport/chat-part-decoder";

export interface ChatPartLease {
  readonly capacity: number;
  readonly reserveDecode: ChatPartDestination["reserveDecode"];
  readonly close: () => void;
}
interface Owner {
  readonly epicId: string;
  readonly chatId: string;
  readonly current: () => boolean;
  readonly restart: () => void;
  readonly reserve: () => ChatPartLease | null;
  readonly accepted: () => number;
  readonly opened: (lease: ChatPartLease) => void;
  readonly closed: (lease: ChatPartLease) => void;
  readonly outcome: (id: string, reason: "moved" | "refused") => void;
  readonly bind: (id: string, transfer: number, cancel: () => void) => boolean;
  readonly read: (id: string) => ChatRead | undefined;
  readonly bootstrap: (value: boolean) => void;
  readonly repairStarted: (through: number) => void;
  readonly obsolete: (id: string) => boolean;

  readonly afterCommit: (ack: () => void) => void;
  readonly taking: (through: number) => void;
  readonly continuation: (
    epoch: number,
    kind: "skeletonChunk" | "accumulatedChanges",
    through: number,
  ) => void;
}

// Keep the store's normal write marks, request retirement and planning.
// Physical continuations are never independent rows on this boundary.
function admit(owner: Owner): ChatPartDestination["commit"] {
  return (frame, purpose, apply) => {
    if (!owner.current()) return false;
    const before = owner.accepted();
    if ("through" in purpose) owner.taking(purpose.through);
    const read =
      "requestId" in purpose ? owner.read(purpose.requestId) : undefined;
    owner.bootstrap(purpose.type === "snapshot");
    try {
      apply();
    } finally {
      owner.bootstrap(false);
    }
    if ("requestId" in purpose)
      return owner.current() && read?.delivered === true;
    if (!owner.current()) return false;
    return (
      (purpose.type !== "snapshot" && purpose.type !== "resnapshot") ||
      (frame.kind === "snapshot" && owner.accepted() !== before)
    );
  };
}
export function bindChatPartDelivery(owner: Owner): ChatPartReader {
  const commit = admit(owner);
  return chatPartReader(() => {
    const lease = owner.reserve();
    if (!lease) return null;
    owner.opened(lease);
    return {
      epicId: owner.epicId,
      chatId: owner.chatId,
      capacity: lease.capacity,
      reserveDecode: lease.reserveDecode,
      commit,
      afterCommit: owner.afterCommit,
      cancelled: (id) => owner.outcome(id, "moved"),
      outcome: owner.outcome,
      bind: owner.bind,
      obsolete: owner.obsolete,
      progress: (p) => {
        if (!owner.current()) return;
        if (p.type === "resnapshot" && p.rebuild)
          owner.repairStarted(p.through);
        if (p.type === "state" && p.continuation)
          owner.continuation(
            p.continuation.epoch,
            p.continuation.kind,
            p.through,
          );
      },
      close: () => {
        owner.closed(lease);
        lease.close();
      },
    };
  }, owner.restart);
}

// Reattach to the existing host transfer. Once a prefix arrives the decoder
// owns repairs. Closing the lease also cancels unadmitted requests.
function watchChatAdmission(send: () => void, expire: () => void): () => void {
  let attempts = 0;
  const retry = () => {
    if (timer === null) return;
    if (++attempts === 3) {
      timer = null;
      expire();
      return;
    }
    timer = window.setTimeout(retry, 30000);
    send();
  };
  let timer: number | null = window.setTimeout(retry, 40000);
  return () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
}

type End = "delivered" | "refused" | "superseded" | "replaced";
type Binding = { kind: "admitted"; transfer: number; cancel: () => void };
type ReadState = { kind: "asked"; stop: () => void } | Binding | { kind: End };
type ReadEvent = Binding | { kind: End };

// The ledger and write-mark index point at this same obligation. Only the
// first terminal event unlinks it. Callbacks can re-enter the planner.
export class ChatRead {
  private state: ReadState;
  constructor(
    readonly remaining: number,
    private readonly release: (end: End) => void,
    resend: () => void,
    expire: () => void,
  ) {
    this.state = {
      kind: "asked",
      stop: watchChatAdmission(resend, () => {
        if (this.transition({ kind: "refused" })) expire();
      }),
    };
  }
  get delivered(): boolean {
    return this.state.kind === "delivered";
  }

  // A move may cross both a scoped result and a transfer cancellation. Only
  // the first event consumes credit. The old slot is free before any callback.
  move(charge: (remaining: number) => boolean, fallback: () => void): boolean {
    if (this.state.kind !== "asked" && this.state.kind !== "admitted")
      return false;
    if (charge(this.remaining)) return this.transition({ kind: "replaced" });
    if (this.transition({ kind: "refused" })) fallback();
    return false;
  }

  transition(event: ReadEvent): boolean {
    const current = this.state;
    if (current.kind !== "asked" && current.kind !== "admitted") return false;
    if (event.kind === "admitted" && current.kind === "admitted")
      return current.transfer === event.transfer;
    if (current.kind === "asked") current.stop();
    this.state = event;
    if (event.kind !== "admitted") {
      this.release(event.kind);
      if (current.kind === "admitted" && event.kind !== "delivered")
        current.cancel();
    }
    return true;
  }
}

// Remaining fresh mints, shared by all consumers of a moved interval.
export function availableMoves(
  previous: number,
  passiveRemaining: number,
  catchUpRemaining: number,
): number {
  return Math.min(previous, passiveRemaining, catchUpRemaining);
}

// A move spends the same allowance for every descendant of a read. Keep
// only intervals and counters for unresolved work. Bodies and request IDs
// never survive retirement here. A new authority starts with an empty set.
interface MoveSpan extends OrdinalRange {
  readonly epoch: number;
  readonly credit: { remaining: number };
}
export class ChatMoveBudget {
  private spans: MoveSpan[] = [];
  clear(): void {
    this.spans = [];
  }
  charge(epoch: number, range: OrdinalRange, limit: number): boolean {
    this.spans = this.spans.filter((span) => span.epoch === epoch);
    const credits = new Set(
      this.spans
        .filter(
          (span) =>
            span.fromOrdinal < range.toOrdinal &&
            range.fromOrdinal < span.toOrdinal,
        )
        .map((span) => span.credit),
    );
    const left = Math.min(
      limit,
      ...Array.from(credits, (credit) => credit.remaining),
    );
    if (left <= 0 || this.spans.length >= 32) return false;
    for (const credit of credits) credit.remaining = left - 1;
    this.spans.push({ ...range, epoch, credit: { remaining: left - 1 } });
    return true;
  }
  served(epoch: number, range: OrdinalRange): void {
    const kept: MoveSpan[] = [];
    for (const span of this.spans) {
      if (
        span.epoch !== epoch ||
        span.toOrdinal <= range.fromOrdinal ||
        span.fromOrdinal >= range.toOrdinal
      )
        kept.push(span);
      else {
        if (span.fromOrdinal < range.fromOrdinal)
          kept.push({ ...span, toOrdinal: range.fromOrdinal });
        if (span.toOrdinal > range.toOrdinal)
          kept.push({ ...span, fromOrdinal: range.toOrdinal });
      }
    }
    // Conservatively retain debt rather than dropping a counter on overflow.
    if (kept.length <= 32) this.spans = kept;
  }
}
export const bootstrapSeated = (
  window: TranscriptWindow,
  snapshot: Parameters<
    ChatStreamCallbacks["onWindowedSnapshot"]
  >[0]["snapshot"],
): boolean => {
  if (
    window.invalidated ||
    window.rowCount !== snapshot.rowCount ||
    window.epoch !== snapshot.transcriptEpoch ||
    !isTailHydrated(window)
  )
    return false;
  if (!snapshot.rowCount) return true;
  if (transcriptTailEnd(window) !== snapshot.rowCount) return false;
  const last = snapshot.rowCount - 1;
  const retained = window.skeleton[last];
  const served = snapshot.indexSuffix?.entries.at(-1);
  if (retained && retained.rowId !== snapshot.tail.rowIds?.at(-1)) return false;
  if (
    retained &&
    window.focused &&
    (!served ||
      served.focusedClass !== retained.focusedClass ||
      JSON.stringify(served.focusedExchangeAgentIds) !==
        JSON.stringify(retained.focusedExchangeAgentIds))
  )
    return false;
  return isOrdinalSeated(window, last);
};
