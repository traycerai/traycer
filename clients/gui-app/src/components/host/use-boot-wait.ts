import { useEffect, useState } from "react";
import { isWebApp } from "@/lib/mobile-app";
import { launchCoverUp, useHoldLaunchCover } from "@/lib/launch/launch-cover";

/** A hand-off between two boot surfaces is far shorter than this. */
const HAND_OFF_GAP_MS = 1_000;

let startedAt = 0;
let mountedSurfaces = 0;
let lastUnmountedAt = Number.NEGATIVE_INFINITY;

function bootWaitContinues(now: number): boolean {
  return mountedSurfaces > 0 || now - lastUnmountedAt < HAND_OFF_GAP_MS;
}

/** Whether the wait on screen, or just over, is the one the launch began with. */
export function launchWaitContinues(): boolean {
  return startedAt === 0 && bootWaitContinues(performance.now());
}

function joinBootWait(): BootWait {
  const now = performance.now();
  // The cover plays the arrival: the mark under it has already landed.
  if (
    launchCoverUp() ||
    (isWebApp() && lastUnmountedAt === Number.NEGATIVE_INFINITY)
  )
    return { startedAt: 0, elapsedMs: now };
  return bootWaitContinues(now)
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
 * is kept here. Without it each hand-off would replay the mark's arrival.
 */
export function useBootWaitElapsedMs(): number {
  const [wait] = useState(joinBootWait);
  useHoldLaunchCover("boot");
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
