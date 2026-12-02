/**
 * The most moves one held gesture keeps. A gesture made before the grant is
 * replayed at once, so its moves reach the host in one burst; past this,
 * each move replaces the last one held, and the gesture still passes where
 * the person's did at its end. Well inside the host's move budget (300 a
 * second, `BROWSER_CONTROL_MAX_MOVE_FRAMES_PER_WINDOW`).
 */
export const SCREENCAST_ARM_BUFFER_MAX_MOVES = 120;

export interface ScreencastArmGestureDown<T, S> {
  readonly payload: T;
  /**
   * The surface the buffered press was aimed at. The buffer never interprets
   * it - it only replays a gesture its caller judges still aimed when the arm
   * lands.
   */
  readonly surface: S;
  readonly isPrimary: boolean;
}

export interface ScreencastArmGestureUp<T> {
  readonly payload: T;
  readonly isPrimary: boolean;
}

/**
 * One mouse gesture made before the grant, whole: a click, or a drag with the
 * moves between its press and release.
 */
export interface ScreencastArmGesture<T> {
  readonly down: T;
  readonly moves: readonly T[];
  /**
   * `null` while the press is still held: the caller sends it as a live press,
   * and the rest of the gesture follows it live.
   */
  readonly up: T | null;
}

export interface ScreencastArmBuffer<T, S> {
  readonly storeDown: (down: ScreencastArmGestureDown<T, S>) => void;
  readonly storeMatchingUp: (up: ScreencastArmGestureUp<T>) => void;
  /** A move of the held press, in order; nothing once it is released. */
  readonly noteMove: (move: T) => void;
  readonly takeIfCurrent: (
    isAimed: (surface: S) => boolean,
  ) => ScreencastArmGesture<T> | null;
  readonly drop: () => void;
  readonly hasPending: () => boolean;
}

interface PendingArmGesture<T, S> {
  readonly down: ScreencastArmGestureDown<T, S>;
  readonly moves: T[];
  up: T | null;
  readonly timeoutId: number;
}

/**
 * `readTimeoutMs` is read when a press is stored, not captured once: the
 * timeout is derived from the measured control-plane RTT, which
 * arrives after the buffer is built and refines while the tile lives.
 */
export function createScreencastArmBuffer<T, S>(
  onDropped: () => void,
  readTimeoutMs: () => number,
): ScreencastArmBuffer<T, S> {
  let pending: PendingArmGesture<T, S> | null = null;

  const clearPending = (): void => {
    if (pending === null) return;
    window.clearTimeout(pending.timeoutId);
    pending = null;
  };

  const drop = (): void => {
    if (pending === null) return;
    clearPending();
    onDropped();
  };

  return {
    storeDown: (down) => {
      if (pending !== null || !down.isPrimary) return;
      pending = {
        down,
        moves: [],
        up: null,
        timeoutId: window.setTimeout(drop, readTimeoutMs()),
      };
    },
    storeMatchingUp: (up) => {
      if (pending === null) return;
      if (!up.isPrimary) {
        drop();
        return;
      }
      pending.up = up.payload;
    },
    noteMove: (move) => {
      if (pending === null || pending.up !== null) return;
      const { moves } = pending;
      if (moves.length < SCREENCAST_ARM_BUFFER_MAX_MOVES) moves.push(move);
      else moves[moves.length - 1] = move;
    },
    takeIfCurrent: (isAimed) => {
      if (pending === null) return null;
      const gesture = pending;
      if (!isAimed(gesture.down.surface)) {
        drop();
        return null;
      }
      clearPending();
      return {
        down: gesture.down.payload,
        moves: gesture.moves,
        up: gesture.up,
      };
    },
    drop,
    hasPending: () => pending !== null,
  };
}
