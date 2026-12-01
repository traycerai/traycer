export const SCREENCAST_ARM_BUFFER_CLICK_SLOP_PX = 4;

export interface ScreencastArmGestureDown<T, S> {
  readonly payload: T;
  /**
   * The surface the buffered press was aimed at. The buffer never interprets
   * it - it only replays a gesture its caller judges still aimed when the arm
   * lands.
   */
  readonly surface: S;
  readonly clientX: number;
  readonly clientY: number;
  readonly isPrimary: boolean;
}

export interface ScreencastArmGestureUp<T> {
  readonly payload: T;
  readonly isPrimary: boolean;
  readonly clientX: number;
  readonly clientY: number;
}

export interface ScreencastArmGesture<T> {
  readonly down: T;
  readonly up: T;
}

export interface ScreencastArmBuffer<T, S> {
  readonly storeDown: (down: ScreencastArmGestureDown<T, S>) => void;
  readonly storeMatchingUp: (up: ScreencastArmGestureUp<T>) => void;
  readonly noteMove: (clientX: number, clientY: number) => void;
  readonly takeIfCurrent: (
    isAimed: (surface: S) => boolean,
  ) => ScreencastArmGesture<T> | null;
  readonly drop: () => void;
  readonly hasPending: () => boolean;
}

interface PendingArmGesture<T, S> {
  readonly down: ScreencastArmGestureDown<T, S>;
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
        up: null,
        timeoutId: window.setTimeout(drop, readTimeoutMs()),
      };
    },
    storeMatchingUp: (up) => {
      if (pending === null) return;
      if (
        !up.isPrimary ||
        !isWithinClickSlop(
          pending.down.clientX,
          pending.down.clientY,
          up.clientX,
          up.clientY,
        )
      ) {
        drop();
        return;
      }
      pending.up = up.payload;
    },
    noteMove: (clientX, clientY) => {
      if (pending === null) return;
      if (
        isWithinClickSlop(
          pending.down.clientX,
          pending.down.clientY,
          clientX,
          clientY,
        )
      ) {
        return;
      }
      drop();
    },
    takeIfCurrent: (isAimed) => {
      if (pending === null) return null;
      const gesture = pending;
      if (gesture.up === null || !isAimed(gesture.down.surface)) {
        drop();
        return null;
      }
      clearPending();
      return { down: gesture.down.payload, up: gesture.up };
    },
    drop,
    hasPending: () => pending !== null,
  };
}

function isWithinClickSlop(
  originX: number,
  originY: number,
  x: number,
  y: number,
): boolean {
  return (
    Math.abs(x - originX) <= SCREENCAST_ARM_BUFFER_CLICK_SLOP_PX &&
    Math.abs(y - originY) <= SCREENCAST_ARM_BUFFER_CLICK_SLOP_PX
  );
}
