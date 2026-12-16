import { create } from "zustand";
import type { A2aReviewRefusal } from "@traycer/protocol/host/a2a-review/schemas";
import type { AuthService } from "@/lib/auth/auth-service";
import { authLifetime, type AuthLifetime } from "@/lib/auth/sign-in-lifetime";

/** The review queue to open: a team environment's, on one host. */
export interface A2aReviewQueueTarget {
  /**
   * The host that asks the cloud for the person, or `null` for the host
   * serving this window (`useHostClientForHostId(null)` follows it).
   */
  readonly hostId: string | null;
  readonly environmentId: string;
}

interface A2aReviewQueueState {
  /** The queue open now, or `null` when closed. */
  readonly target: A2aReviewQueueTarget | null;
  /**
   * Counts every `open`. The queue's reads are cached per opening, so a new
   * opening never shows rows or a message an earlier one read.
   */
  readonly openingId: number;
  /** The viewer the open queue was admitted for; `null` until admitted. */
  readonly viewerId: string | null;
  /**
   * Aborts the moment the open queue stops working for this person: closed,
   * replaced by another opening, refused, or, once admitted, its sign-in
   * moved or lost the cloud's verdict. It never un-aborts.
   */
  readonly signal: AbortSignal | null;
  /**
   * The open queue's refusal, latched by the first answer that carried one.
   * The queue stays open to say so; nothing more is read or sent for it.
   */
  readonly refusal: A2aReviewRefusal["reason"] | null;
  readonly open: (target: A2aReviewQueueTarget) => void;
  readonly close: () => void;
  /**
   * Admits the open queue for `viewerId` on the window's sign-in as it stands.
   * From then on any move of that sign-in, or a loss of its verdict, closes
   * the queue in the very transition that makes it, even one undone before
   * anything renders. A second call does nothing.
   */
  readonly admit: (auth: AuthService, viewerId: string) => void;
  /**
   * Latches a refusal answered for the opening `signal` belongs to, at the
   * moment the answer arrives: the opening's work stops before anything
   * renders. An answer for an earlier opening changes nothing.
   */
  readonly refuse: (
    signal: AbortSignal,
    reason: A2aReviewRefusal["reason"],
  ) => void;
  /**
   * Whether the opening `signal` belongs to is still open and admitted.
   * Reading it re-checks the sign-in, and closes the queue if it moved.
   */
  readonly isCurrent: (signal: AbortSignal) => boolean;
}

/**
 * The review queue dialog's target, and each opening's lifetime. A store
 * rather than component state: what opens the queue (a notification's
 * activation, today nothing public) is not in the dialog's subtree, and may
 * run outside any component; and closing must end the opening synchronously,
 * not when the dialog next renders.
 */
export const useA2aReviewQueueStore = create<A2aReviewQueueState>(
  (set, get) => {
    // The open queue's controller and sign-in lifetime. Only `open`, `close`
    // and `admit` change them, so they are not state anyone renders.
    let controller: AbortController | null = null;
    let lifetime: AuthLifetime | null = null;
    const end = (): void => {
      lifetime?.dispose();
      lifetime = null;
      controller?.abort();
      controller = null;
    };
    return {
      target: null,
      openingId: 0,
      viewerId: null,
      signal: null,
      refusal: null,
      open: (target) => {
        end();
        const opening = new AbortController();
        controller = opening;
        set((state) => ({
          target,
          openingId: state.openingId + 1,
          viewerId: null,
          signal: opening.signal,
          refusal: null,
        }));
      },
      close: () => {
        end();
        set({ target: null, viewerId: null, signal: null, refusal: null });
      },
      refuse: (signal, reason) => {
        if (controller === null || signal !== controller.signal) return;
        if (get().refusal !== null) return;
        // The controller stays: the opening is still the one open, refused.
        controller.abort();
        set({ refusal: reason });
      },
      admit: (auth, viewerId) => {
        if (controller === null || lifetime !== null) return;
        const opening = controller;
        // `onEnd` closes the queue, before this returns when the sign-in
        // was already gone.
        const admitted = authLifetime(auth, () => get().close());
        if (admitted.ended || controller !== opening) {
          admitted.dispose();
          return;
        }
        lifetime = admitted;
        set({ viewerId });
      },
      isCurrent: (signal) =>
        signal === controller?.signal &&
        !signal.aborted &&
        lifetime !== null &&
        !lifetime.ended,
    };
  },
);

/**
 * Whether the opening `signal` belongs to is still open and admitted: checked
 * by every queue read before it is sent and again when it answers, and by
 * every decision before each call goes out and again when it answers.
 */
export function a2aReviewOpeningIsCurrent(signal: AbortSignal): boolean {
  return useA2aReviewQueueStore.getState().isCurrent(signal);
}

/**
 * Throws unless the opening `signal` belongs to is still current
 * ({@link a2aReviewOpeningIsCurrent}): nothing is sent for an ended opening,
 * and an answer that lands after it ended is dropped.
 */
export function assertA2aReviewOpeningCurrent(signal: AbortSignal): void {
  if (!a2aReviewOpeningIsCurrent(signal)) {
    throw new Error("The review queue is no longer open.");
  }
}

/**
 * Latches a refusal for the opening `signal` belongs to
 * (`A2aReviewQueueState.refuse`).
 */
export function refuseA2aReviewOpening(
  signal: AbortSignal,
  reason: A2aReviewRefusal["reason"],
): void {
  useA2aReviewQueueStore.getState().refuse(signal, reason);
}
