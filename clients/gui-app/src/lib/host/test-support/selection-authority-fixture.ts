import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostFleetEntry,
  type LocalHostEnsurePort,
  type LocalHostOutageSignal,
  type LiveSessionAnnouncement,
  type SelectionAuthoritySnapshot,
  type SelectionEvidenceReport,
  type SelectionIncompatibility,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  FAILOVER_CANDIDATE_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

// The browser fixtures run in a fresh page per test, outside Vitest.
const onTestFinished =
  import.meta.env.MODE === "test"
    ? (await import("vitest")).onTestFinished
    : (finish: () => void) =>
        window.addEventListener("pagehide", finish, { once: true });

interface SelectionAuthorityFixtureOptions {
  readonly hosts: ReadonlyArray<HostFleetEntry>;
  readonly accountId?: string;
  readonly localHostId?: string | null;
  readonly readyComputers?: ReadonlyArray<string>;
  readonly authenticatedSessions?: boolean;
  readonly pool?: "ready" | "offline" | "disabled";
  readonly discovery?: "answered" | "pending";
  /** Replaces the default port, whose ensure fails at once. */
  readonly localHostEnsure?: LocalHostEnsurePort;
  /** Replaces the default signal, which reports no expected outage. */
  readonly localHostOutage?: LocalHostOutageSignal;
}

export interface SelectionAuthorityFixture {
  readonly snapshot: () => SelectionAuthoritySnapshot;
  readonly fleetComputers: () => ReadonlyArray<HostFleetEntry>;
  readonly hasLiveTransport: (hostId: string) => boolean;
  readonly publishFleet: (
    hosts: ReadonlyArray<HostFleetEntry>,
    localHostId: string | null,
  ) => SelectionAuthoritySnapshot;
  readonly publishRegistry: (
    registryHostIds: readonly string[] | null,
  ) => SelectionAuthoritySnapshot;
  readonly omitFleetBeforeSelection: () => void;
  readonly reattach: (
    delivery: "selection-first" | "detached" | "settled",
    observe: () => void,
  ) => void;
  readonly openPool: () => SelectionAuthoritySnapshot;
  readonly connectOtherWindowFirst: (hostId: string) => void;
  readonly connectComputer: (hostId: string) => SelectionAuthoritySnapshot;
  readonly loseSession: (hostId: string) => SelectionAuthoritySnapshot;
  readonly succeedDial: (hostId: string) => SelectionAuthoritySnapshot;
  readonly reportAbsent: (hostId: string) => SelectionAuthoritySnapshot;
  readonly failUpgrade: (hostId: string) => SelectionAuthoritySnapshot;
  readonly refuseDial: (hostId: string) => SelectionAuthoritySnapshot;
  readonly reportIncompatible: (
    hostId: string,
    incompatibility: SelectionIncompatibility,
  ) => SelectionAuthoritySnapshot;
  readonly stopComputer: (
    hostId: string,
    delivery: "snapshot" | "selection-first",
  ) => SelectionAuthoritySnapshot;
  readonly expectRestart: (hostId: string) => SelectionAuthoritySnapshot;
  readonly goCold: (hostId: string) => SelectionAuthoritySnapshot;
  readonly advance: (ms: number) => SelectionAuthoritySnapshot;
  readonly finishReturnDamping: () => SelectionAuthoritySnapshot;
}

function requireComputerId(hostId: string): void {
  if (hostId === POOL_HOST_ID) {
    throw new Error("The reserved pool id is a serving peer, never a computer");
  }
}

function validateFleet(
  hosts: ReadonlyArray<HostFleetEntry>,
  localHostId: string | null,
): void {
  if (localHostId !== null) requireComputerId(localHostId);
  for (const host of hosts) requireComputerId(host.hostId);
}

let activeFixture: symbol | null = null;

export function hasActiveTestSelectionAuthority(): boolean {
  return activeFixture !== null;
}

export function publishTestSelectionAuthority(
  engine: TestAuthority["engine"],
): SelectionAuthoritySnapshot {
  return deliverSelection(engine.snapshot(), "snapshot");
}

function deliverSelection(
  snapshot: SelectionAuthoritySnapshot,
  delivery: "snapshot" | "selection-first" | "settled" | "detached",
): SelectionAuthoritySnapshot {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: delivery !== "detached",
    ...(delivery === "settled" ? { settledAttachment: Symbol() } : {}),
    targetHostId: snapshot.targetHostId,
    effectiveHostId: snapshot.effectiveHostId,
    servingPeer: snapshot.servingPeer,
    noPeerPresentation: snapshot.noPeerPresentation,
    // During reattachment the selection change can reach a fresh kernel
    // before it receives its first leases event.
    leases: delivery === "selection-first" ? [] : snapshot.leases,
    ...(snapshot.departedHostIds === undefined
      ? {}
      : { departedHostIds: snapshot.departedHostIds }),
    ...(snapshot.fleetMembership === undefined
      ? {}
      : { fleetMembership: snapshot.fleetMembership }),
    ...(snapshot.returnWatchHostIds === undefined
      ? {}
      : { returnWatchHostIds: snapshot.returnWatchHostIds }),
    ...(snapshot.editorRecoveries === undefined
      ? {}
      : { editorRecoveries: snapshot.editorRecoveries }),
    selectionRevision: snapshot.revision,
  });
  return snapshot;
}

/** Publishes only the engine's own snapshots. The caller supplies evidence and time. */
export function mountTestSelectionAuthority(
  options: SelectionAuthorityFixtureOptions,
): SelectionAuthorityFixture {
  const localHostId = options.localHostId ?? null;
  validateFleet(options.hosts, localHostId);
  if (
    options.discovery === "pending" &&
    (options.hosts.length > 0 || localHostId !== null)
  ) {
    throw new Error(
      "Pending discovery requires an empty fleet and no local host",
    );
  }
  for (const hostId of options.readyComputers ?? []) requireComputerId(hostId);

  const clock = createFakeAuthorityClock(0);
  const pool = options.pool ?? "ready";
  const authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId,
      hosts: options.hosts,
    },
    initialIdentityKey: options.accountId ?? "selection-fixture",
    clock,
    poolConfigured: pool !== "disabled",
    ...(options.localHostEnsure === undefined
      ? {}
      : { localHostEnsure: options.localHostEnsure }),
    ...(options.localHostOutage === undefined
      ? {}
      : { localHostOutage: options.localHostOutage }),
  });
  const { engine, fleet } = authority;
  if (options.discovery !== "pending") {
    fleet.publish(0, localHostId, options.hosts);
  }
  const sessions = new Map<string, LiveSessionAnnouncement>();
  let sequence = 0;
  function announcement(hostId: string): LiveSessionAnnouncement {
    const entry = fleet.snapshot().hosts.find((host) => host.hostId === hostId);
    if (hostId !== POOL_HOST_ID && entry === undefined) {
      throw new Error(`Session for unlisted computer ${hostId}`);
    }
    const computerTransport =
      entry?.kind === "local" ? "local-ws" : "remote-relay";
    return {
      hostId,
      sessionId: `selection-session-${++sequence}`,
      transportKind:
        hostId === POOL_HOST_ID ? "pool-direct" : computerTransport,
      ...(options.authenticatedSessions && hostId !== POOL_HOST_ID
        ? { hostInstanceId: null }
        : {}),
    };
  }
  function newSession(hostId: string): LiveSessionAnnouncement {
    const session = announcement(hostId);
    sessions.set(hostId, session);
    return session;
  }
  const initialSessions = (options.readyComputers ?? []).map(newSession);
  if (pool === "ready") initialSessions.push(newSession(POOL_HOST_ID));
  const reporter = "selection-fixture-window";
  const attach = engine.attach(reporter, {
    attachSeq: engine.allocateAttachSeq(reporter),
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: initialSessions,
  });
  if (!attach.ok)
    throw new Error("Selection authority fixture failed to attach");
  const { incarnationId } = attach;
  const fixture = Symbol();
  activeFixture = fixture;
  onTestFinished(() => {
    authority.dispose();
    if (activeFixture === fixture) {
      activeFixture = null;
      useSelectionAuthorityStore.getState().reset();
    }
  });

  function publish(): SelectionAuthoritySnapshot {
    return publishTestSelectionAuthority(engine);
  }

  function ingest(report: SelectionEvidenceReport): void {
    engine.ingestEvidence(reporter, incarnationId, report);
  }

  function connect(hostId: string): SelectionAuthoritySnapshot {
    if (!sessions.has(hostId)) {
      ingest({
        ...newSession(hostId),
        kind: "session",
        transition: "established",
        at: clock.now(),
      });
    }
    return publish();
  }

  function lose(hostId: string): void {
    const session = sessions.get(hostId);
    if (session === undefined) return;
    sessions.delete(hostId);
    ingest({
      ...session,
      kind: "session",
      transition: "lost",
      at: clock.now(),
    });
  }

  function reportDial(
    hostId: string,
    outcome: "success" | "confirmed-refusal" | "blocked",
  ): void {
    const entry = fleet.snapshot().hosts.find((host) => host.hostId === hostId);
    if (entry === undefined)
      throw new Error(`Dial for unlisted computer ${hostId}`);
    ingest({
      kind: "dial",
      hostId,
      attemptId: `selection-dial-${++sequence}`,
      outcome: outcome === "blocked" ? "confirmed-refusal" : outcome,
      ...(outcome === "blocked" ? { beforeRelayOpen: true as const } : {}),
      absentParkId: null,
      transportKind: entry.kind === "local" ? "local-ws" : "remote-relay",
      at: clock.now(),
    });
  }

  function advance(ms: number): SelectionAuthoritySnapshot {
    clock.advance(ms);
    return publish();
  }

  publish();
  return {
    snapshot: () => engine.snapshot(),
    fleetComputers: () => fleet.snapshot().hosts,
    hasLiveTransport: (hostId) => sessions.has(hostId),
    publishFleet: (hosts, localHostId) => {
      validateFleet(hosts, localHostId);
      fleet.publish(0, localHostId, hosts);
      for (const hostId of sessions.keys()) {
        if (
          hostId !== POOL_HOST_ID &&
          !hosts.some((host) => host.hostId === hostId)
        ) {
          lose(hostId);
        }
      }
      return publish();
    },
    // Deliver the complete membership slice before the matching selection
    // and lease change. Keep the session and its old lease for this event.
    omitFleetBeforeSelection: () => {
      const previous = engine.snapshot();
      const empty = createTestAuthority({
        initialIdentityKey: options.accountId ?? "selection-fixture",
        initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
        clock: createFakeAuthorityClock(0),
      });
      empty.fleet.publishRegistry(0, null, [], []);
      const { fleetMembership } = empty.engine.snapshot();
      empty.dispose();
      if (!fleetMembership?.complete)
        throw new Error("Expected complete membership");
      deliverSelection({ ...previous, fleetMembership }, "snapshot");
    },
    reattach: (delivery, observe) => {
      deliverSelection(engine.snapshot(), delivery);
      observe();
      publish();
    },
    publishRegistry: (registryHostIds) => {
      const { localHostId, hosts } = fleet.snapshot();
      fleet.publishRegistry(0, localHostId, hosts, registryHostIds);
      return publish();
    },
    openPool: () => {
      if (pool === "disabled") throw new Error("The pool is not configured");
      return connect(POOL_HOST_ID);
    },
    connectOtherWindowFirst: (hostId) => {
      requireComputerId(hostId);
      const { leases } = useSelectionAuthorityStore.getState();
      const other = "other-window";
      const attached = engine.attach(other, {
        attachSeq: engine.allocateAttachSeq(other),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [announcement(hostId)],
      });
      if (!attached.ok) throw new Error("Could not attach the second window");
      // The selection event precedes the new leases over desktop IPC.
      deliverSelection({ ...engine.snapshot(), leases }, "snapshot");
    },
    connectComputer: (hostId) => {
      requireComputerId(hostId);
      return connect(hostId);
    },
    loseSession: (hostId) => {
      requireComputerId(hostId);
      lose(hostId);
      return publish();
    },
    reportAbsent: (hostId) => {
      requireComputerId(hostId);
      ingest({
        kind: "dial",
        hostId,
        attemptId: `selection-dial-${++sequence}`,
        outcome: "confirmed-refusal",
        absentParkId: "relay-park",
        transportKind: "remote-relay",
        at: clock.now(),
      });
      return publish();
    },
    failUpgrade: (hostId) => {
      reportDial(hostId, "blocked");
      return publish();
    },
    refuseDial: (hostId) => {
      requireComputerId(hostId);
      reportDial(hostId, "confirmed-refusal");
      return publish();
    },
    succeedDial: (hostId) => {
      requireComputerId(hostId);
      reportDial(hostId, "success");
      return publish();
    },
    reportIncompatible: (hostId, incompatibility) => {
      requireComputerId(hostId);
      ingest({
        kind: "compat",
        hostId,
        probedOnSessionId: sessions.get(hostId)?.sessionId ?? null,
        hostVersion: incompatibility.hostVersion,
        verdict: "incompatible",
        incompatibility,
        at: clock.now(),
      });
      return publish();
    },
    stopComputer: (hostId, delivery) => {
      requireComputerId(hostId);
      ingest({
        kind: "final-stop",
        hostId,
        hostInstanceId: "stopped-computer",
        at: clock.now(),
      });
      lose(hostId);
      return deliverSelection(engine.snapshot(), delivery);
    },
    expectRestart: (hostId) => {
      requireComputerId(hostId);
      ingest({
        kind: "restart-intent",
        hostId,
        tombstoneId: `selection-restart-${++sequence}`,
        expiresAt: null,
        at: clock.now(),
      });
      return publish();
    },
    goCold: (hostId) => {
      requireComputerId(hostId);
      lose(hostId);
      for (
        let attempt = 0;
        attempt < CONFIRMED_DEATH_REFUSAL_STREAK;
        attempt += 1
      ) {
        reportDial(hostId, "confirmed-refusal");
      }
      return publish();
    },
    advance,
    finishReturnDamping: () => advance(FAILOVER_CANDIDATE_STABILITY_MS),
  };
}

/** A local computer has just returned and the pool still serves during damping. */
export function mountTestSelectionAuthorityDuringLocalReturn(
  localHostId: string,
): SelectionAuthorityFixture {
  const previousComputer = {
    hostId: "previous-computer",
    kind: "remote",
    teamOwned: false,
    route: "relay" as const,
  } as const;
  const authority = mountTestSelectionAuthority({
    hosts: [previousComputer],
    readyComputers: [previousComputer.hostId],
  });
  authority.goCold(previousComputer.hostId);
  authority.publishFleet(
    [
      {
        hostId: localHostId,
        kind: "local",
        teamOwned: false,
        route: "relay" as const,
      },
      previousComputer,
    ],
    localHostId,
  );
  authority.connectComputer(localHostId);
  return authority;
}
