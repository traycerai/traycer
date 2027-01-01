import {
  spawnEpicRuntimeWorker,
  type EpicRuntimeBodyReturnTarget,
  type EpicRuntimeWorkerHandle,
} from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  watchQueuedArtifactDeleteReply,
  type QueuedArtifactDeleteReplyDeadline,
} from "@/lib/artifacts/artifact-delete-replay";
import {
  dispatchEpicWriteCommand,
  stoppedUnsent,
} from "@/stores/epics/open-epic/runtime/epic-write-command-dispatch";
import type {
  WriteCommandOutcome,
  WriteCommandSendContext,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { dispatchEpicLaneUnary } from "@/stores/epics/open-epic/runtime/epic-lane-unary-dispatch";
import {
  EpicWriteCommandTransportUnavailableError,
  isLaneWriteIntent,
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
  type LaneWriteStanding,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import { bindTaskStreams } from "@/lib/perf/open-timing";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { createLateBoundProjectionTarget } from "@/stores/epics/open-epic/runtime/worker/late-bound-projection-target";
import type { EpicRuntimeProjection } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import { appLogger } from "@/lib/logger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ARTIFACT_SUBSCRIBE_METHOD } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import {
  createOpenEpicStore,
  isProjectionPatch,
  type HeldDisplayedWriter,
  type OpenEpicState,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { ArtifactRecordPort } from "@/stores/epics/open-epic/artifact-record";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  getEpicRuntimeWorkerFactory,
  handleArtifactIndexAccounts,
  handleHostIds,
  handleStreamClients,
  trackEpicSessionHandleLiveness,
  trackEpicSessionTransportCloseAttribution,
  type EpicSessionTransportCloseTrigger,
} from "@/lib/registries/epic-session-registry";

/*
 * The factory builds handles. The controller decides when to acquire, reuse
 * or retire them. Keep the stamp maps with the registry so warm handles keep
 * their stamps across module replacement. The registry must not import this
 * factory or the dependency would be circular.
 */

/** Passed to `reconnectAll` so a hand-driven wake is distinguishable in logs. */
const EPIC_SESSION_WAKE_REASON = "user-retry";

/**
 * Read at dispatch time. During a host switch the outgoing handle can still
 * write while the incoming worker reads its workspace context.
 */
export interface EpicSessionRequesterTarget {
  /** The host the provider is currently POINTING at. */
  readonly targetHostId: string | null;
  readonly targetHostClient: HostClient<HostRpcRegistry> | null;
  /** The host the provider is currently SERVING, `null` before a session. */
  readonly sessionHostId: string | null;
  readonly sessionHostClient: HostClient<HostRpcRegistry> | null;
}

/**
 * Resolve each handle by its construction host. Refuse a missing requester
 * so neither worker can send the other host's requests.
 */
export function epicSessionRequesterForHostId(
  target: EpicSessionRequesterTarget,
  hostId: string,
): HostClient<HostRpcRegistry> | null {
  if (hostId === target.targetHostId) return target.targetHostClient;
  if (target.sessionHostId !== null && hostId === target.sessionHostId) {
    return target.sessionHostClient;
  }
  return null;
}

export interface EpicSessionHandleSpec {
  readonly epicId: string;
  /**
   * Fixed for the lifetime of the transport, accounting port and requester
   * lookup, even when the provider changes targets.
   */
  readonly hostId: string;
  /** The canonical `profile.userId`; `null` is signed-out / hydrating. */
  readonly userId: string | null;
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  /**
   * Read fresh on every dispatch. A handle's requester is consulted per call,
   * and these clients legitimately rotate (reconnect, identity re-point)
   * without that being a reason to tear down and reacquire the session.
   */
  readonly readRequesterTarget: () => EpicSessionRequesterTarget;
  readonly isDisplayedMovePending?: (artifactId: string) => boolean;
  readonly readHeldDisplayedWriters?: () => readonly HeldDisplayedWriter[];
  /**
   * The handle's artifact records from its index lane (see the store's
   * option), built on the session's stream client, which decides whether
   * the session reads through the lane.
   */
  readonly artifactRecordsFor?: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
  ) => ArtifactRecordPort;
  /**
   * The host terminated the epic stream with `UNAUTHORIZED`, so the current
   * context bearer is no longer accepted. The caller re-validates the live
   * RequestContext; single-flight and idempotent, so it needs no callback
   * timing.
   */
  readonly onAuthError: () => void;
  /**
   * Adopt the pre-`userId` persist bucket, called before the store exists
   * because `persist` reads its key at creation. A no-op when there is no
   * legacy key to adopt.
   */
  readonly adoptLegacyPersistKey: (userId: string) => void;
  /**
   * A loaded replica on an open transport - the only evidence that a previous
   * construction failure ended. A construction or a transient `connecting`
   * projection does not reach here.
   */
  readonly markHealthy: () => void;
  /**
   * The runtime worker behind the bridge is gone. RECORDED on the handle here
   * (so the next acquisition can retire it) and reported to the caller, which
   * owns the presentation carrying the Retry affordance.
   */
  readonly onRuntimeFatal: () => void;
}

/**
 * Roll back synchronous failures until the returned handle owns cleanup.
 */
export function createEpicSessionHandle(
  spec: EpicSessionHandleSpec,
): OpenEpicStoreHandle {
  const { epicId, hostId, userId } = spec;
  const requesterForHandleHost = (): HostClient<HostRpcRegistry> | null =>
    epicSessionRequesterForHostId(spec.readRequesterTarget(), hostId);
  // Before the store exists, because `persist` reads its key at creation: the
  // bucket used to be named by the email, and re-keying without this would
  // silently reset every install's focus state on upgrade.
  if (userId !== null) spec.adoptLegacyPersistKey(userId);
  // ── The session's ONE transport ────────────────────────────────────────────
  //
  // Open one transport per handle before selecting lanes so they share
  // the same client and its negotiated support. Warm reuse keeps the
  // transport. A new handle calls the opener again. The client may use
  // a shared connection or separate sockets for its subscriptions.
  const transport = spec.openTransport(hostId);
  const wsStreamClient = transport.wsStreamClient;
  let transportClosed = false;
  let pendingTransportCloseTrigger: EpicSessionTransportCloseTrigger | null =
    null;
  let detachSessionHealthy: (() => void) | null = null;
  let detachTeamCensusHost: (() => void) | null = null;
  // The handle this run stamped into `handleStreamClients`, so the close below
  // can un-stamp it. Held in a slot because the close is composed before the
  // handle exists, and a construction that throws must leave no entry behind.
  let streamStampedHandle: OpenEpicStoreHandle | null = null;
  const closeSessionTransport = (
    fallbackTrigger: EpicSessionTransportCloseTrigger,
  ): void => {
    if (transportClosed) return;
    transportClosed = true;
    // Clear only our own stamp. Removing a replacement would hide a live socket
    // from the Retry silence check.
    if (
      streamStampedHandle !== null &&
      handleStreamClients.get(streamStampedHandle) === wsStreamClient
    ) {
      handleStreamClients.delete(streamStampedHandle);
    }
    detachSessionHealthy?.();
    detachSessionHealthy = null;
    detachTeamCensusHost?.();
    detachTeamCensusHost = null;
    // The transport owns ordering: it tears down wake/endpoint wiring before
    // closing the socket with this attributed reason. Keeping the
    // `durable-transport-closed` prefix preserves existing log searches.
    const trigger = pendingTransportCloseTrigger ?? fallbackTrigger;
    transport.closeWithReason(`durable-transport-closed:${trigger}`);
  };
  // Any synchronous failure before handoff can strand both socket and worker.
  // Keep the worker reachable for rollback. Accounting is inert until the
  // worker registers books, which worker disposal then releases.
  let spawnedRuntimeWorker: EpicRuntimeWorkerHandle | null = null;
  try {
    // Keep the socket on main. The worker builds typed clients over the proxy
    // because factories cannot cross postMessage. Tests substitute a transport
    // at the opener to exercise that same proxy.

    /**
     * The books, on MAIN, and the one set for this session.
     *
     * Built here rather than in the store because the worker reports into them
     * too, over the bridge - so the composition that spawns the worker is the
     * composition that owns them.
     */
    const environment = createRendererRuntimeEnvironment();
    const accounting = createProcessBackedAccountingPort({
      hostId,
      epicId,
      environment,
    });

    // The store needs the worker port and supplies the projection handlers.
    // Buffer publications until the store attaches. Answer `accept`
    // from a pure parser so a `null` there means "foreign payload" and never
    // "no target yet". The worker composes and starts INSIDE the spawn below,
    // so that window carries real traffic.
    const projection = createLateBoundProjectionTarget<
      Partial<EpicRuntimeProjection>
    >(
      (value) => (isProjectionPatch(value) ? value : null),
      (reason, revision) => {
        appLogger.warn(
          "[open-epic] dropped a projection publication before attach",
          { epicId, reason, revision },
        );
      },
    );
    /**
     * The store owns the body docs. Only its lease bridge can request
     * materialization, which installs the observers that publish body changes.
     * No body updates can precede the store, so no buffer is needed here.
     */
    let bodyTarget: EpicRuntimeBodyReturnTarget | null = null;

    // Created BEFORE the spawn and mapped to the handle after it, because a
    // protocol-mismatch fatal arrives synchronously from inside
    // `spawnEpicRuntimeWorker` - before `handle` exists. See
    // `handleWorkerLiveness` for why this is a cell rather than a set entry.
    const liveness = { dead: false };

    const dispatchWorkerWrite = async (
      commandId: string,
      narrowed: EpicWriteCommandIntent,
      attempt: number,
      {
        fieldValues,
        deleteViewId,
        deleteReplyDeadline,
      }: WriteCommandSendContext & {
        readonly deleteReplyDeadline: QueuedArtifactDeleteReplyDeadline | null;
      },
    ) => {
      // A retained pool worker can have posted this call before its
      // transport ended.
      if (hostId === POOL_HOST_ID && transportClosed) {
        throw new EpicWriteCommandTransportUnavailableError();
      }
      const standing = (): LaneWriteStanding =>
        created.store
          .getState()
          .laneWriteStanding(commandId, narrowed, fieldValues);
      const standsNow = standing();
      if (standsNow !== "send") throw stoppedUnsent(standsNow);
      const mode = created.store.getState().artifactRecordMode;
      const writeAuthority =
        mode?.pair === "state2Read1" ? mode.authorityEpoch : null;
      // The worker checks the captured witness independently of the list view.
      const hasDeleteWitness =
        narrowed.kind === "delete-artifact" &&
        narrowed.confirmedWitness !== undefined &&
        narrowed.confirmedWitness !== null;
      // The dispatch sends only as `userId`, the account that queued it.
      const send = dispatchEpicWriteCommand(
        {
          epicId,
          requester: requesterForHandleHost,
          owner: userId,
          canDispatchDelete: (hasHandedOff) => {
            const state = created.store.getState();
            return (
              !transportClosed &&
              !liveness.dead &&
              !state.writeSessionEnded &&
              !state.accessLost &&
              state.epicDeleted === null &&
              (hasDeleteWitness ||
                state.artifactDeleteView?.id === deleteViewId) &&
              (deleteViewId !== undefined || !hasHandedOff)
            );
          },
          ...(deleteReplyDeadline === null ? {} : { deleteReplyDeadline }),
          ...(isLaneWriteIntent(narrowed) && narrowed.lane !== undefined
            ? {
                lane: {
                  standing,
                  handedOff: () => {
                    created.store
                      .getState()
                      .laneWriteHandedOff(commandId, attempt, narrowed);
                  },
                },
              }
            : {}),
        },
        commandId,
        narrowed,
      );
      const sent = await (deleteReplyDeadline === null
        ? send
        : untilAborted(send, deleteReplyDeadline.signal));
      deleteReplyDeadline?.throwIfExpired();
      return { sent, writeAuthority };
    };

    const sendWriteCommand = async (
      commandId: string,
      intent: unknown,
      attempt: number,
      { fieldValues, deleteViewId }: WriteCommandSendContext,
    ): Promise<WriteCommandOutcome> => {
      const narrowed = readWriteCommandIntent(intent);
      if (narrowed === null) {
        return {
          ok: false,
          failure: {
            kind: "rejected",
            resolution: {
              kind: "rejected",
              code: "RPC_ERROR",
              reason: "unrecognised write command intent",
              retryable: false,
            },
          },
        };
      }
      const deleteReplyDeadline =
        hostId !== POOL_HOST_ID && narrowed.kind === "delete-artifact"
          ? watchQueuedArtifactDeleteReply(commandId, environment.scheduler)
          : null;
      try {
        const { sent, writeAuthority } = await dispatchWorkerWrite(
          commandId,
          narrowed,
          attempt,
          { fieldValues, deleteViewId, deleteReplyDeadline },
        );
        const { committedSeq, ...receipt } = sent;
        const state = created.store.getState();
        const lane = state.laneWriteApplied(commandId, attempt);
        if (
          lane !== null ||
          (narrowed.kind === "delete-artifact" && receipt.deleted === true)
        )
          state.noteArtifactWriteReceipt(
            commandId,
            narrowed,
            writeAuthority,
            committedSeq,
          );
        return { ok: true, ...receipt, lane };
      } catch (cause: unknown) {
        const outcome = created.store
          .getState()
          .writeCommandFailure(commandId, narrowed, cause);
        const deleteExpiry = deleteReplyDeadline?.expiry();
        if (
          outcome.ok ||
          outcome.mayHaveRun !== true ||
          outcome.failure.kind === "rejected" ||
          deleteExpiry === undefined
        )
          return outcome;
        // This Delete can already have run. Keep the original deadline even
        // if a keyed transport failure would normally send the queue around again.
        return {
          ...outcome,
          failure: { kind: "unknown-outcome", reason: outcome.failure.reason },
          deleteExpiry,
        };
      } finally {
        deleteReplyDeadline?.dispose();
      }
    };

    const runtimeWorker = spawnEpicRuntimeWorker<
      Partial<EpicRuntimeProjection>
    >({
      createWorker: getEpicRuntimeWorkerFactory(),
      relay: {
        log: (entry) => {
          // The worker's own level, mapped onto the four this logger has.
          // `debug` is the floor: a relocated module's chatter must not
          // arrive as an error just because it crossed a thread.
          if (entry.level === "error") {
            appLogger.error(entry.message, entry.fields, entry.error);
            return;
          }
          if (entry.level === "warn") {
            appLogger.warn(entry.message, entry.fields);
            return;
          }
          appLogger.debug(entry.message, entry.fields);
        },
        fatal: (message, stack) => {
          // A dead worker cannot publish. Show failure with Retry instead of
          // waiting for projections indefinitely.
          appLogger.error(
            "[epic-session] runtime worker fatal",
            { epicId },
            { message, stack },
          );
          // Mark the handle for retirement on the next acquire so Retry cannot
          // reuse it. This callback can run inside a registry transaction and
          // must leave registry mutation to the acquiring caller.
          liveness.dead = true;
          spec.onRuntimeFatal();
        },
      },
      // Classified HERE, on main: an `Error` does not survive structured
      // clone. Keep the send with its waiter until the worker projects the
      // result or a pool replacement claims it.
      writeCommand: (commandId, intent, attempt, context) => {
        const send = sendWriteCommand(commandId, intent, attempt, context);
        created.store.getState().retainWriteCommandSend(commandId, send);
        return send;
      },
      // Reduced HERE, on main, for the same reason `writeCommand` is: an
      // `Error` does not survive structured clone.
      laneUnary: (request) =>
        dispatchEpicLaneUnary(
          { epicId, requester: requesterForHandleHost },
          request,
        ),
      streams: wsStreamClient,
      // The SAME object as `streams`, narrowed to the two members the
      // manifest is built from - see the option's own doc for why the two are
      // separate parameters rather than one widened one.
      methodSupport: wsStreamClient,
      accounting,
      projection: projection.handlers,
      body: {
        onWorkerLost: () => bodyTarget?.onWorkerLost?.(),
        onBodyCutCoverage: (coverage) =>
          bodyTarget?.onBodyCutCoverage?.(coverage),
        onBodyOffered: (offered) => bodyTarget?.onBodyOffered?.(offered),
        onPlacedRefused: (refused) => bodyTarget?.onPlacedRefused?.(refused),
        applyDocUpdate: (docKey, update, docGuid, attachment) => {
          bodyTarget?.applyDocUpdate(docKey, update, docGuid, attachment);
        },
        applyAwareness: (docKey, frame, docGuid, attachment) => {
          bodyTarget?.applyAwareness(docKey, frame, docGuid, attachment);
        },
      },
      epicId,
      // The worker gates queued writes on the host used for accounting.
      hostId,
      windowLabel: epicId,
    });
    spawnedRuntimeWorker = runtimeWorker;

    const created: OpenEpicStoreHandle = createOpenEpicStore({
      epicId,
      userId,
      ...(spec.isDisplayedMovePending === undefined
        ? {}
        : { isDisplayedMovePending: spec.isDisplayedMovePending }),
      ...(spec.readHeldDisplayedWriters === undefined
        ? {}
        : { readHeldDisplayedWriters: spec.readHeldDisplayedWriters }),
      ...(spec.artifactRecordsFor === undefined
        ? {}
        : { artifactRecords: spec.artifactRecordsFor(wsStreamClient) }),
      // At the cap, the registry checks activity coverage for this host.
      hostId,
      accounting,
      readArtifactPage: (request, signal, current) => {
        const method = "epic.index.read";
        const requester = requesterForHandleHost();
        if (requester === null) throw hostClientUnavailableError(method);
        return requester.requestWithOptions(method, request, {
          idempotencyKey: null,
          requiredHostMethodVersion: null,
          responseTimeoutMs: null,
          signal,
          dispatchSignal: guardHostDispatch(signal, current),
        });
      },
      readDocumentStreamMinor: () =>
        wsStreamClient.getMethodSchemaVersion(ARTIFACT_SUBSCRIBE_METHOD)
          ?.minor ?? null,
      // Retry this session so unrelated sockets keep their backoff.
      // Skip the probe because a live but stuck socket still needs a redial.
      onWakeTransport: () => {
        wsStreamClient.reconnectAll(EPIC_SESSION_WAKE_REASON, {
          probeFirst: false,
          wakeProbe: null,
        });
      },
      runtime: {
        port: runtimeWorker.port,
        command: (command) => {
          runtimeWorker.command(command);
        },
        awarenessOut: (docKey, frame, localClientId, docGuid) => {
          runtimeWorker.awarenessOut(docKey, frame, localClientId, docGuid);
        },
        currentUser: (nextUserId, viewerEpoch) => {
          runtimeWorker.currentUser(nextUserId, viewerEpoch);
        },
        detach: () => {
          runtimeWorker.detach();
        },
        dispose: () => {
          runtimeWorker.dispose();
        },
      },
    });
    detachTeamCensusHost = bindTeamCensusHost(created);
    bindTaskStreams(created.store, wsStreamClient);
    projection.attach(created.projection);
    bodyTarget = created.body;

    // The stream handles recovery. Ask for sign-out revalidation only on
    // UNAUTHORIZED. Other failures also set snapshotFetchError. The controller
    // checks whether this host presents sign-in. The subscription lasts until
    // the registry disposes the store.
    let revalidatedForUnauthorized = false;
    created.store.subscribe((state) => {
      if (state.snapshotFetchError?.code !== "UNAUTHORIZED") {
        // Re-armed once the error clears, so a later UNAUTHORIZED after a
        // recovery still reaches the net.
        revalidatedForUnauthorized = false;
        return;
      }
      // The projection republishes on every publish, not only on change, so
      // without this the single-flight would be asked once per slice.
      if (revalidatedForUnauthorized) return;
      revalidatedForUnauthorized = true;
      spec.onAuthError();
    });
    const noteSessionHealth = (state: OpenEpicState): void => {
      if (
        !state.snapshotLoaded ||
        state.hostTransportStatus !== "open" ||
        (hostId === POOL_HOST_ID && state.poolTaskStatus !== "status-ready")
      ) {
        return;
      }
      // Only a loaded replica on an open transport proves that a previous
      // construction failure ended. A construction or a transient `connecting`
      // projection must not reset the ladder.
      spec.markHealthy();
    };
    detachSessionHealthy = created.store.subscribe(noteSessionHealth);
    noteSessionHealth(created.store.getState());
    transport.subscribeHostRedial?.(() => {
      runtimeWorker.command({
        kind: "request-fresh-snapshot",
        payload: { hostChanged: true },
      });
    });

    // Both eviction and detaching a retained dirty buffer must stop the socket.
    // The store owns the clients. Close the transport here, idempotently, so
    // detach and dispose can run in either order.
    const handle: OpenEpicStoreHandle = {
      ...created,
      dispose: () => {
        created.dispose();
        closeSessionTransport("tab-close");
      },
      detachTransport: () => {
        created.detachTransport();
        closeSessionTransport("repoint");
      },
    };
    // Stamp the returned wrapper once. RPC and capability lookups require its
    // identity and the host that owns the transport.
    handleHostIds.set(handle, hostId);
    // Warm remounts and adopted siblings skip this factory. Keep the socket
    // on the same handle for Retry's silence check until transport close.
    handleStreamClients.set(handle, wsStreamClient);
    streamStampedHandle = handle;
    // The book this runtime charges, for the artifact index store the
    // controller opens beside the handle.
    handleArtifactIndexAccounts.set(handle, accounting.artifactIndex);
    // The same cell the fatal relay above writes, so a death that happened
    // before this line is already recorded on the handle the moment it exists.
    trackEpicSessionHandleLiveness(handle, liveness);
    trackEpicSessionTransportCloseAttribution(handle, (trigger) => {
      // The call site with the most specific product intent runs before the
      // registry's generic disposal mapping. First-wins preserves it through
      // the later onBeforeDispose callback.
      if (pendingTransportCloseTrigger === null) {
        pendingTransportCloseTrigger = trigger;
      }
    });
    return handle;
  } catch (error: unknown) {
    // Dispose the worker first, as on normal teardown. Detach must report open
    // sessions to the worker before closing the socket ends them.
    spawnedRuntimeWorker?.dispose();
    // Both cleanup paths tolerate repeat calls.
    closeSessionTransport("construction-failed");
    throw error;
  }
}

/** The task census follows the bound host's directory and capability evidence. */
function bindTeamCensusHost(handle: OpenEpicStoreHandle): () => void {
  const { hostId, store } = handle;
  const publish = (qualifiedHost: string | null): void => {
    if (store.getState().ordinaryTeamCensusHostId !== qualifiedHost)
      store.setState({ ordinaryTeamCensusHostId: qualifiedHost });
  };
  const read = (): void => {
    const entry = readHostDirectoryEntry(hostId);
    publish(
      entry !== null &&
        entry.hostId === hostId &&
        isTeamComputer(entry) &&
        !hostRunsOlderTraycer(hostId)
        ? hostId
        : null,
    );
  };
  const unsubscribeRow = subscribeHostRowChanged(hostId, read);
  const unsubscribeManifest = subscribeNegotiatedManifests(read);
  const detach = (): void => {
    unsubscribeRow();
    unsubscribeManifest();
    publish(null);
  };
  try {
    read();
  } catch (error) {
    detach();
    throw error;
  }
  return detach;
}
