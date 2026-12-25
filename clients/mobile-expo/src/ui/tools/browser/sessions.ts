import {
  acquireBrowserSessionsCoordinator,
  browserSessionsCoordinatorKey,
  browserSessionsCoordinatorsForEpic,
  browserSessionsCoordinatorState,
  subscribeToBrowserSessionsCoordinator,
  subscribeToBrowserSessionsCoordinators,
  type BrowserSessionsCoordinatorRuntime,
  type BrowserSessionsOwner,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { runBrowserCatalogOwnerAction } from "@/lib/browser-view/sessions/browser-catalog-owner-action";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import {
  connectionKey,
  holdOwner,
  KEPT_MS,
  LINGER_MS,
  transportOf,
} from "../connection";

interface Source {
  readonly owner: BrowserSessionsOwner;
  readonly runtime: BrowserSessionsCoordinatorRuntime;
}

const sources = new WeakMap<Remote, Source>();

function sourceOf(remote: Remote): Source {
  const held = sources.get(remote);
  if (held !== undefined) return held;
  const source: Source = {
    owner: { hostId: remote.hostId, identityKey: connectionKey(remote) },
    runtime: {
      browserView: null,
      userId: remote.userId,
      localHostId: null,
      presentation: null,
      navigateNested: () => null,
      openTransport: () => transportOf(remote),
    },
  };
  sources.set(remote, source);
  return source;
}

function scopeOf(taskId: string) {
  return { kind: "epic", epicId: taskId } as const;
}

function keyOf(remote: Remote, taskId: string): string {
  return browserSessionsCoordinatorKey(scopeOf(taskId), sourceOf(remote).owner);
}

/** Holds the task's session stream open and hears it, until the returned call. */
function watch(
  remote: Remote,
  taskId: string,
  listener: () => void,
): () => void {
  const { owner, runtime } = sourceOf(remote);
  const key = keyOf(remote, taskId);
  const release = acquireBrowserSessionsCoordinator({
    key,
    consumerId: Symbol("lab-browser-sessions"),
    scope: scopeOf(taskId),
    owner,
    runtime,
    createIfMissing: true,
  });
  const stop = subscribeToBrowserSessionsCoordinator(key, listener);
  const state = browserSessionsCoordinatorState(key);
  // Another screen may still hold a stream that ended while the app was away.
  if (state?.lifecycle === "failed" || state?.lifecycle === "closed")
    state.retry();
  return () => {
    stop();
    setTimeout(release, LINGER_MS);
  };
}

const nothing = () => () => undefined;

/**
 * The task's browser sessions on one computer, live while `active`. The last
 * full list stays while the screen is covered or the stream comes back.
 */
export function useBrowserSessions(
  remote: Remote | null,
  taskId: string,
  active: boolean,
): {
  readonly live: BrowserSessionsState | null;
  readonly kept: BrowserSessionsState | null;
} {
  const subscribe = useCallback(
    (listener: () => void) =>
      remote === null ? () => undefined : watch(remote, taskId, listener),
    [remote, taskId],
  );
  const live = useSyncExternalStore(active ? subscribe : nothing, () =>
    remote === null
      ? null
      : browserSessionsCoordinatorState(keyOf(remote, taskId)),
  );
  const [kept, keep] = useState<BrowserSessionsState | null>(null);
  const next = live?.inventoryReady ? live : kept;
  if (next !== kept) keep(next);
  return { live, kept: next };
}

/** What every open stream for the task says, whichever screen opened it. */
export function useHeldSessions(
  taskId: string,
): readonly BrowserSessionsState[] {
  const held = useRef<readonly BrowserSessionsState[]>([]);
  return useSyncExternalStore(
    subscribeToBrowserSessionsCoordinators,
    useCallback(() => {
      const states = browserSessionsCoordinatorsForEpic(taskId).map(
        ({ state }) => state,
      );
      if (
        states.length !== held.current.length ||
        states.some((state, index) => state !== held.current[index])
      )
        held.current = states;
      return held.current;
    }, [taskId]),
  );
}

/** Runs one action on the computer that owns the tab, dialing it if needed. */
export async function onOwner<T>(
  computer: ComputerClient,
  hostId: string,
  taskId: string,
  action: (sessions: BrowserSessionsState) => Promise<T>,
): Promise<T> {
  const { remote, release } = await holdOwner(computer, hostId, KEPT_MS);
  try {
    return await runBrowserCatalogOwnerAction({
      epicId: taskId,
      ...sourceOf(remote),
      action,
    });
  } finally {
    release();
  }
}
