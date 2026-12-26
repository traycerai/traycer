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
   * into what the person has just begun to say. Nor does one said while
   * another waits: that one closes the utterance, with all of its wait.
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

  const settle = (): void => {
    if (waiting === null) return;
    const { position: heardBefore, until } = waiting;
    if (deps.now() < until) return;
    const last = arrivals.findLast((arrival) => arrival.at <= until);
    const position = Math.max(heardBefore, last?.position ?? 0);
    clearWait();
    arrivals = arrivals.filter((arrival) => arrival.position > position);
    deps.close(position);
  };

  /** Closes the utterance when its wait is over; a timer may run early by a hair. */
  const arm = (): void => {
    if (waiting === null) return;
    timer = deps.setTimer(
      () => {
        settle();
        arm();
      },
      Math.max(0, waiting.until - deps.now()),
    );
  };

  return {
    heard(position) {
      arrivals.push({ position, at: deps.now() });
      settle();
    },
    acknowledged({ position, at }) {
      settle();
      if (waiting !== null || !deps.hasOpenWordsTo(position)) return;
      waiting = { position, until: at + LATE_WORD_WAIT_MS };
      arm();
    },
    settle,
    isWaiting: () => waiting !== null,
    reset() {
      clearWait();
      arrivals = [];
    },
  };
}
