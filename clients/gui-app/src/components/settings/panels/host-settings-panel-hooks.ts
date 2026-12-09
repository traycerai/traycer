import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type {
  IRunnerHost,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/**
 * Wall-clock millisecond timestamp that re-renders the consuming component on
 * a fixed interval.
 *
 * The interval is REQUIRED rather than defaulted, because the two callers want
 * it for opposite reasons and neither number would be a sane default for the
 * other. Relative-time labels ("last seen 4 minutes ago") only need to stop
 * being wrong eventually, so a minute is generous. A holder probe's five-second
 * proof (`LOCAL_LIVENESS_PROOF_MS`) is a DEADLINE, and a clock coarser than the
 * thing it measures cannot enforce one — at a minute, a lifecycle gate would
 * outlive its evidence by up to fifty-five seconds on a host that is already
 * unreachable. A caller that has to think about which number it needs is the
 * point of taking the parameter.
 *
 * This is also the only sanctioned way to read a moving clock in a render: a
 * `Date.now()` call during render is impure and, worse, does not re-render on
 * its own, so a component whose only remaining input is the passage of time
 * would simply stop updating.
 *
 * `active` says whether anything reads the clock now: a reading on screen, or
 * a deadline being aged. While it is false the clock neither ticks nor
 * re-renders. A read after a pause takes the time afresh when the time held is
 * a whole interval old, and the ticks resume one interval after the time
 * held, so a reading is never older than one interval, as with a clock that
 * had kept ticking.
 */
export function useNowMs(intervalMs: number, active: boolean): number {
  const clock = useMemo(() => createNowClock(intervalMs), [intervalMs]);
  return useSyncExternalStore(
    active ? clock.subscribe : subscribeNever,
    clock.read,
  );
}

interface NowClock {
  readonly subscribe: (onTick: () => void) => () => void;
  readonly read: () => number;
}

/**
 * The time a `useNowMs` reader last saw. A read while unsubscribed that is a
 * whole interval old takes the time again, which is what a tick would have
 * done; a read while subscribed is the last tick's, as before. A subscription
 * ticks first one interval after the time it holds was taken, as a clock that
 * had kept ticking would have, so the reading is never older than one
 * interval, also when it is shown again within one. Until that first tick it
 * keeps `startVisibleInterval`'s window contract too: no tick while the window
 * is hidden, and one at once when it is shown again, after which the interval
 * runs from there.
 */
function createNowClock(intervalMs: number): NowClock {
  let nowMs = Date.now();
  let subscribed = false;
  return {
    subscribe: (onTick) => {
      subscribed = true;
      const tick = (): void => {
        nowMs = Date.now();
        onTick();
      };
      let stopTicking: (() => void) | null = null;
      let stopWaiting: (() => void) | null = null;
      const tickEveryInterval = (): void => {
        stopWaiting?.();
        stopWaiting = null;
        stopTicking = startVisibleInterval({
          tick,
          intervalMs,
          fireOnShow: true,
        });
      };
      let seenHidden = !isDocumentVisible();
      const stopWatchingWindow = subscribeDocumentVisibility(() => {
        if (!isDocumentVisible()) {
          seenHidden = true;
          return;
        }
        if (!seenHidden) return;
        tick();
        tickEveryInterval();
      });
      const firstTick = window.setTimeout(
        () => {
          if (isDocumentVisible()) tick();
          tickEveryInterval();
        },
        Math.max(0, intervalMs - (Date.now() - nowMs)),
      );
      stopWaiting = () => {
        window.clearTimeout(firstTick);
        stopWatchingWindow();
      };
      return () => {
        subscribed = false;
        stopWaiting?.();
        stopTicking?.();
      };
    },
    read: () => {
      if (!subscribed && Date.now() - nowMs >= intervalMs) nowMs = Date.now();
      return nowMs;
    },
  };
}

function subscribeNever(): () => void {
  return () => undefined;
}

export function readLocalHostSnapshot(
  runnerHost: IRunnerHost,
): LocalHostSnapshot | null {
  let snapshot: LocalHostSnapshot | null = null;
  const probe = runnerHost.onLocalHostChange((next) => {
    snapshot = next;
  });
  probe.dispose();
  return snapshot;
}

export function useLocalHostSnapshot(
  runnerHost: IRunnerHost,
): LocalHostSnapshot | null {
  const [snapshot, setSnapshot] = useState(() =>
    readLocalHostSnapshot(runnerHost),
  );
  useEffect(() => {
    const subscription = runnerHost.onLocalHostChange((next) => {
      setSnapshot(next);
    });
    return () => {
      subscription.dispose();
    };
  }, [runnerHost]);
  return snapshot;
}
