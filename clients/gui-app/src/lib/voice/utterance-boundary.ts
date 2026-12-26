import type { CallMoment } from "./call";

/**
 * How long after an acknowledgement began the end of what it closes is still
 * waited for. The vendor transcribes the person's last word late: in the
 * probe's 421 utterances up to 379 ms after the line began, while the first
 * word of a next one never came before 512 ms.
 */
export const LATE_WORD_WAIT_MS = 400;

export interface UtteranceBoundaryDeps {
  /** Whether anything said before `position` still waits to be closed. */
  readonly hasOpenWordsTo: (position: number) => boolean;
  /** What was said up to `position` and is not closed yet is one utterance. */
  readonly close: (position: number) => void;
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

/**
 * Where one utterance of the person's ends and the next begins, in positions
 * of what they said on the call. The only boundary is an acknowledgement of
 * the voice's (`hearOutput`): it closes what was heard before it began and
 * within {@link LATE_WORD_WAIT_MS} of that. What was heard in time is told by
 * when it arrived, never by when a timer runs, so one that runs late adds
 * nothing of the next utterance.
 */
export interface UtteranceBoundary {
  /** The person was heard up to `position`. */
  heard(position: number): void;
  /**
   * An acknowledgement has ended. One that began with nothing open closes
   * nothing: the voice says one of its own now and then, and it must not cut
   * into what the person has just begun to say.
   */
  acknowledged(began: CallMoment): void;
  /** Closes an utterance whose wait is over, if there is one. */
  settle(): void;
  /** Whether an acknowledgement has yet to close its utterance. */
  isWaiting(): boolean;
  /** The call is over: what it left open is no utterance's any more. */
  reset(): void;
}

export function createUtteranceBoundary(
  deps: UtteranceBoundaryDeps,
): UtteranceBoundary {
  /** What was heard since the last utterance closed, and when each part came. */
  let arrivals: CallMoment[] = [];
  let waiting: { readonly position: number; readonly until: number } | null =
    null;
  let timer: unknown = null;

  const clearWait = (): void => {
    waiting = null;
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  };

  /** Closes the utterance that waits, with what was heard by `until`. */
  const closeWaiting = (until: number): void => {
    if (waiting === null) return;
    const last = arrivals.findLast((arrival) => arrival.at <= until);
    const position = Math.max(waiting.position, last?.position ?? 0);
    clearWait();
    arrivals = arrivals.filter((arrival) => arrival.position > position);
    deps.close(position);
  };

  const settle = (): void => {
    if (waiting !== null && deps.now() >= waiting.until) {
      closeWaiting(waiting.until);
    }
  };

  return {
    heard(position) {
      settle();
      arrivals.push({ position, at: deps.now() });
    },
    acknowledged({ position, at }) {
      if (waiting !== null) closeWaiting(Math.min(waiting.until, at));
      if (!deps.hasOpenWordsTo(position)) return;
      const until = at + LATE_WORD_WAIT_MS;
      waiting = { position, until };
      timer = deps.setTimer(settle, Math.max(0, until - deps.now()));
    },
    settle,
    isWaiting: () => waiting !== null,
    reset() {
      clearWait();
      arrivals = [];
    },
  };
}
