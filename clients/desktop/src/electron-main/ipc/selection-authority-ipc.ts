import {
  isHostRemovedByUser,
  onHostRemovalStateChanged,
} from "../host/host-removal-state";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
/**
 * Desktop IPC binding for the selection authority (P1.1), following the
 * ownership-claim pattern (`ownership-ipc.ts` + `electron-preload/
 * ownership-bridge.ts`). The settled binding rules live in
 * `ipc-contracts/selection-authority-ipc.ts`; this module is their
 * implementation plus the main-process composition of the engine's ports.
 *
 * Three properties of this file are load-bearing:
 *
 *  - REPORTER IDENTITY comes from the IPC sender (`resolveSenderWindowId`),
 *    never from a payload, so no renderer can report as another window.
 *  - The ATTACH HANDLER is the contract's exact choreography: pure parses
 *    first, then EXACTLY ONE state-testing engine call per seq-parseable
 *    request - and ZERO engine calls when the seq itself does not parse. Main
 *    is single-threaded across the parse and the call, which is what makes
 *    the claim race-free without a lock.
 *  - EVENT FAN-OUT is unconditional. A window that has not attached yet is
 *    either buffering or disposed, so a blind broadcast is harmless and
 *    avoids a per-window registry that could drift from the engine's.
 */
import { app } from "electron";
import {
  leaseEquals,
  fleetConfirmsHostAbsent,
  parseSelectionAttachRequest,
  parseSelectionAttachSeq,
  parseSelectionEvidenceReport,
  type HostLeaseSnapshot,
  type SelectionAttachResult,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createIncrementingIncarnationIds,
  SelectionAuthorityEngineImpl,
  systemAuthorityClock,
  type AuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
import { config } from "../../config";
import { log, type SafeLogFields } from "../app/logger";
import {
  RunnerHostSync,
  SelectionAuthorityChannels,
} from "../../ipc-contracts/ipc-channels";
import {
  createDesktopLocalHostEnsurePort,
  DesktopAuthorityIdentitySource,
  DesktopHostFleetSource,
  DesktopLocalHostOutageSignal,
} from "../selection/desktop-selection-ports";
import {
  createLocalHostInventoryStreamClient,
  startLocalHostInventorySubscription,
  type LocalHostEndpoint,
} from "../selection/local-host-inventory-subscription";
import {
  createRegisteredHostsPublisher,
  registerRegisteredHostsBroadcast,
} from "./registered-hosts-broadcast";
import {
  hasMutationStatus,
  onHostControllerStatusBroadcast,
} from "./host-controller-status-broadcast";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import type { FleetRefreshOutcome } from "@traycer-clients/shared/platform/runner-host";

const authorityLog: AuthorityLog = {
  debug: (message, detail) => {
    log.debug(message, detail);
  },
  warn: (message, detail) => {
    log.warn(message, detail);
  },
};

/**
 * A crashed renderer whose window survives. The attach fence already retires
 * the dead generation the moment the reloaded preload allocates its seq, but
 * a renderer that never comes back would otherwise leave its announced
 * sessions counted as LIVE forever - and a live session suppresses the death
 * counter for that host (invariant 5). So the crash is reported as a detach
 * in its own right, exactly as the binding rules require.
 */
function subscribeRenderProcessGone(
  listener: (webContentsId: number) => void,
): () => void {
  const handler = (_event: unknown, contents: { id: number }): void => {
    listener(contents.id);
  };
  app.on("render-process-gone", handler);
  return () => {
    app.off("render-process-gone", handler);
  };
}

export function registerSelectionAuthorityIpc(bridge: RunnerIpcBridge): void {
  const identity = new DesktopAuthorityIdentitySource(bridge.authSession);
  const fleet = new DesktopHostFleetSource({
    authnBaseUrl: bridge.options.authnBaseUrl,
    identity,
    authSession: bridge.authSession,
    host: bridge.options.host,
    listRegisteredHosts: fetchRegisteredHostsUnpinned,
    // Every window hears the rows this port just fetched, so the app makes ONE
    // registry request per tick instead of one per window (P4.1/F22).
    publishRegistryResponse: createRegisteredHostsPublisher(bridge),
    now: () => Date.now(),
    log: authorityLog,
    reportListActivity: (counts) => log.info("[list reads]", counts),
  });
  const { hostController } = bridge.options;
  const localOutage = new DesktopLocalHostOutageSignal({
    // The full broadcast awaits disk reads. An ensure can finish first,
    // making a brief disconnect look like a restart until the read returns.
    subscribe: (listener) =>
      hasMutationStatus(hostController)
        ? hostController.onMutationStatus((mutation) => listener({ mutation }))
        : onHostControllerStatusBroadcast(bridge, listener),
    readStatus: () => hostController.getStatus(),
    log: authorityLog,
  });
  const engine = new SelectionAuthorityEngineImpl({
    fleet,
    identity,
    localHostEnsure: createDesktopLocalHostEnsurePort(hostController),
    localOutage,
    clock: systemAuthorityClock,
    newIncarnationId: createIncrementingIncarnationIds(),
    log: authorityLog,
    // The same build fact the preload hands every window as `poolBaseUrl`.
    poolConfigured: config.poolBaseUrl.length > 0,
  });

  bridge.captureDeregistration = (hostId, bearer) =>
    fleet.captureDeregistration(hostId, bearer);
  let observedRemoval = false;
  bridge.disposeFns.push(
    onHostRemovalStateChanged((removed) => {
      observedRemoval = true;
      fleet.setUninstalled(removed);
    }),
  );
  void isHostRemovedByUser().then((removed) => {
    if (!observedRemoval) fleet.setUninstalled(removed);
  });
  bridge.pinHostAbsentFromCompleteFleet = (hostId) =>
    fleetConfirmsHostAbsent(engine.snapshot().fleetMembership, hostId);
  bridge.selectionSnapshot = () => engine.snapshot();
  bridge.joinPendingVerificationFleetRead = (session) =>
    fleet.joinPendingVerificationRead(session);
  registerAttachSeqSync(bridge, engine);
  registerInvokes(bridge, engine);
  registerFleetRefresh(bridge, fleet);
  registerFanOut(bridge, engine, localOutage);
  registerDetachSignals(bridge, engine);
  // The app's one registry cadence. Registered here, beside the fleet source
  // it drives, because that source is what owns the fetch's race rules.
  registerRegisteredHostsBroadcast(bridge, fleet);
  // ...and the reader that can make that cadence unnecessary. The local host
  // already reads the same endpoint on the same interval with its own
  // credential, so while its stream is healthy the poll above steps aside and
  // these rows come from a read nobody paid twice for. Every failure - an
  // older host, a stopped host, a dropped stream - puts the poll straight
  // back, so this is an optimization that cannot become an outage.
  const localHostEndpoint = (): LocalHostEndpoint | null => {
    const snapshot = bridge.options.host.getSnapshot();
    if (snapshot === null || snapshot.websocketUrl === null) return null;
    return {
      hostId: snapshot.hostId,
      websocketUrl: snapshot.websocketUrl,
      version: snapshot.version,
    };
  };
  let inventoryBearer: MutableBearerLease | null = null;
  let legacyInventoryRefresh: {
    readonly generation: number;
    readonly request: Promise<unknown>;
  } | null = null;
  const localInventory = startLocalHostInventorySubscription({
    localHost: localHostEndpoint,
    // The SAME identity source the authority and the fleet port read, so the
    // generation a snapshot is stamped with at open and the one it is fenced
    // against at adoption can never disagree.
    identity: () => {
      const current = identity.current();
      // The local identity can select this machine without cloud verification.
      // The account's inventory stream still requires that verification.
      return {
        userId: bridge.authSession.get().verified ? current.identityKey : null,
        generation: current.generation,
      };
    },
    onAuthChanged: (listener) => {
      bridge.authSession.on("change", listener);
      return () => {
        bridge.authSession.off("change", listener);
      };
    },
    onLocalHostChanged: (listener) => {
      bridge.options.host.on("change", listener);
      return () => {
        bridge.options.host.off("change", listener);
      };
    },
    openStreamClient: createLocalHostInventoryStreamClient({
      hostTokens: bridge.hostTokens,
      localHost: localHostEndpoint,
      appVersion: app.getVersion(),
      bearer: () => {
        // Who is signed in, one lease per account. The stream sends that
        // person's host-only token, and this lease only as `releasedSignOn` allows.
        const snapshot = bridge.authSession.get();
        const token = snapshot.token;
        const userId = snapshot.profile?.userId ?? null;
        if (token === null || userId === null) {
          inventoryBearer = null;
          return null;
        }
        if (
          inventoryBearer === null ||
          inventoryBearer.identity.userId !== userId
        ) {
          inventoryBearer = new MutableBearerLease(token, userId);
        } else {
          inventoryBearer.rotate(token);
        }
        return inventoryBearer;
      },
    }),
    onRows: (read) => {
      void fleet.acceptPushedRows(read);
    },
    onLegacySnapshot: (generation) => {
      if (
        generation !== identity.current().generation ||
        legacyInventoryRefresh?.generation === generation
      )
        return;
      const refresh = fleet.refresh();
      legacyInventoryRefresh = { generation, request: refresh };
      void refresh.finally(() => {
        if (legacyInventoryRefresh?.request === refresh)
          legacyInventoryRefresh = null;
      });
    },
    // A diagnostic of the push's health: the bearer read owns a scope no push
    // carries, so the cadence runs whatever the push is doing.
    onPushActiveChanged: (active) => {
      authorityLog.debug("[local-inventory] push coverage changed", {
        active,
      });
    },
    log: authorityLog,
  });

  // Seed real membership. The engine already read the (empty) startup
  // snapshot; this publishes the account's fleet at a higher revision.
  void fleet.refresh();

  bridge.disposeFns.push(() => {
    localInventory.dispose();
    engine.dispose();
    fleet.dispose();
    localOutage.dispose();
    identity.dispose();
  });
}

function registerAttachSeqSync(
  bridge: RunnerIpcBridge,
  engine: SelectionAuthorityEngineImpl,
): void {
  bridge.handleSync(RunnerHostSync.selectionAttachSeq, (event) => {
    const reporterId = bridge.resolveSenderWindowId(event);
    if (reporterId === null) {
      log.warn("[selection-ipc] attachSeq from unknown window", {});
      // A non-number tells the preload it holds no issued generation; its
      // client then answers `superseded` locally instead of presenting a seq
      // the engine never issued.
      return null;
    }
    return engine.allocateAttachSeq(reporterId);
  });
}

/**
 * The membership edge (P1.2 cold review F6). Deliberately takes no argument
 * and returns the fleet refresh outcome: the renderer is not telling main WHAT changed - it has
 * no authority over membership - only that main's copy is now stale. Main goes
 * and reads the registry itself, publishing one atomic snapshot through the
 * ordinary fleet path, so every existing race rule (generation stamping,
 * revision monotonicity, one-snapshot-one-transaction) applies unchanged.
 *
 * Failures never reach the caller, and the containment lives in
 * `DesktopHostFleetSource.refresh()`, which is TOTAL by contract - deliberately
 * NOT duplicated here.
 *
 * The first fix put a try/catch at this handler, which was correct for this
 * path and wrong as a design: `refresh()` has THREE owners (startup's
 * fire-and-forget call, the identity-change subscription, and this invoke), and
 * wrapping one of them left the other two able to leak an unhandled rejection
 * in main. Containment belongs to whoever owns the promise, once, so the
 * guarantee cannot depend on each caller remembering. A second catch here would
 * now be unreachable, and unreachable defence reads as a live guard to the next
 * person who moves the first one.
 */
function registerFleetRefresh(
  bridge: RunnerIpcBridge,
  fleet: DesktopHostFleetSource,
): void {
  bridge.handleInvoke(
    SelectionAuthorityChannels.invoke.refreshFleet,
    (): Promise<FleetRefreshOutcome> => fleet.refresh(),
  );
}

function registerInvokes(
  bridge: RunnerIpcBridge,
  engine: SelectionAuthorityEngineImpl,
): void {
  bridge.handleInvoke(
    SelectionAuthorityChannels.invoke.attach,
    (event, rawRequest: unknown): SelectionAttachResult => {
      const reporterId = bridge.resolveSenderWindowId(event);
      if (reporterId === null) {
        log.warn("[selection-ipc] attach from unknown window", {});
        return { ok: false, kind: "superseded" };
      }
      // Stage 1 is a pure routing parse. A seq that does not parse cannot be
      // attributed to a generation at all, so the engine is NEVER called and
      // the attempt is state-neutral by construction.
      const attachSeq = parseSelectionAttachSeq(rawRequest);
      if (attachSeq === null) {
        return { ok: false, kind: "malformed-request", claimed: false };
      }
      const request = parseSelectionAttachRequest(rawRequest);
      if (request === null) {
        // Exactly one guarded call: for the latest unconsumed seq this
        // consumes it and retires the previous attachment, terminating the
        // generation - the same seq can never be replayed with a corrected
        // envelope.
        const claimed = engine.refuseMalformedAttach(reporterId, attachSeq);
        return { ok: false, kind: "malformed-request", claimed };
      }
      return engine.attach(reporterId, request);
    },
  );

  bridge.handleInvoke(
    SelectionAuthorityChannels.invoke.reportEvidence,
    (event, incarnationId: unknown, rawReport: unknown): void => {
      const reporterId = bridge.resolveSenderWindowId(event);
      if (reporterId === null || typeof incarnationId !== "string") return;
      const report = parseSelectionEvidenceReport(rawReport);
      if (report === null) {
        // Dropped with a debug log, never an error: a report from a
        // same-major peer that added a member must not fail the invoke.
        log.debug("[selection-ipc] unparseable evidence dropped", {
          reporterId,
        });
        return;
      }
      engine.ingestEvidence(reporterId, incarnationId, report);
    },
  );
}

// Use the existing lease publication. A changed remote row must not
// trigger a walk over every window's accepted sessions.
function localLeaseLog(
  engine: SelectionAuthorityEngineImpl,
  outage: DesktopLocalHostOutageSignal,
) {
  let previous: HostLeaseSnapshot | undefined;
  let failures = 0;
  let readySuppressed = 0;
  // Capture only scalar fields during delivery. The sink runs after the engine drains.
  const pending: { message: string; fields: SafeLogFields }[] = [];
  const lease = { lines: 0, suppressed: 0 };
  const clear = { lines: 0, suppressed: 0 };
  let timer: NodeJS.Timeout | undefined;
  function guard(action: () => void) {
    try {
      action();
    } catch {
      failures++;
      startWindow();
    }
  }
  function startWindow() {
    timer ??= setTimeout(finishWindow, 60000);
  }
  function flushLocalLeaseLines() {
    for (let line = pending.shift(); line; line = pending.shift()) {
      const { message, fields } = line;
      try {
        log.info(message, fields);
      } catch {
        failures++;
      }
    }
  }
  function finishWindow() {
    if (timer !== undefined) clearTimeout(timer);
    flushLocalLeaseLines();
    timer = undefined;
    // Each summary is best effort, including during disposal.
    function summary(message: string, counter: typeof lease) {
      if (!counter.suppressed) return;
      try {
        log.info(message, {
          capturedAtMs: Date.now(),
          busy: outage.inExpectedOutage(),
          suppressed: counter.suppressed,
          ...(counter === lease ? { readySuppressed } : {}),
        });
      } catch {
        failures++;
      }
    }
    summary("[selection-authority] local lease suppressed", lease);
    summary("[selection-authority] local mutation cleared suppressed", clear);
    if (failures) {
      try {
        log.info("[selection-authority] local lease log failed", {
          capturedAtMs: Date.now(),
          busy: outage.inExpectedOutage(),
          failures,
        });
      } catch {
        // Even the failure summary must not escape a timer or disposal.
      }
    }
    failures = 0;
    readySuppressed = 0;
    lease.lines = clear.lines = 0;
    lease.suppressed = clear.suppressed = 0;
  }
  function capture(message: string, counter: typeof lease) {
    startWindow();
    if (++counter.lines > 12) {
      counter.suppressed++;
      if (counter === lease && previous?.status === "ready") readySuppressed++;
      return;
    }
    const now = Date.now();
    const rpcCounts = { rpc: 0, legacy: 0, mux: 0, other: 0 };
    const { row, revision, counted } = engine.visitLocalSessions(
      counter === clear ? "clear" : "lease",
      (id, kind) => {
        if (kind !== "local-ws") rpcCounts.other++;
        else if (id.startsWith("local-ws:")) rpcCounts.rpc++;
        else if (id.startsWith("local-stream:")) rpcCounts.legacy++;
        else if (id.startsWith("remote-")) rpcCounts.mux++;
        else rpcCounts.other++;
      },
    );
    const busy = outage.inExpectedOutage();
    const start = Date.parse(outage.mutationStarted ?? "");
    const end = busy ? now : outage.lastClear;
    pending.push({
      message,
      fields: {
        capturedAtMs: now,
        emittedRevision: row ? (revision ?? "unknown") : "unknown",
        busy,
        lease: row?.status ?? "unknown",
        ready: row ? row.status === "ready" : "unknown",
        live: counted
          ? rpcCounts.rpc + rpcCounts.legacy + rpcCounts.mux + rpcCounts.other
          : "unknown",
        ...(counted
          ? rpcCounts
          : {
              rpc: "unknown",
              legacy: "unknown",
              mux: "unknown",
              other: "unknown",
            }),
        mutation: outage.mutationKind ?? "unknown",
        busyMs:
          end !== undefined && Number.isFinite(start)
            ? Math.max(0, end - start)
            : "unknown",
        sinceClearMs:
          outage.lastClear === undefined
            ? "unknown"
            : Math.max(0, now - outage.lastClear),
      },
    });
    if (pending.length === 1) queueMicrotask(flushLocalLeaseLines);
  }
  guard(() => {
    previous = engine.emittedLocalLease;
  });
  outage.afterClear = () =>
    guard(() => capture("[selection-authority] local mutation cleared", clear));
  return {
    batch() {
      guard(() => {
        const local = engine.emittedLocalLease;
        if (
          local === previous ||
          (local && previous && leaseEquals(local, previous))
        )
          return;
        previous = local;
        capture("[selection-authority] local lease", lease);
      });
    },
    dispose() {
      outage.afterClear = undefined;
      finishWindow();
    },
  };
}

function registerFanOut(
  bridge: RunnerIpcBridge,
  engine: SelectionAuthorityEngineImpl,
  outage: DesktopLocalHostOutageSignal,
): void {
  const diagnostic = localLeaseLog(engine, outage);
  const subscriptions = [
    engine.onSelectionChanged((event) => {
      bridge.fanOut(SelectionAuthorityChannels.event.selectionChanged, event);
    }),
    engine.onLeasesChanged((event) => {
      bridge.fanOut(SelectionAuthorityChannels.event.leasesChanged, event);
      diagnostic.batch();
    }),
    engine.onReattachRequired((event) => {
      bridge.fanOut(SelectionAuthorityChannels.event.reattachRequired, event);
    }),
  ];
  bridge.disposeFns.push(() => {
    for (const subscription of subscriptions) {
      subscription.dispose();
    }
    diagnostic.dispose();
  });
}

/**
 * Hard-teardown detach. Soft replacement (reload, navigation, HMR re-mount)
 * is covered by the attach claim itself, so only destruction and crashes are
 * reported here.
 */
function registerDetachSignals(
  bridge: RunnerIpcBridge,
  engine: SelectionAuthorityEngineImpl,
): void {
  let liveWindowIds = new Set(
    bridge.windowRegistry.records().map((record) => record.windowId),
  );
  const onRegistryChange = (): void => {
    const nextLiveWindowIds = new Set(
      bridge.windowRegistry.records().map((record) => record.windowId),
    );
    for (const windowId of liveWindowIds) {
      if (!nextLiveWindowIds.has(windowId)) {
        engine.reporterDetached(windowId);
      }
    }
    liveWindowIds = nextLiveWindowIds;
  };
  bridge.windowRegistry.on("change", onRegistryChange);

  const unsubscribeRenderProcessGone = subscribeRenderProcessGone(
    (webContentsId) => {
      const record =
        bridge.windowRegistry.getRecordByWebContentsId(webContentsId);
      if (record === null) return;
      engine.reporterDetached(record.windowId);
    },
  );

  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", onRegistryChange);
    unsubscribeRenderProcessGone();
  });
}
