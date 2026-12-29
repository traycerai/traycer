import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { createStore, useStore } from "zustand";

/**
 * The launch cover is the logo the page draws before the app has loaded
 * (`vite/launch-cover.ts`). The app mounts underneath it. This module takes it
 * away once the logo has arrived and the app has something to show.
 */

/** A holder can keep an arrived logo up this long after the app mounted. */
const HAND_OVER_MS = 1_000;

/**
 * What is under the cover and not ready to be seen: `boot` is
 * `HostBootSurface`, which draws the same logo in the same place, and `page` a
 * page still loading its code or its picture.
 */
type LaunchCoverHolder = "boot" | "page";

const holders = createStore<Readonly<Record<LaunchCoverHolder, number>>>()(
  () => ({ boot: 0, page: 0 }),
);

const removalListeners = new Set<() => void>();

function onCoverRemoved(listener: () => void): () => void {
  removalListeners.add(listener);
  return () => removalListeners.delete(listener);
}

function removeCover(cover: HTMLElement): void {
  cover.remove();
  for (const listener of removalListeners) listener();
}

function launchCover(): HTMLElement | null {
  return document.getElementById("launch-cover");
}

export function launchCoverUp(): boolean {
  return launchCover() !== null;
}

export function useLaunchCoverUp(): boolean {
  return useSyncExternalStore(onCoverRemoved, launchCoverUp);
}

/** Resolves when every running animation of the cover has played to its end. */
async function played(cover: HTMLElement): Promise<void> {
  await Promise.allSettled(
    cover
      .getAnimations({ subtree: true })
      .map((animation) => animation.finished),
  );
}

/** Keeps the launch cover up while the calling component is mounted. */
export function useHoldLaunchCover(holder: LaunchCoverHolder): void {
  useLayoutEffect(() => {
    holders.setState((state) => ({ [holder]: state[holder] + 1 }));
    return () => {
      holders.setState((state) => ({ [holder]: state[holder] - 1 }));
    };
  }, [holder]);
}

export function HoldLaunchCover(): null {
  useHoldLaunchCover("page");
  return null;
}

/** Mounted once, above everything that can hold the cover. */
export function LaunchCoverExit(): null {
  const booting = useStore(holders, (state) => state.boot > 0);
  const held = useStore(holders, (state) => state.boot + state.page > 0);
  const [arrived, setArrived] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const cover = launchCover();
    if (cover !== null) void played(cover).then(() => setArrived(true));
    const timer = setTimeout(() => setSlow(true), HAND_OVER_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!arrived || (held && !slow)) return;
    // A frame later: the app is painted under the cover before it fades, and
    // one holder has had time to take over from another.
    const frame = requestAnimationFrame(() => {
      const cover = launchCover();
      if (cover === null) return;
      if (cover.dataset.leaving !== undefined) {
        // The boot surface gave way in the middle of the crossfade: without
        // its logo underneath, the cover's would show over the app.
        if (cover.dataset.leaving === "wait" && !booting) removeCover(cover);
        return;
      }
      cover.dataset.leaving = booting ? "wait" : "app";
      void played(cover).then(() => removeCover(cover));
    });
    return () => cancelAnimationFrame(frame);
  }, [arrived, booting, held, slow]);
  return null;
}
