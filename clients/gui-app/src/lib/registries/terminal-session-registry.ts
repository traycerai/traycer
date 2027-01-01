import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import {
  TerminalStreamClient,
  type TerminalStreamCallbacks,
} from "@traycer-clients/shared/host-transport/terminal-stream-client";
import { useHostClient } from "@/lib/host";
import { useHostBinding } from "@/lib/host/runtime";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostStreamTransportKeyFor } from "@/hooks/host/use-host-stream-client-for";
import { useRetryOnHostUpdate } from "@/hooks/host/use-retry-on-host-update";
import { useOpenSessionPeer } from "@/hooks/host/use-open-session-peer";
import {
  followComputer,
  hostAccessOf,
  noteOpenedRow,
  wasReplaced,
} from "@/lib/host/open-session-connection";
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
// Keep activity filtering by host ID separate. A terminal whose owner or
// access changed needs explicit forceRelease: acquire cannot detect it.
const handleScopes = new WeakMap<TerminalSessionStoreHandle, string | null>();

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

/**
 * Whose terminal a screen for `hostId` would show now. A screen showing
 * another owner's or an ended access's terminal is never shown again for it.
 */
export function useTerminalScreenScope(hostId: string): string | null {
  const binding = useHostBinding();
  const { scope } = useOpenSessionPeer(
    useHostDirectoryEntry(hostId),
    useRequestContextUserId(binding?.hostClient ?? null),
  );
  return streamClientFactoryOverride !== null
    ? "test-stream-client-factory"
    : scope;
}

/** Whose terminal `handle` is, as it was opened. */
export function terminalScopeOf(
  handle: TerminalSessionStoreHandle,
): string | null {
  return handleScopes.get(handle) ?? null;
}

export function useTerminalSessionHandle(
  args: UseTerminalSessionHandleArgs,
): TerminalSessionStoreHandle | null {
  const globalClient = useHostClient();
  const requestContextUserId = useRequestContextUserId(globalClient);
  const peer = useOpenSessionPeer(
    useHostDirectoryEntry(args.hostId),
    requestContextUserId,
  );
  const { entry: hostEntry, access } = peer;
  // The store owns transport and auth/wake recovery through the warm
  // linger window. Closing on tile unmount would strand a revived session
  // with a closed socket. Dispose closes it instead.
  const openTransport = useDurableStreamTransportFactory();
  const queryClient = useQueryClient();
  const creationConfigRef = useRef({
    cols: args.cols,
    rows: args.rows,
    reattachMode: args.reattachMode,
    viewer: args.viewer,
  });

  // Production requires an authenticated user and dialable endpoint.
  // Use fixed keys for a test factory to bypass both checks.
  const transportKey =
    streamClientFactoryOverride !== null
      ? "test-stream-client-factory"
      : hostStreamTransportKeyFor(hostEntry, requestContextUserId);
  // Whose terminal it is. A new registration, key or address of the same
  // computer opens its stream again and keeps the terminal.
  const scopeIdentity =
    streamClientFactoryOverride !== null
      ? "test-stream-client-factory"
      : peer.scope;
  const canOpen = transportKey !== null && scopeIdentity !== null;
  const hostEntryRef = useRef(hostEntry);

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
    transportReadyRef.current = canOpen;
    hostEntryRef.current = hostEntry;
  }, [canOpen, hostEntry]);

  useEffect(() => {
    creationConfigRef.current = {
      cols: args.cols,
      rows: args.rows,
      reattachMode: args.reattachMode,
      viewer: args.viewer,
    };
  }, [args.cols, args.rows, args.reattachMode, args.viewer]);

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
    // An owner identity alone does not mean the host is dialable.
    if (!canOpen || hostAccessOf(args.hostId) !== access) {
      setHandle(null);
      return;
    }

    const existing = registry.get(args.instanceId);
    if (existing !== null) {
      const existingHostId = handleHostIds.get(existing) ?? null;
      const existingScope = handleScopes.get(existing) ?? null;
      if (
        existingHostId !== args.hostId ||
        existingScope !== scopeIdentity ||
        isRevivedOnAcquire(existing)
      ) {
        registry.forceRelease(args.instanceId);
      }
    }

    const factory: TerminalStreamClientFactory = (streamArgs) => {
      if (streamClientFactoryOverride !== null) {
        return streamClientFactoryOverride(streamArgs);
      }
      // Typed input waiting in this store belongs to the access it was typed
      // under. Another access gets a store of its own.
      if (hostAccessOf(args.hostId) !== access)
        throw new Error(`Access to host ${args.hostId} changed`);
      const openedOn = hostEntryRef.current;
      // A session retired because its computer registered again closes like one
      // we closed ourselves. This terminal still runs there, so it waits for
      // the new listing, with its input, instead of reading as lost.
      const callbacks: TerminalStreamCallbacks = {
        ...streamArgs.callbacks,
        onConnectionStatus: (status, reason, retryCause, continuity) => {
          const waits =
            status === "closed" &&
            reason?.kind === "caller" &&
            wasReplaced(openedOn);
          if (waits)
            streamArgs.callbacks.onConnectionStatus(
              "reconnecting",
              null,
              null,
              null,
            );
          else
            streamArgs.callbacks.onConnectionStatus(
              status,
              reason,
              retryCause,
              continuity,
            );
        },
      };
      // The owner closes even a half-built transport if subscribing
      // throws synchronously, preventing socket and wake listener leaks.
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
            callbacks,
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
    handleScopes.set(next, scopeIdentity);
    noteOpenedRow(next, hostEntryRef.current);
    setHandle(next);

    return () => {
      registry.release(args.instanceId, next, transportReadyRef.current);
    };
    // `openTransport` is referentially stable and reads its deps live;
    // `canOpen` says whether the host is dialable, and `scopeIdentity` names
    // the user, the host, its owner and the access. The effect below follows
    // a change of its connection; `hostUpdateRetries` replaces a dead session
    // once its host reports another version.
  }, [
    args.hostId,
    args.enabled,
    scope,
    args.sessionId,
    args.instanceId,
    canOpen,
    scopeIdentity,
    access,
    openTransport,
    hostUpdateRetries,
  ]);

  // The same computer on another connection: only the stream opens again. A
  // stream that left "open" is looked at again, for a first post-quantum key.
  useEffect(() => {
    if (handle === null || hostEntry === null || !canOpen || !args.enabled)
      return;
    const follow = (): void => {
      followComputer(
        handle,
        hostEntry,
        () => handle.store.getState().connectionStatus === "open",
        handle.store.getState().reopenStream,
      );
    };
    follow();
    return handle.store.subscribe(({ connectionStatus }, previous) => {
      if (connectionStatus !== previous.connectionStatus) follow();
    });
  }, [handle, hostEntry, canOpen, args.enabled]);

  // The tile coming on or going off screen while it keeps its lease: restated
  // on the stream it already has, a no-op when unchanged. Not while disabled:
  // `handle` still names the store this commit just released, and that one's
  // intent now follows its lease.
  useEffect(() => {
    if (handle === null || !args.enabled) return;
    handle.store.getState().restateViewer(args.viewer);
  }, [handle, args.enabled, args.viewer]);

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
        // Patch authoritative stream metadata directly. Invalidating
        // terminal.list would refetch data we already have. Gating the
        // handle on a pending refetch could loop through release and
        // resubscription on each snapshot and leave the terminal blank.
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
