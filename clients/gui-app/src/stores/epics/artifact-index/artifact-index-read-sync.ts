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
 * after a lost answer would mark read what changed in between.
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
 * - `issued` - the lane issued a new watermark for it.
 * - `refused` - the lane refused it.
 * - `unconfirmed` - it was sent and the subscription ended before the answer:
 *   it may or may not have been applied. Asking again marks read whatever
 *   changed since.
 * - `withheld` - no read state is in force, so nothing reads unread.
 * - `cancelled` - the history changed before it went, or the task closed.
 */
export type MarkAllReadOutcome =
  | { readonly kind: "issued" }
  | { readonly kind: "refused"; readonly reason: EpicIndexRefusalReason }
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
  markAllRead(): EpicIndexMarkOutcome;
  resubscribe(): void;
}

export interface IndexReadSync {
  /** The marks an open request carries now; the lane's params provider. */
  readonly openRequestMarks: () => EpicIndexReadMarks | null;
  readonly onStanding: (standing: EpicIndexReadStanding) => void;
  readonly onDeclared: () => void;
  readonly onSubscriptionEnded: () => void;
  readonly onMarkRefused: (
    artifactId: string | null,
    reason: EpicIndexRefusalReason,
  ) => void;
  readonly markRead: (artifactId: string, token: ArtifactReadToken) => void;
  readonly markAllRead: () => Promise<MarkAllReadOutcome>;
  readonly dispose: () => void;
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
  let refusals = 0;
  let resubscribeScheduled = false;
  let disposed = false;

  function settleMarkAll(outcome: MarkAllReadOutcome): void {
    const pending = pendingMarkAll;
    pendingMarkAll = null;
    pending?.settle(outcome);
  }

  /** What a `standing` says the lane holds for this subscription. */
  function track(standing: EpicIndexReadStanding): void {
    if (standing.state === "withheld") {
      laneMarks = null;
      withheldSince = true;
      return;
    }
    if (
      pendingMarkAll !== null &&
      pendingMarkAll.history !== standing.history
    ) {
      settleMarkAll({ kind: "cancelled" });
    }
    const afterWithheld = withheldSince;
    withheldSince = false;
    if (standing.state === "applied") {
      // The marks the open request carried are in force; any sent since that
      // the lane does not hold go again.
      if (laneMarks?.history === standing.history) return;
      laneMarks = openedWith?.history === standing.history ? openedWith : null;
      return;
    }
    // The lane raised its watermark over the marks it held, which after a
    // `withheld` are none this side can name: every mark above the watermark
    // goes again. Sending one the lane holds changes nothing.
    laneMarks = issueEpicIndexWatermark(
      afterWithheld ? null : (laneMarks ?? openedWith),
      standing.history,
      standing.watermark,
    );
    if (pendingMarkAll?.sent === true) settleMarkAll({ kind: "issued" });
  }

  /** The history marks travel under now, or `null` when none may. */
  function sendableHistory(): string | null {
    if (disposed || !lane().isDeclared()) return null;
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
    // Sent before it goes: the lane may answer before the send returns, and
    // the answer must find it sent.
    owed.sent = true;
    if (lane().markAllRead() !== "sent") owed.sent = false;
  }

  /** Whether the device holds a cut above the lane's that it did not open with. */
  function deviceCutAhead(history: string): boolean {
    const device = readMarks.read();
    if (device?.history !== history || laneMarks?.history !== history) {
      return false;
    }
    if (compareEpicIndexActivity(device.watermark, laneMarks.watermark) <= 0) {
      return false;
    }
    return (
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
   * lane's own callback, and only if it is still behind by then.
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
      if (pendingMarkAll?.sent === true) settleMarkAll({ kind: "unconfirmed" });
    },

    onMarkRefused(artifactId, reason) {
      if (artifactId === null) {
        settleMarkAll({ kind: "refused", reason });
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
      if (disposed) {
        return Promise.resolve<MarkAllReadOutcome>({ kind: "cancelled" });
      }
      const standing = lane().readStanding();
      if (standing === null || standing.state === "withheld") {
        return Promise.resolve<MarkAllReadOutcome>({ kind: "withheld" });
      }
      if (pendingMarkAll?.history === standing.history) {
        return pendingMarkAll.outcome;
      }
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
