import { useEffect, useState } from "react";

/** A hand-off between two boot surfaces is far shorter than this. */
const HAND_OFF_GAP_MS = 1_000;

let startedAt = 0;
let mountedSurfaces = 0;
let lastUnmountedAt = Number.NEGATIVE_INFINITY;

function joinBootWait(): BootWait {
  const now = performance.now();
  const continues =
    mountedSurfaces > 0 || now - lastUnmountedAt < HAND_OFF_GAP_MS;
  return continues
    ? { startedAt, elapsedMs: now - startedAt }
    : { startedAt: now, elapsedMs: 0 };
}

interface BootWait {
  readonly startedAt: number;
  readonly elapsedMs: number;
}

/**
 * How long the person had already been waiting when this boot surface mounted.
 *
 * A launch hands off between React trees that cannot share state, so the wait
 * is kept here. Without it each hand-off would replay the mark's arrival and
 * take away an `Open settings` that was already on screen.
 */
export function useBootWaitElapsedMs(): number {
  const [wait] = useState(joinBootWait);
  useEffect(() => {
    startedAt = wait.startedAt;
    mountedSurfaces += 1;
    return () => {
      mountedSurfaces -= 1;
      lastUnmountedAt = performance.now();
    };
  }, [wait]);
  return wait.elapsedMs;
}

export function resetBootWaitForTests(): void {
  startedAt = 0;
  mountedSurfaces = 0;
  lastUnmountedAt = Number.NEGATIVE_INFINITY;
}
