import { useEffect, useRef, useState } from "react";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { LandingBrowserSessionEntries } from "@/components/home/terminal-panel/landing-terminal-authority-fleet";
import {
  landingTabRefKey,
  useLandingPanelStore,
  type LandingBrowserPendingKill,
} from "@/stores/home/landing-panel-store";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";

/**
 * A refused close leaves the tab unresolved. Double the delay on each
 * refusal in the same generation up to BROWSER_CLOSE_RETRY_MAX_MS.
 */
const BROWSER_CLOSE_RETRY_BASE_MS = 500;

/**
 * Limit the delay only. At the cap a persistent refusal costs about twelve
 * attempts per hour. Keep retrying so a host restart or renewed grant can
 * close the window even when nothing else will reap it.
 */
const BROWSER_CLOSE_RETRY_MAX_MS = 300_000;

/** One tombstone's refusal ladder. At most one armed timer per key. */
interface BrowserCloseRetry {
  attempt: number;
  timer: number | null;
  /** Set by the timer; consumed by the dispatch it admits. */
  due: boolean;
  /**
   * The ready generation the ladder was climbed on. A new stream incarnation
   * is new evidence, so it starts a fresh ladder rather than inheriting the
   * five-minute interval a dead connection ran up.
   */
  generation: number;
}

/**
 * The device reported the tab id and publishes its full independent
 * inventory. Absence there once ready proves the tab is gone. A terminal
 * still being created lacks that guarantee.
 */
export type LandingBrowserTombstoneAction = "wait" | "close" | "clear";

export function landingBrowserTombstoneDecision(args: {
  readonly pending: LandingBrowserPendingKill;
  readonly sessions: BrowserSessionsState | null;
  /**
   * A fresh ready generation re-arms a close that the socket may have lost.
   */
  readonly attemptedGeneration: number | null;
  readonly generation: number;
  /**
   * Has this key's refusal ladder come due? The second way past the mark, and
   * the only one that does not need the connection to have changed.
   */
  readonly retryDue: boolean;
}): LandingBrowserTombstoneAction {
  const sessions = args.sessions;
  // A connecting stream can look empty while the tab is still open.
  if (sessions === null || !sessions.inventoryReady) return "wait";
  const session = sessions.items.find(
    (item) =>
      item.sessionId === args.pending.sessionId &&
      item.hostId === args.pending.hostId &&
      // Check scope even with a dedicated provider. A false match would
      // close a live tab outside the independent inventory.
      item.scope.kind === "independent",
  );
  const present =
    session !== undefined &&
    session.tabs.some((tab) => tab.tabId === args.pending.tabId);
  if (!present) return "clear";
  if (args.attemptedGeneration === args.generation && !args.retryDue) {
    return "wait";
  }
  return "close";
}

/**
 * Share the panel's coordinator through the fleet's report-only provider
 * so each device needs just one stream. The bridge caps and rotates routed
 * devices so stalled streams cannot starve the panel or other tombstones.
 * Unmounted devices wait for their turn. The coordinator retries streams
 * refused at the window cap on release or a failed open that frees a slot.
 *
 * Retry refused closes separately. A healthy connection with no competing
 * device may never rotate or reconnect.
 */
export function useLandingBrowserTombstoneDrain(args: {
  readonly pendingKills: ReadonlyArray<LandingBrowserPendingKill>;
  readonly browserSessions: LandingBrowserSessionEntries;
}): void {
  const { pendingKills, browserSessions } = args;
  const readyRef = useRef<Map<string, boolean>>(new Map());
  const generationRef = useRef<Map<string, number>>(new Map());
  const attemptedRef = useRef<Map<string, number>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const retriesRef = useRef<Map<string, BrowserCloseRetry>>(new Map());
  const mountedRef = useRef(true);
  const [retryGeneration, setRetryGeneration] = useState(0);
  useLandingBrowserSessionsPublication(browserSessions);

  useEffect(() => {
    mountedRef.current = true;
    const retries = retriesRef.current;
    return () => {
      mountedRef.current = false;
      for (const key of [...retries.keys()])
        clearBrowserCloseRetry(retries, key);
    };
  }, []);

  useEffect(() => {
    const signalRetry = (): void => {
      setRetryGeneration((current) => current + 1);
    };
    // Sign-out or a store reset can remove tombstones outside the drain.
    // Cancel their timers too.
    const pendingKeys = new Set(
      pendingKills.map((entry) => landingTabRefKey(entry)),
    );
    for (const key of [...retriesRef.current.keys()]) {
      if (!pendingKeys.has(key))
        clearBrowserCloseRetry(retriesRef.current, key);
    }
    for (const pending of pendingKills) {
      const key = landingTabRefKey(pending);
      const sessions = browserSessions[pending.hostId] ?? null;
      const generation = advanceReadyGeneration({
        generations: generationRef.current,
        hostId: pending.hostId,
        ready: sessions !== null && sessions.inventoryReady,
        readiness: readyRef.current,
      });
      if (inFlightRef.current.has(key)) continue;
      const retry = retriesRef.current.get(key);
      const action = landingBrowserTombstoneDecision({
        pending,
        sessions,
        attemptedGeneration: attemptedRef.current.get(key) ?? null,
        generation,
        retryDue: retry?.due === true,
      });
      if (action === "wait") continue;
      if (action === "clear") {
        attemptedRef.current.delete(key);
        clearBrowserCloseRetry(retriesRef.current, key);
        useLandingPanelStore.getState().clearPendingKill(pending);
        continue;
      }
      // The decision's null check cannot narrow sessions in this scope.
      if (sessions === null) continue;
      attemptedRef.current.set(key, generation);
      // Consume due on dispatch so one timer admits only one send.
      if (retry !== undefined) retry.due = false;
      inFlightRef.current.add(key);
      void sessions
        .closeTab(pending.sessionId, pending.tabId)
        .then(() => {
          // Retire the attempt and timer with their tombstone.
          attemptedRef.current.delete(key);
          clearBrowserCloseRetry(retriesRef.current, key);
          useLandingPanelStore.getState().clearPendingKill(pending);
        })
        .catch((cause: unknown) => {
          // Log silently for this off-screen background close. Keep the
          // attempt marked to block immediate retries on the same stream.
          appLogger.warn("[landing-browser] tombstone close failed", {
            hostId: pending.hostId,
            error: describeLogErrorSummary(cause),
          });
          scheduleBrowserCloseRetry({
            retries: retriesRef.current,
            key,
            generation,
            mounted: mountedRef,
            signalRetry,
          });
        })
        .finally(() => {
          inFlightRef.current.delete(key);
          // Clearing a ref cannot wake the drain. A reconnect may have
          // advanced the generation while this key was in flight. Recheck
          // it now. A refusal in the same generation waits for its timer.
          signalRetry();
        });
    }
  }, [browserSessions, pendingKills, retryGeneration]);
}

/**
 * The sign-out callback runs above the provider and cannot read its
 * context. Publish this window's entries to reuse the drain's streams.
 */
let publishedBrowserSessions: LandingBrowserSessionEntries = {};

function useLandingBrowserSessionsPublication(
  entries: LandingBrowserSessionEntries,
): void {
  useEffect(() => {
    publishedBrowserSessions = entries;
    return () => {
      // Only retract what is still ours: a remount publishes the next entries
      // before this cleanup runs, and clearing unconditionally would blank it.
      if (publishedBrowserSessions === entries) publishedBrowserSessions = {};
    };
  }, [entries]);
}

/**
 * Before sign-out clears the store, try closes on existing live, ready
 * independent streams without waiting or clearing anything here. Remaining
 * tabs rely on the device's idle TTL or panel re-adoption at next sign-in.
 */
export function closeLandingBrowserTombstonesForSignOut(
  pendingKills: ReadonlyArray<LandingBrowserPendingKill>,
): void {
  for (const pending of pendingKills) {
    const sessions = publishedBrowserSessions[pending.hostId] ?? null;
    if (
      sessions === null ||
      sessions.lifecycle !== "live" ||
      !sessions.inventoryReady
    ) {
      continue;
    }
    void sessions.closeTab(pending.sessionId, pending.tabId).catch(() => {
      // Nobody asked for this in this session and there is no store left to
      // record the failure in.
    });
  }
}

/**
 * Arm at most one timer per key and only after rejection. This serializes
 * attempts by round trip, independent of rendering and slot rotation.
 * Backoff resets on a new ready generation. Retire timers on successful
 * close, confirmed absence, external removal or unmount.
 */
function scheduleBrowserCloseRetry(args: {
  readonly retries: Map<string, BrowserCloseRetry>;
  readonly key: string;
  readonly generation: number;
  readonly mounted: { readonly current: boolean };
  readonly signalRetry: () => void;
}): void {
  if (!args.mounted.current) return;
  // Discard stale timers before checking for reuse. Otherwise a reconnect
  // can inherit a five-minute delay instead of starting again at 500 ms.
  const stale = args.retries.get(args.key);
  if (stale !== undefined && stale.generation !== args.generation) {
    clearBrowserCloseRetry(args.retries, args.key);
  }
  const prior = args.retries.get(args.key);
  if (prior !== undefined && prior.timer !== null) return;
  const attempt = (prior?.attempt ?? 0) + 1;
  const next: BrowserCloseRetry = {
    attempt,
    timer: null,
    due: false,
    generation: args.generation,
  };
  next.timer = window.setTimeout(
    () => {
      if (!args.mounted.current) return;
      next.timer = null;
      next.due = true;
      args.signalRetry();
    },
    Math.min(
      BROWSER_CLOSE_RETRY_BASE_MS * 2 ** (attempt - 1),
      BROWSER_CLOSE_RETRY_MAX_MS,
    ),
  );
  args.retries.set(args.key, next);
}

function clearBrowserCloseRetry(
  retries: Map<string, BrowserCloseRetry>,
  key: string,
): void {
  const retry = retries.get(key);
  if (retry !== undefined && retry.timer !== null) clearTimeout(retry.timer);
  retries.delete(key);
}

/**
 * The device's ready generation, incremented on the false -> true edge of
 * `inventoryReady` - the only edge that means "a new stream incarnation has
 * spoken". A device with no provider mounted reads as not ready, so an
 * unmount/remount re-arms exactly like a reconnect.
 */
function advanceReadyGeneration(args: {
  readonly generations: Map<string, number>;
  readonly hostId: string;
  readonly ready: boolean;
  readonly readiness: Map<string, boolean>;
}): number {
  const wasReady = args.readiness.get(args.hostId) ?? false;
  if (args.ready !== wasReady) {
    args.readiness.set(args.hostId, args.ready);
    if (args.ready) {
      args.generations.set(
        args.hostId,
        (args.generations.get(args.hostId) ?? 0) + 1,
      );
    }
  }
  return args.generations.get(args.hostId) ?? 0;
}
