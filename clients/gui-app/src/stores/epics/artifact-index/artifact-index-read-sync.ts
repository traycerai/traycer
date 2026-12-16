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
 * after a lost answer would mark read what changed in between. The answer is
 * a `standing` and names no request, so it is read off the `standing`s that
 * follow, and a request whose answer may still come is never followed by
 * another on the same subscription.
 */
import { compareEpicIndexActivity } from "@traycer/protocol/host/epic/index-order";
import type {
  EpicIndexActivity,
  EpicIndexReadMarks,
  EpicIndexReadStanding,
} from "@traycer/protocol/host/epic/index-subscribe";
import type {
  EpicIndexMarkOutcome,
  EpicIndexRefusalReason,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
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
 * - `issued` - the lane issued the watermark that answers it.
 * - `refused` - the lane refused it.
 * - `unconfirmed` - it was sent and no answer can be told apart: the
 *   subscription ended first, or a `standing` came that may or may not be
 *   it. It may or may not have been applied. Asking again marks read
 *   whatever changed since.
 * - `withheld` - no read state is in force, so nothing reads unread.
 * - `cancelled` - the read-mark history moved on before it was answered, so
 *   it marks nothing in the one in force; or the lane closed before it went,
 *   or the task closed.
 */
export type MarkAllReadOutcome =
  | { readonly kind: "issued" }
  | { readonly kind: "refused"; readonly reason: EpicIndexRefusalReason }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "withheld" }
  | { readonly kind: "cancelled" };

/** A `standing` as the lane states it. */
export interface IndexLaneStanding {
  readonly authorityEpoch: string;
  readonly readMarks: EpicIndexReadStanding;
  readonly indexConfirmed: boolean;
}

/** The parts of the lane adapter read marks travel on. */
export interface IndexReadLane {
  isDeclared(): boolean;
  readStanding(): EpicIndexReadStanding | null;
  markRead(
    artifactId: string,
    activity: EpicIndexActivity,
  ): EpicIndexMarkOutcome;
  markAllRead(): EpicIndexMarkOutcome;
  resubscribe(): void;
}

export interface IndexReadSync {
  /** The marks an open request carries now; the lane's params provider. */
  readonly openRequestMarks: () => EpicIndexReadMarks | null;
  readonly onStanding: (standing: IndexLaneStanding) => void;
  readonly onDeclared: () => void;
  readonly onSubscriptionEnded: () => void;
  /**
   * The lane's connection status. While it is `closed` nothing goes on it
   * and nothing waits for it; a close can be recovered, and the next
   * subscription's declaration resumes.
   */
  readonly onStatus: (status: StreamConnectionStatus) => void;
  readonly onMarkRefused: (
    artifactId: string | null,
    reason: EpicIndexRefusalReason,
  ) => void;
  readonly markRead: (artifactId: string, token: ArtifactReadToken) => void;
  readonly markAllRead: () => Promise<MarkAllReadOutcome>;
  readonly dispose: () => void;
}

function sameReadStanding(
  a: EpicIndexReadStanding,
  b: EpicIndexReadStanding,
): boolean {
  switch (a.state) {
    case "withheld":
      return b.state === "withheld" && b.reason === a.reason;
    case "applied":
      return b.state === "applied" && b.history === a.history;
    case "issued":
      return (
        b.state === "issued" &&
        b.history === a.history &&
        b.watermark === a.watermark
      );
  }
}

interface PendingMarkAll {
  readonly history: string;
  sent: boolean;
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
  /** This subscription's latest `standing`. */
  let lastStanding: IndexLaneStanding | null = null;
  /**
   * A mark-all sent on this subscription was settled without its answer,
   * which may still come and would be taken for another's.
   */
  let answerOwed = false;
  let pendingMarkAll: PendingMarkAll | null = null;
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

  /**
   * What `next` says of the pending mark-all. Its answer is a `standing`
   * `issued` in its history, and a `standing` is also re-sent on any change
   * of what it states, so a new watermark, or the same `standing` again with
   * nothing else changed, answers it; the same watermark beside another
   * change may or may not. `withheld` or another history ends it unanswered.
   */
  function settleMarkAllOn(
    previous: IndexLaneStanding | null,
    next: IndexLaneStanding,
  ): void {
    const pending = pendingMarkAll;
    if (pending === null) return;
    const marks = next.readMarks;
    if (marks.state === "withheld" || marks.history !== pending.history) {
      if (pending.sent) answerOwed = true;
      settleMarkAll({
        kind: marks.state === "withheld" ? "withheld" : "cancelled",
      });
      return;
    }
    if (!pending.sent || marks.state !== "issued") return;
    if (
      previous === null ||
      !sameReadStanding(previous.readMarks, marks) ||
      (previous.authorityEpoch === next.authorityEpoch &&
        previous.indexConfirmed === next.indexConfirmed)
    ) {
      settleMarkAll({ kind: "issued" });
      return;
    }
    answerOwed = true;
    settleMarkAll({ kind: "unconfirmed" });
  }

  /** What a `standing` says the lane holds for this subscription. */
  function track(next: IndexLaneStanding): void {
    const previous = lastStanding;
    lastStanding = next;
    settleMarkAllOn(previous, next);
    const standing = next.readMarks;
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
    if (owed === null || owed.sent || owed.history !== history) return;
    // An answer still owed on this subscription would be taken for this
    // one's: it goes on the next.
    if (answerOwed) {
      scheduleResubscribe();
      return;
    }
    // Sent before it goes: the lane may answer before the send returns, and
    // the answer must find it sent.
    owed.sent = true;
    if (lane().markAllRead() !== "sent") owed.sent = false;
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

  /** Whether only a new subscription can carry what the device holds. */
  function needsReplacement(history: string): boolean {
    const owed = pendingMarkAll;
    return (
      deviceCutAhead(history) ||
      (answerOwed && owed !== null && !owed.sent && owed.history === history)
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
      if (history !== null && needsReplacement(history)) lane().resubscribe();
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
      readMarks.applyStanding(standing.readMarks);
      reconcile();
    },

    onDeclared: reconcile,

    onSubscriptionEnded() {
      laneMarks = null;
      withheldSince = false;
      lastStanding = null;
      // Its answer, if any, went with the subscription.
      answerOwed = false;
      if (pendingMarkAll?.sent === true) settleMarkAll({ kind: "unconfirmed" });
    },

    onStatus(status) {
      closed = status === "closed";
      if (!closed) return;
      // Nothing waits on a closed lane: a close that is recovered later
      // starts a new subscription, and the request is asked again there.
      const pending = pendingMarkAll;
      if (pending === null) return;
      settleMarkAll({ kind: pending.sent ? "unconfirmed" : "cancelled" });
    },

    onMarkRefused(artifactId, reason) {
      if (artifactId === null) {
        if (pendingMarkAll?.sent === true) {
          settleMarkAll({ kind: "refused", reason });
          return;
        }
        // None is sent while an answer is owed, so this is that answer: one
        // waiting may go on this subscription after all.
        if (answerOwed) {
          answerOwed = false;
          schedule(reconcile);
        }
        return;
      }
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
      settleMarkAll({ kind: "cancelled" });
      let settle: (outcome: MarkAllReadOutcome) => void = () => undefined;
      const outcome = new Promise<MarkAllReadOutcome>((resolve) => {
        settle = resolve;
      });
      pendingMarkAll = {
        history: standing.history,
        sent: false,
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
