/**
 * Keeps one index lane subscription's read marks in step with the device's.
 *
 * Read marks live on the device, shared by every window
 * ({@link ArtifactIndexReadMarksPort}). The serving computer holds, per
 * connection, the marks the open request carried and the marks sent since.
 * This tracks what the subscription has been told and tells it what the
 * device holds and it does not, whichever window recorded it:
 *
 * - a mark goes out as `markRead`, once the subscription's coverage is
 *   declared under a history that names it;
 * - a device watermark above the subscription's can travel only in an open
 *   request, so it replaces the subscription, once for each cut it did not
 *   open with;
 * - a mark the lane refused is owed again, a bounded number of times per
 *   `standing`.
 *
 * A mark-all is a request with an outcome. Asked between subscriptions, it
 * goes out on the next one under the same history. Once sent it is never
 * sent again: the lane answers it with a cut of its own, and a second send
 * after a lost answer would mark read what changed in between. It goes with
 * an id of its own, and only the answer naming that id settles it.
 */
import { compareEpicIndexActivity } from "@traycer/protocol/host/epic/index-order";
import type {
  EpicIndexActivity,
  EpicIndexMarkAllOutcome,
  EpicIndexReadMarks,
  EpicIndexReadStanding,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicIndexMarkOutcome } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  epicIndexDeviceReadMarksFromWire,
  epicIndexReadMarksForWire,
  issueEpicIndexWatermark,
  recordEpicIndexReadMark,
  type EpicIndexDeviceReadMarks,
} from "@traycer-clients/shared/epic-lanes/epic-index-read-marks";
import type { ArtifactReadToken } from "./artifact-index-store";

/** Refused marks owed again before the next `standing` says more. */
const MARK_REFUSAL_RETRIES = 3;

/** The device's read marks for this task, as the session reads and records them. */
export interface ArtifactIndexReadMarksPort {
  /** The device's marks for this task, or `null` when it holds none. */
  readonly read: () => EpicIndexDeviceReadMarks | null;
  /**
   * Call `listener` on every change to them, made in this window or another.
   * Returns the unsubscribe.
   */
  readonly subscribe: (listener: () => void) => () => void;
  /** Take what a `standing` says about the device's marks. */
  readonly applyStanding: (standing: EpicIndexReadStanding) => void;
  /** Record a read of `artifactId` at the token's activity in its history. */
  readonly record: (artifactId: string, token: ArtifactReadToken) => void;
}

/**
 * - `issued` - everything at or below the watermark now in force is read.
 * - `refused` - it named a read-mark history the lane no longer holds, so
 *   nothing is marked.
 * - `unconfirmed` - it was sent and its answer is no longer awaited: the
 *   subscription ended first, or a mark-all under a later history took its
 *   place. It may or may not have been applied. Asking again marks read
 *   whatever changed since.
 * - `withheld` - no read state is in force, so nothing reads unread.
 * - `cancelled` - the read-mark history moved on before it went, or the
 *   lane closed before it went, or the task closed.
 */
export type MarkAllReadOutcome =
  | { readonly kind: "issued" }
  | { readonly kind: "refused"; readonly reason: "historyMismatch" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "withheld" }
  | { readonly kind: "cancelled" };

/** The parts of the lane adapter read marks travel on. */
export interface IndexReadLane {
  isDeclared(): boolean;
  readStanding(): EpicIndexReadStanding | null;
  markRead(
    artifactId: string,
    activity: EpicIndexActivity,
  ): EpicIndexMarkOutcome;
  markAllRead(requestId: string): EpicIndexMarkOutcome;
  resubscribe(): void;
}

export interface IndexReadSync {
  /** The marks an open request carries now; the lane's params provider. */
  readonly openRequestMarks: () => EpicIndexReadMarks | null;
  readonly onStanding: (standing: EpicIndexReadStanding) => void;
  readonly onDeclared: () => void;
  readonly onSubscriptionEnded: () => void;
  /**
   * The lane's connection status. While it is `closed` nothing goes on it
   * and nothing waits for it; a close can be recovered, and the next
   * subscription's declaration resumes.
   */
  readonly onStatus: (status: StreamConnectionStatus) => void;
  /** The lane refused the `markRead` of `artifactId`. */
  readonly onMarkRefused: (artifactId: string) => void;
  /** The lane's answer to the mark-all sent as `requestId`. */
  readonly onMarkAllAnswered: (
    requestId: string,
    outcome: EpicIndexMarkAllOutcome,
  ) => void;
  readonly markRead: (artifactId: string, token: ArtifactReadToken) => void;
  readonly markAllRead: () => Promise<MarkAllReadOutcome>;
  readonly dispose: () => void;
}

interface PendingMarkAll {
  readonly history: string;
  /** The id it was sent with; `null` until it goes. */
  requestId: string | null;
  readonly outcome: Promise<MarkAllReadOutcome>;
  readonly settle: (outcome: MarkAllReadOutcome) => void;
}

export function createIndexReadSync(options: {
  readonly readMarks: ArtifactIndexReadMarksPort;
  /** The lane, read when marks travel; it is built after this. */
  readonly lane: () => IndexReadLane;
  /** Runs work after the current task, as the session's flushes do. */
  readonly schedule: (task: () => void) => void;
}): IndexReadSync {
  const { readMarks, lane, schedule } = options;
  /** The marks the latest open request carried, as the lane reads them. */
  let openedWith: EpicIndexDeviceReadMarks | null = null;
  /**
   * Whether the lane may still hold the cut the open request carried: not
   * once it left a `withheld` by issuing a watermark of its own.
   */
  let openCutHeld = true;
  /**
   * The marks the lane holds for this subscription, as far as it has been
   * told; `null` until a `standing` names a history.
   */
  let laneMarks: EpicIndexDeviceReadMarks | null = null;
  /**
   * A `withheld` came since the last `standing` that named a history: no
   * marks were in force, so this side cannot name any the lane kept.
   */
  let withheldSince = false;
  let pendingMarkAll: PendingMarkAll | null = null;
  let nextRequestId = 0;
  let refusals = 0;
  let resubscribeScheduled = false;
  /** The lane's connection is `closed`, until it reports another status. */
  let closed = false;
  let disposed = false;

  function settleMarkAll(outcome: MarkAllReadOutcome): void {
    const pending = pendingMarkAll;
    pendingMarkAll = null;
    pending?.settle(outcome);
  }

  /** Whether a mark-all went on this subscription and waits for its answer. */
  function markAllSent(): boolean {
    return pendingMarkAll !== null && pendingMarkAll.requestId !== null;
  }

  /**
   * A mark-all not yet sent cannot go under `withheld` or another history.
   * One that went waits for its own answer, whatever `standing` says.
   */
  function settleUnsentOn(standing: EpicIndexReadStanding): void {
    const pending = pendingMarkAll;
    if (pending === null || pending.requestId !== null) return;
    if (standing.state === "withheld") {
      settleMarkAll({ kind: "withheld" });
    } else if (standing.history !== pending.history) {
      settleMarkAll({ kind: "cancelled" });
    }
  }

  /** What a `standing` says the lane holds for this subscription. */
  function track(standing: EpicIndexReadStanding): void {
    settleUnsentOn(standing);
    if (standing.state === "withheld") {
      laneMarks = null;
      withheldSince = true;
      return;
    }
    const afterWithheld = withheldSince;
    withheldSince = false;
    if (standing.state === "applied") {
      // The marks the open request carried are in force; any sent since that
      // the lane does not hold go again.
      openCutHeld = true;
      if (laneMarks?.history === standing.history) return;
      laneMarks = openedWith?.history === standing.history ? openedWith : null;
      return;
    }
    // The lane raised its watermark over the marks it held, which after a
    // `withheld` are none this side can name, the open request's cut
    // included: every mark above the watermark goes again, and a higher
    // device cut is carried again. Sending one the lane holds changes nothing.
    if (afterWithheld) openCutHeld = false;
    laneMarks = issueEpicIndexWatermark(
      afterWithheld ? null : (laneMarks ?? openedWith),
      standing.history,
      standing.watermark,
    );
  }

  /** The history marks travel under now, or `null` when none may. */
  function sendableHistory(): string | null {
    if (disposed || closed || !lane().isDeclared()) return null;
    const standing = lane().readStanding();
    if (standing === null || standing.state === "withheld") return null;
    return standing.history;
  }

  function reconcile(): void {
    const history = sendableHistory();
    if (history === null) return;
    sendOwedMarkAll(history);
    sendDeviceMarks(history);
  }

  function sendOwedMarkAll(history: string): void {
    const owed = pendingMarkAll;
    if (owed === null || owed.requestId !== null || owed.history !== history) {
      return;
    }
    // Named before it goes: the lane may answer before the send returns, and
    // the answer must find its id.
    nextRequestId += 1;
    owed.requestId = `mark-all-${String(nextRequestId)}`;
    if (lane().markAllRead(owed.requestId) !== "sent") owed.requestId = null;
  }

  /**
   * Whether the device holds a cut above the lane's that the open request
   * did not carry to it, or that the lane has since let go of.
   */
  function deviceCutAhead(history: string): boolean {
    const device = readMarks.read();
    if (device?.history !== history || laneMarks?.history !== history) {
      return false;
    }
    if (compareEpicIndexActivity(device.watermark, laneMarks.watermark) <= 0) {
      return false;
    }
    return (
      !openCutHeld ||
      openedWith?.history !== history ||
      compareEpicIndexActivity(device.watermark, openedWith.watermark) > 0
    );
  }

  function sendDeviceMarks(history: string): void {
    if (deviceCutAhead(history)) {
      scheduleResubscribe();
      return;
    }
    const device = readMarks.read();
    if (device?.history !== history || laneMarks?.history !== history) return;
    for (const [artifactId, activity] of Object.entries(device.marks)) {
      const next = recordEpicIndexReadMark(
        laneMarks,
        history,
        artifactId,
        activity,
      );
      if (next === null) continue;
      laneMarks = next;
      // Not sent: the subscription is ending, and the next one opens with it.
      if (lane().markRead(artifactId, activity) !== "sent") return;
    }
  }

  /**
   * Replace the subscription after the current task, never inside the
   * lane's own callback, and only if it is still needed by then.
   */
  function scheduleResubscribe(): void {
    if (resubscribeScheduled) return;
    resubscribeScheduled = true;
    schedule(() => {
      resubscribeScheduled = false;
      const history = sendableHistory();
      if (history !== null && deviceCutAhead(history)) lane().resubscribe();
    });
  }

  const stopReading = readMarks.subscribe(reconcile);

  return {
    openRequestMarks() {
      const held = readMarks.read();
      const wire = held === null ? null : epicIndexReadMarksForWire(held);
      openedWith =
        wire === null ? null : epicIndexDeviceReadMarksFromWire(wire);
      openCutHeld = true;
      return wire;
    },

    onStanding(standing) {
      refusals = 0;
      track(standing);
      readMarks.applyStanding(standing);
      reconcile();
    },

    onDeclared: reconcile,

    onSubscriptionEnded() {
      laneMarks = null;
      withheldSince = false;
      // Its answer, if any, went with the subscription.
      if (markAllSent()) settleMarkAll({ kind: "unconfirmed" });
    },

    onStatus(status) {
      closed = status === "closed";
      if (!closed) return;
      // Nothing waits on a closed lane: a close that is recovered later
      // starts a new subscription, and the request is asked again there.
      if (pendingMarkAll === null) return;
      settleMarkAll({ kind: markAllSent() ? "unconfirmed" : "cancelled" });
    },

    onMarkAllAnswered(requestId, outcome) {
      // A request already settled, by its subscription ending or the task
      // closing, is not waiting for this.
      if (pendingMarkAll?.requestId !== requestId) return;
      settleMarkAll(markAllReadOutcome(outcome));
    },

    onMarkRefused(artifactId) {
      if (laneMarks !== null && Object.hasOwn(laneMarks.marks, artifactId)) {
        laneMarks = {
          ...laneMarks,
          marks: Object.fromEntries(
            Object.entries(laneMarks.marks).filter(([id]) => id !== artifactId),
          ),
        };
      }
      // The lane may take it again by now (a standing crossed the refusal).
      refusals += 1;
      if (refusals <= MARK_REFUSAL_RETRIES) schedule(reconcile);
    },

    markRead(artifactId, token) {
      if (disposed) return;
      const standing = lane().readStanding();
      if (standing === null || standing.state === "withheld") return;
      // An activity compares only within the history it was read in.
      if (token.history !== standing.history) return;
      readMarks.record(artifactId, token);
      reconcile();
    },

    markAllRead() {
      if (disposed || closed) {
        return Promise.resolve<MarkAllReadOutcome>({ kind: "cancelled" });
      }
      const standing = lane().readStanding();
      if (standing === null || standing.state === "withheld") {
        return Promise.resolve<MarkAllReadOutcome>({ kind: "withheld" });
      }
      if (pendingMarkAll?.history === standing.history) {
        return pendingMarkAll.outcome;
      }
      // One under an earlier history gives way, answered or not.
      settleMarkAll({ kind: markAllSent() ? "unconfirmed" : "cancelled" });
      let settle: (outcome: MarkAllReadOutcome) => void = () => undefined;
      const outcome = new Promise<MarkAllReadOutcome>((resolve) => {
        settle = resolve;
      });
      pendingMarkAll = {
        history: standing.history,
        requestId: null,
        outcome,
        settle,
      };
      reconcile();
      return outcome;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      stopReading();
      settleMarkAll({ kind: "cancelled" });
    },
  };
}

function markAllReadOutcome(
  answer: EpicIndexMarkAllOutcome,
): MarkAllReadOutcome {
  switch (answer) {
    case "issued":
      return { kind: "issued" };
    case "withheld":
      return { kind: "withheld" };
    case "historyMismatch":
      return { kind: "refused", reason: "historyMismatch" };
  }
}
