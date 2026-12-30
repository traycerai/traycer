import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react";
import { TerminalStreamClient } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import {
  isWindowOnScreen,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useHostClient } from "@/lib/host";
import { isWebApp } from "@/lib/mobile-app";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostStreamTransportKeyFor } from "@/hooks/host/use-host-stream-client-for";
import { useRetryOnHostUpdate } from "@/hooks/host/use-retry-on-host-update";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import { openOwnedDurableStreamClient } from "@/lib/host/owned-durable-stream-client";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  createTerminalSessionStore,
  type TerminalReattachMode,
  type TerminalSessionStoreHandle,
  type TerminalStreamClientFactory,
} from "@/stores/terminals/terminal-session-store";
import { TerminalSessionRegistry } from "@/stores/terminals/terminal-session-registry";
import type {
  ListTerminalsResponseV23,
  TerminalScope,
} from "@traycer/protocol/host/terminal/unary-schemas";
import type { TerminalSubscribeViewer } from "@traycer/protocol/host/terminal/subscribe";

const registry = new TerminalSessionRegistry();

const handleHostIds = new WeakMap<TerminalSessionStoreHandle, string | null>();
// Owner-identity discriminator (R-1), tracked separately from `handleHostIds`
// (which `agent-activity.ts` filters by hostId and must stay hostId-only).
// `TerminalSessionRegistry.acquire` has no scope-key concept of its own - it
// only ever rebuilds on an explicit `forceRelease` - so this is what lets a
// same-host remote public-key rotation force one instead of leaving the
// warm session pinned to a `TerminalStreamClient` built against the stale key.
const handleOwnerIdentityKeys = new WeakMap<
  TerminalSessionStoreHandle,
  string | null
>();

let streamClientFactoryOverride: TerminalStreamClientFactory | null = null;

export function __setTerminalStreamClientFactoryForTests(
  factory: TerminalStreamClientFactory | null,
): void {
  streamClientFactoryOverride = factory;
}

export function __getTerminalSessionRegistryForTests(): TerminalSessionRegistry {
  return registry;
}

export function getTerminalSessionRegistry(): TerminalSessionRegistry {
  return registry;
}

export function getTerminalSessionHandleHostId(
  handle: TerminalSessionStoreHandle,
): string | null {
  return handleHostIds.get(handle) ?? null;
}

export function disposeAllTerminalSessions(): void {
  registry.disposeAll();
}

/** A session whose stream ended, so acquiring it again opens a fresh one. */
function isRevivedOnAcquire(handle: TerminalSessionStoreHandle): boolean {
  const { status } = handle.store.getState();
  return status === "lost" || status === "reaped";
}

export interface UseTerminalSessionHandleArgs {
  readonly hostId: string;
  readonly scope: TerminalScope;
  readonly sessionId: string;
  /**
   * Per-tab instance id this handle is registered under. Keying by
   * `instanceId` (not `sessionId`) lets two tab instances of the same
   * session each hold their own handle + stream client subscribing to the
   * shared `sessionId`.
   */
  readonly instanceId: string;
  readonly cols: number;
  readonly rows: number;
  readonly reattachMode: TerminalReattachMode;
  /** Set false until the host-side session is known to exist (post-create or post-list-hit). */
  readonly enabled: boolean;
  /**
   * Attachment intent while this tile holds its lease. `presentation` is a
   * terminal someone can see, and the host sizes the shared grid from those
   * only. `cache` is a tile that stays mounted off screen (a collapsed Start
   * Page panel): its stream stays warm but its size constrains nobody. A
   * change while the lease is held is restated on the live stream.
   */
  readonly viewer: TerminalSubscribeViewer;
}

export function useTerminalSessionHandle(
  args: UseTerminalSessionHandleArgs,
): TerminalSessionStoreHandle | null {
  const hostEntry = useHostDirectoryEntry(args.hostId);
  const globalClient = useHostClient();
  const requestContextUserId = useRequestContextUserId(globalClient);
  // Terminal is a DURABLE per-tab stream: its `WsStreamClient` is OWNED by the
  // session store for the session's warm lifetime (live sessions are kept warm
  // across tile unmount for the release-linger window), NOT by this tile -
  // so closing then reopening
  // the tab no longer hands the revived warm session a socket the unmounting
  // tile already closed. The opener wires the shared "durable stream = auth +
  // wake" recovery; the returned handle's `close()` tears it down on dispose.
  const openTransport = useDurableStreamTransportFactory();
  const queryClient = useQueryClient();
  // A terminal stays mounted behind the tile, the task or the page in front of
  // it. Several browser tabs often hold the same one, so on the website only
  // those that show it size it.
  const bodyVisible = useTileBodyVisible();
  const readViewer = (): TerminalSubscribeViewer =>
    isWebApp() && !(bodyVisible && isWindowOnScreen()) ? "cache" : args.viewer;
  const viewer = useSyncExternalStore(
    subscribeDocumentVisibility,
    readViewer,
    readViewer,
  );
  const creationConfigRef = useRef({
    cols: args.cols,
    rows: args.rows,
    reattachMode: args.reattachMode,
    viewer,
  });

  // Readiness gate: authenticated request context + dialable endpoint (or the
  // test seam). A non-null `transportKey` is the terminal's "ready to acquire"
  // signal, replacing the old per-tile `wsStreamClient !== null` check. The
  // request context's user derives the production identity only when the
  // factory is not overridden, matching chat.
  const transportKey =
    streamClientFactoryOverride !== null
      ? "test-stream-client-factory"
      : hostStreamTransportKeyFor(hostEntry, requestContextUserId);
  // Owner-identity discriminator (R-1): `transportKey` deliberately omits a
  // remote host's public key (dialability, not identity). `args.hostId` is
  // stable for a terminal tab's whole lifetime by design (bound for life -
  // see CLAUDE.md), so the hostId-only check below can never see a same-host
  // remote public-key rotation; this closes that gap.
  const ownerIdentityKey =
    streamClientFactoryOverride !== null
      ? "test-stream-client-factory"
      : remoteAwareOwnerIdentityKey(hostEntry, requestContextUserId);

  const [handle, setHandle] = useReducer(
    (
      _state: TerminalSessionStoreHandle | null,
      next: TerminalSessionStoreHandle | null,
    ) => next,
    null,
  );

  const hostUpdateRetries = useRetryOnHostUpdate(
    args.hostId,
    () => handle !== null && isRevivedOnAcquire(handle),
  );

  // The previous acquire effect's cleanup runs AFTER this commit's layout
  // effects, so a disappearing `transportKey` is visible to `release` as
  // `transportAlive: false`. The captured effect-local key is still the
  // old non-null value; a render-time ref write is forbidden (`react-hooks/refs`).
  const transportReadyRef = useRef(false);
  useLayoutEffect(() => {
    transportReadyRef.current =
      transportKey !== null && ownerIdentityKey !== null;
  }, [transportKey, ownerIdentityKey]);

  useEffect(() => {
    creationConfigRef.current = {
      cols: args.cols,
      rows: args.rows,
      reattachMode: args.reattachMode,
      viewer,
    };
  }, [args.cols, args.rows, args.reattachMode, viewer]);

  const scopeEpicId = args.scope.kind === "epic" ? args.scope.epicId : null;
  // Callers commonly construct a scope literal during render. Keep an
  // equivalent scope referentially stable so that a render cannot release and
  // reacquire this instanceId's durable stream.
  const scope = useMemo<TerminalScope>(
    () =>
      scopeEpicId === null
        ? { kind: "independent" }
        : { kind: "epic", epicId: scopeEpicId },
    [scopeEpicId],
  );

  useEffect(() => {
    if (!args.enabled) {
      setHandle(null);
      return;
    }
    // Null until there is an authenticated request context and a dialable host
    // endpoint (or "test-..." when the factory is overridden). `ownerIdentityKey`
    // is null under that same gate (both derive from the same `globalClient` +
    // `hostEntry`), so this never masks a ready session behind a not-yet-known
    // identity.
    if (transportKey === null || ownerIdentityKey === null) {
      setHandle(null);
      return;
    }

    const existing = registry.get(args.instanceId);
    if (existing !== null) {
      const existingHostId = handleHostIds.get(existing) ?? null;
      const existingOwnerIdentityKey =
        handleOwnerIdentityKeys.get(existing) ?? null;
      if (
        existingHostId !== args.hostId ||
        existingOwnerIdentityKey !== ownerIdentityKey ||
        isRevivedOnAcquire(existing)
      ) {
        registry.forceRelease(args.instanceId);
      }
    }

    const factory: TerminalStreamClientFactory = (streamArgs) => {
      if (streamClientFactoryOverride !== null) {
        return streamClientFactoryOverride(streamArgs);
      }
      // The session OWNS this transport (built here, torn down by `close()`), so
      // it survives tile unmount while the session is warm instead of
      // being closed with the tile. `openOwnedDurableStreamClient` composes the
      // close and closes the half-built transport if `new TerminalStreamClient`
      // (it subscribes on the socket) throws synchronously, so no socket or wake
      // listener leaks.
      const result = openOwnedDurableStreamClient(
        openTransport,
        args.hostId,
        (ws) =>
          new TerminalStreamClient({
            wsStreamClient: ws,
            sessionId: streamArgs.sessionId,
            cols: streamArgs.cols,
            rows: streamArgs.rows,
            viewer: streamArgs.viewer,
            callbacks: streamArgs.callbacks,
          }),
      );
      return {
        sendAction: (frame) => result.client.sendAction(frame),
        supportsViewerFrames: () => result.client.supportsViewerFrames(),
        close: result.close,
      };
    };

    // The tile's intent goes in with the acquire, to a fresh store and to a
    // revived one alike, so a tile mounted off screen never holds a
    // `presentation` attachment. Opening as one and retagging afterwards is
    // not equivalent: an already-open remote session writes the subscribe at
    // once, and the host sizes the grid from it before the retag arrives.
    const next = registry.acquire(
      args.instanceId,
      () => {
        const creationConfig = creationConfigRef.current;
        return createTerminalSessionStore({
          scope,
          sessionId: args.sessionId,
          cols: creationConfig.cols,
          rows: creationConfig.rows,
          reattachMode: creationConfig.reattachMode,
          viewer: creationConfig.viewer,
          streamClientFactory: factory,
        });
      },
      args.hostId,
      creationConfigRef.current.viewer,
    );
    handleHostIds.set(next, args.hostId);
    handleOwnerIdentityKeys.set(next, ownerIdentityKey);
    setHandle(next);

    return () => {
      registry.release(args.instanceId, next, transportReadyRef.current);
    };
    // `openTransport` is referentially stable and reads its deps live;
    // `transportKey` already encodes user + host + endpoint identity;
    // `ownerIdentityKey` additionally discriminates a remote host's
    // public-key rotation (R-1); `hostUpdateRetries` replaces a dead session
    // once its host reports another version.
  }, [
    args.hostId,
    args.enabled,
    scope,
    args.sessionId,
    args.instanceId,
    transportKey,
    ownerIdentityKey,
    openTransport,
    hostUpdateRetries,
  ]);

  // The tile coming on or going off screen while it keeps its lease: restated
  // on the stream it already has, a no-op when unchanged. Not while disabled:
  // `handle` still names the store this commit just released, and that one's
  // intent now follows its lease.
  useEffect(() => {
    if (handle === null || !args.enabled) return;
    handle.store.getState().restateViewer(viewer);
  }, [handle, args.enabled, viewer]);

  useEffect(() => {
    if (handle === null) return;
    const initialState = handle.store.getState();
    let previousStatus = initialState.status;
    let previousTitle = initialState.title;
    let previousActiveProcessName = initialState.activeProcessName;
    let previousCurrentCwd = initialState.currentCwd;
    let previousCurrentCwdReported = initialState.currentCwdReported;
    return handle.store.subscribe((state) => {
      const statusChanged = state.status !== previousStatus;
      const currentCwdChanged =
        state.currentCwdReported &&
        (!previousCurrentCwdReported ||
          state.currentCwd !== previousCurrentCwd);
      const metadataChanged =
        state.title !== previousTitle ||
        state.activeProcessName !== previousActiveProcessName ||
        currentCwdChanged;
      previousStatus = state.status;
      previousTitle = state.title;
      previousActiveProcessName = state.activeProcessName;
      previousCurrentCwd = state.currentCwd;
      previousCurrentCwdReported = state.currentCwdReported;
      if (metadataChanged) {
        // Patch the cached `terminal.list` rows in place - NEVER invalidate
        // here. The stream is the authoritative source for these fields
        // (snapshot / `sessionUpdated` frames), so a refetch adds nothing,
        // and invalidating was actively harmful: the tile bootstrap gates
        // this handle on `terminal.list`, so invalidate -> refetch -> handle
        // released -> re-subscribe -> snapshot re-sets metadata -> invalidate
        // looped forever, bouncing the PTY stream and leaving reattached
        // terminals blank. (An explicitly justified `setQueriesData`:
        // stream-pushed state IS the response state.)
        queryClient.setQueriesData<ListTerminalsResponseV23>(
          { queryKey: hostQueryKeys.methodScope(args.hostId, "terminal.list") },
          (data) => {
            if (data === undefined) return undefined;
            const target = data.sessions.find(
              (session) => session.sessionId === args.sessionId,
            );
            if (target === undefined) return data;
            const currentCwd = currentCwdChanged
              ? (state.currentCwd ?? "")
              : target.currentCwd;
            if (
              target.title === state.title &&
              (target.activeProcessName ?? null) === state.activeProcessName &&
              target.currentCwd === currentCwd
            ) {
              return data;
            }
            // Preserve top-level response metadata (e.g. `homeCwd`); only
            // the sessions array is replaced.
            return {
              ...data,
              sessions: data.sessions.map((session) =>
                session.sessionId === args.sessionId
                  ? {
                      ...session,
                      title: state.title,
                      activeProcessName: state.activeProcessName,
                      currentCwd,
                    }
                  : session,
              ),
            };
          },
        );
      }
      if (
        statusChanged &&
        (state.status === "exited" ||
          state.status === "lost" ||
          state.status === "reaped")
      ) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.scope(args.hostId),
        });
      }
    });
  }, [args.hostId, args.sessionId, handle, queryClient]);

  return handle;
}
