/**
 * A lane write's request can wait in the host coordinator or between transport
 * retries after main's last check. Its standing is read again as it leaves:
 * over a real record port on a real index session, the real overlay, and a
 * real HostClient with its own coordinator.
 */
import "@vitest/web-worker";
import { ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS } from "@/lib/artifacts/artifact-delete-replay";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { resetHostConnectionRegistry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetNegotiatedStreamVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { RemoteHostMessenger } from "@traycer-clients/shared/host-transport/remote/remote-host-messenger";
import {
  emptyStreamRegistry,
  FakeRelayHost,
} from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { NoiseChannel } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  MuxFrameType,
  SESSION_CAPABILITY_RESUME,
} from "@traycer/protocol/host-transport/mux";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  ROOT_LEVEL,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  FakeEpicIndexLaneSession,
  FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  COMMAND_AUTO_RETRY_WINDOW_MS,
  createCommandQueue,
  type CommandRecord,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { UNARY_CAPABILITY_IDEMPOTENCY_KEY } from "@traycer/protocol/framework/ws-protocol";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { presentEpicWriteCommand } from "@/lib/epic-write-command-copy";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createEpicSessionHandle } from "@/lib/registries/epic-session-handle-factory";
import {
  assertTestFixture,
  FakePoolEndpoint,
  realPoolMessengerStack,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { createLaneWriteOverlay } from "../lane-write-overlay";
import type { OpenEpicStoreHandle } from "../store";
import {
  classifyEpicWriteCommandFailure,
  isLaneWriteIntent,
  LaneWriteHeldError,
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
  UNCONFIRMED_WRITE_EXPIRY,
  type LaneWriteAdmission,
  type LaneWriteIntent,
  type LaneWriteStanding,
} from "../runtime/epic-write-command";
import { dispatchEpicWriteCommand } from "../runtime/epic-write-command-dispatch";
import {
  RECORDS,
  openOn,
  stateSnapshot,
  statusSnapshot,
} from "../runtime/worker/__tests__/records-worker-rig";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createInProcessEpicRuntimeWorker,
  type InProcessEpicRuntimeWorker,
} from "../test-support/in-process-epic-runtime-worker";
import {
  createLaneSessionDriver,
  servePagedTask,
  type LaneSessionDriver,
} from "../test-support/lane-session-fixture";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";
import {
  COMMITTED_AT_SEAM,
  openLaneSeam,
  type LaneSeam,
} from "./lane-seam-rig";

const ARTIFACT = "doc-1";
const OTHER_ARTIFACT = "doc-2";
const DEST = "folder-dest";
const GRAND = "folder-grand";
const EPIC = "epic-lane-writes";
const HOST_ID = "computer-1";
const COMMAND = "command-1";
const BLOCKER = "blocker";

const HOST_ENTRY = {
  hostId: HOST_ID,
  label: HOST_ID,
  kind: "local",
  websocketUrl: "ws://127.0.0.1:0",
  version: "1.5.0",
  transportDialability: "dialable",
} as const;

const disposals: (() => void)[] = [];

afterEach(() => {
  for (const dispose of disposals.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});

/** Records the app already shows: every artifact's pin held and answered. */
function openRecords(entries: readonly FakeIndexEntry[]): LaneRecords {
  const records = openUnpinnedRecords(entries);
  for (const entry of entries) records.pin(entry.artifact.id);
  return records;
}

function openUnpinnedRecords(entries: readonly FakeIndexEntry[]): LaneRecords {
  const records = openLaneRecords(entries);
  disposals.push(() => records.dispose());
  return records;
}

interface HeldHost {
  readonly messenger: MockHostMessenger<typeof hostRpcRegistry>;
  readonly release: () => void;
}

/** A host whose first write stays unanswered until `release`. */
function openMessenger(): HeldHost {
  const blocked: { release: () => void } = { release: () => undefined };
  let first = true;
  const answer = ():
    | Promise<{ updated: true; committedSeq: null }>
    | { updated: true; committedSeq: null } => {
    if (!first) return { updated: true, committedSeq: null };
    first = false;
    return new Promise((resolve) => {
      blocked.release = () => resolve({ updated: true, committedSeq: null });
    });
  };
  let requests = 0;
  const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${String((requests += 1))}`,
    handlers: {
      "epic.renameArtifact": answer,
      "epic.reparentArtifact": answer,
      "epic.updateArtifactStatus": answer,
    },
  });
  return { messenger, release: () => blocked.release() };
}

function openRequester(messenger: IHostMessenger<typeof hostRpcRegistry>) {
  const queryClient = new QueryClient();
  const spine = new HostClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === HOST_ID ? HOST_ENTRY : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "lane-write-token",
      identity: {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        username: "owner",
        providerHandle: null,
      },
    }),
  );
  disposals.push(() => {
    spine.dispose();
    queryClient.clear();
  });
  return spine.createRequester(HOST_ENTRY);
}

interface AdmittedWrite {
  readonly lane: LaneWriteAdmission;
  readonly intent: LaneWriteIntent;
  readonly standing: () => LaneWriteStanding;
  /** The transport took the write's first attempt. */
  readonly handedOff: () => void;
}

/** Main's overlay over the records, under a record mode the case moves. */
function openOverlay(records: LaneRecords) {
  const mode: { current: { authorityEpoch: string; cycle: number } | null } = {
    current: { authorityEpoch: records.authority(), cycle: 1 },
  };
  const overlay = createLaneWriteOverlay({
    records: records.port,
    scheduler: records.scheduler,
    publish: () => undefined,
    scope: () => mode.current,
    observe: () => undefined,
  });
  disposals.push(() => overlay.dispose());
  /** Begins and stamps the write, as the queue admits it. */
  const admit = (intent: LaneWriteIntent): AdmittedWrite => {
    const start = overlay.begin(intent);
    if (start === null) throw new Error("the overlay refused the write");
    start.stamp(COMMAND);
    records.settle();
    const fieldValues = start.baseline === null ? null : [start.baseline.value];
    const lane: LaneWriteAdmission = {
      pair: "state2Index1",
      authorityEpoch: records.authority(),
      baseline: start.baseline,
      identity: start.identity,
      destinationChain: start.destinationChain,
    };
    return {
      lane,
      intent: { ...intent, lane },
      standing: () => overlay.standing(COMMAND, intent, lane, fieldValues),
      handedOff: () => overlay.handedOff(COMMAND, 1, intent, lane),
    };
  };
  return { mode, overlay, admit };
}

const RENAME = {
  kind: "rename-artifact",
  artifactId: ARTIFACT,
  title: "New",
} satisfies LaneWriteIntent;
const STATUS_CHANGE: LaneWriteIntent = {
  kind: "update-artifact-status",
  artifactId: ARTIFACT,
  artifactType: "ticket",
  status: 2,
};
const MOVE: LaneWriteIntent = {
  kind: "reparent-artifact",
  artifactId: ARTIFACT,
  parentId: DEST,
};

function entriesFor(intent: LaneWriteIntent): FakeIndexEntry[] {
  const kind = intent.kind === "update-artifact-status" ? "ticket" : "spec";
  return [
    entryOf(ARTIFACT, { title: "base", kind }),
    entryOf(GRAND, {}),
    entryOf(DEST, { parentId: GRAND }),
  ];
}

/** Sends the write's own request with another key, so the write queues behind it. */
function sendBlocker(
  requester: HostClient<typeof hostRpcRegistry>,
  intent: LaneWriteIntent,
): Promise<unknown> {
  switch (intent.kind) {
    case "rename-artifact":
      return requester.requestWithIdempotencyKey(
        "epic.renameArtifact",
        { epicId: EPIC, artifactId: intent.artifactId, title: intent.title },
        BLOCKER,
      );
    case "update-artifact-status":
      return requester.requestWithIdempotencyKey(
        "epic.updateArtifactStatus",
        {
          epicId: EPIC,
          artifactId: intent.artifactId,
          artifactType: intent.artifactType,
          status: intent.status,
        },
        BLOCKER,
      );
    case "reparent-artifact":
      return requester.requestWithIdempotencyKey(
        "epic.reparentArtifact",
        {
          epicId: EPIC,
          artifactId: intent.artifactId,
          newParentId: intent.parentId,
        },
        BLOCKER,
      );
  }
}

/** How the queue would read the send's end: `null` for a send that succeeded. */
function outcomeOf(send: Promise<unknown>) {
  return send.then(() => null, classifyEpicWriteCommandFailure);
}

function dispatch(
  requester: HostClient<typeof hostRpcRegistry>,
  write: AdmittedWrite,
) {
  return outcomeOf(
    dispatchEpicWriteCommand(
      {
        epicId: EPIC,
        requester: () => requester,
        owner: AUTHENTICATED_USER_FIXTURE_ID,
        lane: { standing: write.standing, handedOff: write.handedOff },
      },
      COMMAND,
      write.intent,
    ),
  );
}

/** The write admitted and waiting in the coordinator behind an identical one. */
function queueBehindBlocker(intent: LaneWriteIntent) {
  return queueOver(openRecords(entriesFor(intent)), intent);
}

/** As {@link queueBehindBlocker}, over records whose pins are already held. */
function queueOver(records: LaneRecords, intent: LaneWriteIntent) {
  const host = openMessenger();
  const requester = openRequester(host.messenger);
  const overlay = openOverlay(records);
  const write = overlay.admit(intent);
  expect(write.standing()).toBe("send");
  const blocker = sendBlocker(requester, intent);
  const outcome = dispatch(requester, write);
  expect(host.messenger.calls).toHaveLength(1);
  return {
    records,
    write,
    mode: overlay.mode,
    overlay: overlay.overlay,
    calls: host.messenger.calls,
    /** Answers the blocker and waits for the write's own end. */
    release: async () => {
      host.release();
      await blocker;
      return outcome;
    },
  };
}

/** Records over a port whose index session the case can withdraw, pins held. */
function openWithdrawableRecords(entries: readonly FakeIndexEntry[]) {
  const records = openUnpinnedRecords(entries);
  let serving: ArtifactIndexSession | null = records.session;
  const watchers = new Set<() => void>();
  const port = createArtifactRecordPort({
    readsThroughLane: () => true,
    session: () => serving,
    subscribe: (watcher) => {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
  });
  for (const entry of entries) disposals.push(port.hold(entry.artifact.id));
  records.settle();
  const serve = (session: ArtifactIndexSession | null): void => {
    serving = session;
    for (const watcher of [...watchers]) watcher();
    records.settle();
  };
  return {
    records: { ...records, port },
    withdraw: () => serve(null),
    giveBack: () => serve(records.session),
  };
}

/** A rename waiting over a port whose index session the case can withdraw. */
function queueOverWithdrawableSession() {
  const { records, withdraw, giveBack } = openWithdrawableRecords(
    entriesFor(RENAME),
  );
  return { ...queueOver(records, RENAME), withdraw, giveBack };
}

function keysOf(
  calls: MockHostMessenger<typeof hostRpcRegistry>["calls"],
): (string | null)[] {
  return calls.map((call) => call.idempotencyKey);
}

const HELD = { kind: "queued", boundedRetry: false, retryAfterMs: 500 };
const ABANDONED = { kind: "rejected", resolution: { kind: "abandoned" } };

describe("a lane write sealing on a remote relay", () => {
  it.each([
    ["rename", RENAME, "epic.renameArtifact"],
    ["status change", STATUS_CHANGE, "epic.updateArtifactStatus"],
    ["move", MOVE, "epic.reparentArtifact"],
  ] as const)(
    "holds a %s until index confirmation returns",
    async (_, intent, method) => {
      const relay = new FakeRelayHost();
      const contracts = splitConnectionManifest(
        hostRpcRegistry,
        RELEASED_FLOOR_METHOD_NAMES,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.floorRpcManifest = contracts.manifest;
      relay.optionalRpcManifest = contracts.optionalManifest;
      relay.openAckCapabilities = [
        SESSION_CAPABILITY_RESUME,
        UNARY_CAPABILITY_IDEMPOTENCY_KEY,
      ];
      relay.unaryResult = { updated: true, committedSeq: null };
      let nextId = 0;
      const session = new RemoteSession({
        hostId: HOST_ID,
        attachBaseUrl: "wss://relay.test/attach",
        hostStaticPublicKey: relay.hostStaticPublicKey,
        hostStaticPqPublicKey: null,
        grantProvider: () =>
          Promise.resolve({
            kind: "ok",
            grant: { grant: "test-grant", expiresInSeconds: 300 },
          }),
        releasedSignOn: null,
        hostToken: () => "lane-write-token",
        auth: null,
        door: null,
        showsNobodySignedIn: false,
        clock: null,
        rpcRegistry: hostRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory: relay.factory,
        requestId: () => `lane-request-${++nextId}`,
        evidence: NO_TRANSPORT_EVIDENCE,
        clientIdentity: TEST_CLIENT_IDENTITY,
        livenessProbe: null,
      });
      disposals.push(() => {
        session.close();
        resetNegotiatedManifests();
        resetNegotiatedStreamVersions();
      });
      const ready = Promise.withResolvers<void>();
      const stop = session.subscribeHostAttached(ready.resolve);
      try {
        session.start();
        await ready.promise;
      } finally {
        stop();
      }

      const records = openRecords(entriesFor(intent));
      const write = openOverlay(records).admit(intent);
      const requester = openRequester(
        new RemoteHostMessenger<
          typeof hostRpcRegistry,
          typeof emptyStreamRegistry
        >(session),
      );
      const gate = Promise.withResolvers<void>();
      const sealing = Promise.withResolvers<void>();
      const encrypt = Object.getOwnPropertyDescriptor(
        NoiseChannel.prototype,
        "encrypt",
      )?.value as NoiseChannel["encrypt"] | undefined;
      assertTestFixture(encrypt, "expected the original seal");
      const seal = vi.spyOn(NoiseChannel.prototype, "encrypt");
      let holdFirstRequest = true;
      seal.mockImplementation(async function (this: NoiseChannel, frame) {
        if (holdFirstRequest && frame[1] === MuxFrameType.REQUEST) {
          holdFirstRequest = false;
          sealing.resolve();
          await gate.promise;
        }
        return encrypt.call(this, frame);
      });
      const first = dispatch(requester, write);
      try {
        await sealing.promise;
        records.lane.setIndexConfirmed(false);
        records.settle();
        expect(write.standing()).toBe("hold");
      } finally {
        gate.resolve();
      }
      expect(await first).toMatchObject(HELD);
      expect(relay.unaryRequests).toHaveLength(0);

      records.lane.setIndexConfirmed(true);
      records.settle();
      expect(write.standing()).toBe("send");
      expect(await dispatch(requester, write)).toBeNull();
      expect(relay.unaryRequests).toEqual([
        expect.objectContaining({ method, idempotencyKey: COMMAND }),
      ]);
    },
  );
});

describe("a lane write waiting in the host coordinator", () => {
  it.each([
    ["rename", RENAME],
    ["status change", STATUS_CHANGE],
    ["move", MOVE],
  ])("holds a %s unsent once its standing is lost there", async (_, intent) => {
    const queued = queueBehindBlocker(intent);

    queued.records.lane.setIndexConfirmed(false);
    queued.records.settle();

    expect(await queued.release()).toMatchObject(HELD);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("sends it once, keyed by the command, when the standing comes back first", async () => {
    const queued = queueBehindBlocker(RENAME);
    queued.records.lane.setIndexConfirmed(false);
    queued.records.settle();
    expect(queued.write.standing()).toBe("hold");

    queued.records.lane.setIndexConfirmed(true);
    queued.records.settle();

    expect(await queued.release()).toBeNull();
    expect(keysOf(queued.calls)).toEqual([BLOCKER, COMMAND]);
    expect(queued.calls[1]).toMatchObject({ method: "epic.renameArtifact" });
  });

  it.each([
    [
      "another creation time",
      entryOf(ARTIFACT, { title: "base", createdAt: 2 }),
    ],
    ["another kind", entryOf(ARTIFACT, { title: "base", kind: "ticket" })],
  ])(
    "abandons it unsent when the artifact is replaced by one of %s",
    async (_, replacement) => {
      const queued = queueBehindBlocker(RENAME);

      queued.records.lane.upsert([replacement]);
      queued.records.settle();

      expect(await queued.release()).toMatchObject(ABANDONED);
      expect(keysOf(queued.calls)).toEqual([BLOCKER]);
    },
  );

  it("ends a rename superseded, unsent, once its artifact shows a peer's title", async () => {
    const queued = queueBehindBlocker(RENAME);

    queued.records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    queued.records.settle();

    expect(await queued.release()).toMatchObject({
      kind: "rejected",
      resolution: { kind: "superseded" },
    });
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("abandons it unsent when the artifact is deleted", async () => {
    const queued = queueBehindBlocker(RENAME);

    queued.records.lane.remove([markerOf(ARTIFACT)]);
    queued.records.settle();

    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it.each([
    ["rename", RENAME],
    ["status change", STATUS_CHANGE],
    ["move", MOVE],
  ])(
    "abandons a %s unsent once the index holds its artifact's id as no artifact's",
    async (_, intent) => {
      const queued = queueBehindBlocker(intent);

      queued.records.lane.forget([ARTIFACT]);
      queued.records.settle();
      expect(queued.records.port.answerConfirmed(ARTIFACT)).toBe(true);
      expect(queued.records.port.read(ARTIFACT)?.state).toBe("unknown");

      expect(await queued.release()).toMatchObject(ABANDONED);
      expect(keysOf(queued.calls)).toEqual([BLOCKER]);
    },
  );

  it.each([
    [
      "an id the index does not hold",
      (records: LaneRecords) => records.lane.forget([ARTIFACT]),
      "unknown",
    ],
    [
      "a deleted artifact",
      (records: LaneRecords) => records.lane.remove([markerOf(ARTIFACT)]),
      "deleted",
    ],
  ])(
    "abandons a write made on no known artifact unsent once its first answer is %s",
    async (_, change, state) => {
      const records = openUnpinnedRecords(entriesFor(RENAME));
      records.lane.mode = "queued";
      const queued = queueOver(records, RENAME);
      expect(queued.write.lane.identity).toBeNull();

      change(records);
      records.lane.flush();
      records.settle();
      expect(records.port.answerConfirmed(ARTIFACT)).toBe(true);
      expect(records.port.read(ARTIFACT)?.state).toBe(state);

      expect(await queued.release()).toMatchObject(ABANDONED);
      expect(keysOf(queued.calls)).toEqual([BLOCKER]);
    },
  );

  it("holds a write with no answer for its artifact while the index is not confirmed, and sends it once it is", async () => {
    const records = openUnpinnedRecords(entriesFor(RENAME));
    records.lane.mode = "queued";
    const host = openMessenger();
    const requester = openRequester(host.messenger);
    const write = openOverlay(records).admit(RENAME);
    records.lane.setIndexConfirmed(false);
    records.settle();
    expect(records.port.authorityEpoch()).not.toBeNull();
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");
    expect(write.standing()).toBe("hold");

    const blocker = sendBlocker(requester, RENAME);
    const held = dispatch(requester, write);
    host.release();
    await blocker;
    expect(await held).toMatchObject(HELD);
    expect(keysOf(host.messenger.calls)).toEqual([BLOCKER]);

    records.lane.setIndexConfirmed(true);
    records.settle();
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");

    expect(await dispatch(requester, write)).toBeNull();
    expect(keysOf(host.messenger.calls)).toEqual([BLOCKER, COMMAND]);
  });

  it("sends it when the artifact is deleted and restored unchanged", async () => {
    const queued = queueBehindBlocker(RENAME);
    queued.records.lane.remove([markerOf(ARTIFACT)]);
    queued.records.settle();
    expect(queued.write.standing()).toBe("refuse");

    queued.records.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    queued.records.settle();

    expect(await queued.release()).toBeNull();
    expect(keysOf(queued.calls)).toEqual([BLOCKER, COMMAND]);
  });

  it("abandons a move unsent when an ancestor of its destination is replaced", async () => {
    const queued = queueBehindBlocker(MOVE);

    queued.records.lane.upsert([entryOf(GRAND, { createdAt: 2 })]);
    queued.records.settle();

    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("abandons a move unsent when its destination is answered under another parent", async () => {
    const queued = queueBehindBlocker(MOVE);

    queued.records.lane.upsert([entryOf(DEST, { parentId: null })]);
    queued.records.settle();
    expect(queued.records.port.answerConfirmed(DEST)).toBe(true);

    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("sends a move once on the older destination path when the standing is back before the lane's rows", async () => {
    const opened = openUnpinnedRecords([
      entryOf(ARTIFACT, { title: "source" }),
      entryOf(DEST, { title: "Drafts" }),
      entryOf(GRAND, { title: "Published" }),
    ]);
    // As the app's port does, it has no index session while unconfirmed.
    const port = createArtifactRecordPort({
      readsThroughLane: () => true,
      session: () =>
        opened.session.store.getState().indexConfirmed ? opened.session : null,
      subscribe: (watcher) =>
        opened.session.store.subscribe((state, previous) => {
          if (state.indexConfirmed !== previous.indexConfirmed) watcher();
        }),
    });
    const records = { ...opened, port };
    records.lane.mode = "queued";
    records.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    records.settle();
    answerAllButPins(records);
    const queued = queueOver(records, MOVE);
    expect(queued.write.lane.destinationChain).toMatchObject([
      { artifactId: DEST, parentId: null },
    ]);
    records.lane.setIndexConfirmed(false);
    records.settle();
    expect(queued.write.standing()).toBe("hold");

    const laneSession = records.lane.session;
    const deliver = laneSession.deliverAll.bind(laneSession);
    const updates: Parameters<FakeEpicIndexLaneSession["deliver"]>[0][] = [];
    const standingFirst = vi
      .spyOn(laneSession, "deliverAll")
      .mockImplementation((frames) => {
        for (const frame of frames) {
          if (frame.kind === "standing") deliver([frame]);
          else updates.push(frame);
        }
      });
    records.lane.upsert([entryOf(DEST, { title: "Drafts", parentId: GRAND })]);
    records.lane.setIndexConfirmed(true);
    records.settle();
    expect(records.port.read(DEST)?.state).toBe("pending");
    expect(records.port.listedArtifact(DEST)?.parentId).toBeNull();

    expect(await queued.release()).toBeNull();
    expect(keysOf(queued.calls)).toEqual([BLOCKER, COMMAND]);

    standingFirst.mockRestore();
    deliver(updates);
    records.lane.flush();
    records.settle();
    expect(queued.write.standing()).toBe("refuse");
  });

  it("abandons it unsent once the task has moved to another authority with identical rows", async () => {
    const queued = queueBehindBlocker(RENAME);
    queued.records.lane.setIndexConfirmed(false);
    queued.records.settle();
    expect(queued.write.standing()).toBe("hold");

    queued.records.lane.changeAuthorityEpoch("epoch-next");
    queued.mode.current = { authorityEpoch: "epoch-next", cycle: 2 };
    queued.records.lane.setIndexConfirmed(true);
    queued.records.settle();

    expect(queued.records.port.pinnedRow(ARTIFACT)?.artifact).toMatchObject({
      id: ARTIFACT,
      kind: "spec",
      createdAt: 1,
      title: "base",
    });
    expect(queued.records.port.answerConfirmed(ARTIFACT)).toBe(true);
    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("abandons it unsent when the lane has moved to another authority and no record mode is current yet", async () => {
    const queued = queueBehindBlocker(RENAME);

    queued.mode.current = null;
    queued.records.lane.changeAuthorityEpoch("epoch-next");
    queued.records.settle();

    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("holds it unsent while the port has no index session, and sends it once the session is back", async () => {
    const queued = queueOverWithdrawableSession();

    queued.withdraw();
    expect(queued.records.port.authorityEpoch()).toBeNull();
    expect(queued.records.session.store.getState().indexConfirmed).toBe(true);
    expect(queued.mode.current).not.toBeNull();
    expect(queued.write.standing()).toBe("hold");

    expect(await queued.release()).toMatchObject(HELD);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);

    queued.giveBack();
    expect(queued.write.standing()).toBe("send");
  });

  it("abandons it unsent when the session that comes back answers for another authority", async () => {
    const queued = queueOverWithdrawableSession();
    queued.withdraw();
    expect(queued.write.standing()).toBe("hold");

    queued.records.lane.changeAuthorityEpoch("epoch-next");
    queued.records.settle();
    queued.mode.current = { authorityEpoch: "epoch-next", cycle: 2 };
    queued.giveBack();

    expect(queued.write.standing()).toBe("refuse");
    expect(await queued.release()).toMatchObject(ABANDONED);
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it.each(["committed", "abandoned"] as const)(
    "does not send a write the queue has settled as %s while its request waited",
    async (state) => {
      const queued = queueBehindBlocker(RENAME);
      const listed: CommandRecord<EpicWriteCommandIntent> = {
        commandId: COMMAND,
        intent: queued.write.intent,
        state: "pending",
        delivery: "sending",
        issuedAtMs: 0,
        attempts: 1,
        expectedEntityVersion: null,
        resolution: null,
      };
      queued.overlay.followCommands([listed]);
      expect(queued.write.standing()).toBe("send");

      queued.overlay.followCommands([
        { ...listed, state, delivery: "settled" },
      ]);

      expect(queued.write.standing()).toBe("refuse");
      expect(await queued.release()).toMatchObject(ABANDONED);
      expect(keysOf(queued.calls)).toEqual([BLOCKER]);
    },
  );

  it("sends a whole-list rename, which has no standing, after the index loses it", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const host = openMessenger();
    const requester = openRequester(host.messenger);
    const blocker = sendBlocker(requester, RENAME);
    const outcome = outcomeOf(
      dispatchEpicWriteCommand(
        {
          epicId: EPIC,
          requester: () => requester,
          owner: AUTHENTICATED_USER_FIXTURE_ID,
        },
        COMMAND,
        RENAME,
      ),
    );

    records.lane.setIndexConfirmed(false);
    records.settle();
    host.release();
    await blocker;

    expect(await outcome).toBeNull();
    expect(keysOf(host.messenger.calls)).toEqual([BLOCKER, COMMAND]);
  });
});

describe("a lane write's standing", () => {
  it("sends a move after a reconnect before any pin on its path has answered again", () => {
    const entries = entriesFor(MOVE);
    const records = openRecords(entries);
    const write = openOverlay(records).admit(MOVE);

    records.reopenHoldingPins(entries);

    for (const artifactId of [ARTIFACT, DEST, GRAND]) {
      expect(records.port.read(artifactId)?.state).toBe("pending");
    }
    expect(write.standing()).toBe("send");
  });

  it("holds while the record mode is withdrawn", () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const overlay = openOverlay(records);
    const write = overlay.admit(RENAME);

    overlay.mode.current = null;

    expect(write.standing()).toBe("hold");
  });

  it("refuses once the lane answers for another authority", () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const write = openOverlay(records).admit(RENAME);

    records.lane.changeAuthorityEpoch("epoch-next");
    records.settle();

    expect(write.standing()).toBe("refuse");
  });

  it("refuses once the overlay is disposed", () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const { overlay, admit } = openOverlay(records);
    const write = admit(RENAME);
    expect(write.standing()).toBe("send");

    overlay.dispose();

    expect(write.standing()).toBe("refuse");
  });

  it("sends a write made on a listed row while its artifact's pin has not answered", () => {
    const records = openUnpinnedRecords([entryOf(ARTIFACT, { title: "base" })]);
    records.lane.mode = "queued";
    records.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    records.settle();
    answerAllButPins(records);
    const write = openOverlay(records).admit(RENAME);

    expect(write.lane.identity).not.toBeNull();
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");
    expect(records.port.listedArtifact(ARTIFACT)).not.toBeNull();
    expect(write.standing()).toBe("send");
  });

  it.each([
    [
      "its artifact is deleted",
      admitThenDelete,
      ARTIFACT,
      { state: "deleted" },
    ],
    [
      "its id is no artifact's",
      admitThenForget,
      ARTIFACT,
      { state: "unknown" },
    ],
    [
      "its id is no artifact's, for a write made on no known artifact",
      admitOnUnheldId,
      ARTIFACT,
      { state: "unknown" },
    ],
    [
      "another artifact is under its id",
      admitThenReplace,
      ARTIFACT,
      { state: "live", row: { createdAt: 2 } },
    ],
    [
      "a link of its destination path is under another parent",
      admitThenMoveDestination,
      DEST,
      { state: "live", row: { parentId: null } },
    ],
  ])(
    "sends past an earlier confirmation's answer that %s, and refuses once it is answered again",
    (_, arrange, artifactId, shown) => {
      const { records, write } = arrange();
      expect(write.standing()).toBe("refuse");

      reconfirmWithPinsQueued(records);
      expect(records.port.answerConfirmed(artifactId)).toBe(false);
      expect({
        state: records.port.read(artifactId)?.state,
        row: records.port.pinnedRow(artifactId)?.artifact,
      }).toMatchObject(shown);
      expect(write.standing()).toBe("send");

      records.lane.flush();
      records.settle();

      expect(records.port.answerConfirmed(artifactId)).toBe(true);
      expect(write.standing()).toBe("refuse");
    },
  );

  it("sends a write made on no known artifact once the index holds its id", () => {
    const { records, write } = admitOnUnheldId();
    expect(write.standing()).toBe("refuse");

    records.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
    records.settle();

    expect(write.standing()).toBe("send");
  });
});

/** Answers every frame waiting in the lane but the pins', which stay queued. */
function answerAllButPins(records: LaneRecords): void {
  const session = records.lane.session;
  for (const frame of session.queued.splice(0)) {
    if (frame.kind === "pin") session.queued.push(frame);
    else records.lane.answer(session, frame);
  }
  records.settle();
}

/** A rename of a shown artifact whose id the index then holds as no artifact's. */
function admitThenForget() {
  const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
  const write = openOverlay(records).admit(RENAME);
  expect(write.lane.identity).not.toBeNull();
  records.lane.forget([ARTIFACT]);
  records.settle();
  return { records, write };
}

function admitThenDelete() {
  const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
  const write = openOverlay(records).admit(RENAME);
  records.lane.remove([markerOf(ARTIFACT)]);
  records.settle();
  return { records, write };
}

function admitThenReplace() {
  const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
  const write = openOverlay(records).admit(RENAME);
  records.lane.upsert([entryOf(ARTIFACT, { title: "base", createdAt: 2 })]);
  records.settle();
  return { records, write };
}

/** A move whose destination the index then holds at the root. */
function admitThenMoveDestination() {
  const records = openRecords(entriesFor(MOVE));
  const write = openOverlay(records).admit(MOVE);
  records.lane.upsert([entryOf(DEST, { parentId: null })]);
  records.settle();
  return { records, write };
}

/** A rename of an id the index never held, so made on no known artifact. */
function admitOnUnheldId() {
  const records = openUnpinnedRecords([entryOf(OTHER_ARTIFACT, {})]);
  const write = openOverlay(records).admit(RENAME);
  expect(write.lane.identity).toBeNull();
  return { records, write };
}

/** The confirmation is lost and restored, and each pin asked again waits. */
function reconfirmWithPinsQueued(records: LaneRecords): void {
  records.lane.setIndexConfirmed(false);
  records.settle();
  records.lane.mode = "queued";
  records.lane.setIndexConfirmed(true);
  records.settle();
}

/** A rename carried unsent from a replaced session, bound to the lane's authority. */
function adoptCarriedRename(records: LaneRecords) {
  const identity = { kind: "spec", createdAt: 1 } as const;
  const lane: LaneWriteAdmission = {
    pair: "state2Index1",
    authorityEpoch: "epoch-before",
    baseline: { identity, value: "base" },
    identity,
    destinationChain: null,
  };
  const intent: LaneWriteIntent = { ...RENAME, lane };
  const { overlay } = openOverlay(records);
  expect(overlay.adopt(COMMAND, intent, records.authority(), [])).toBe(true);
  records.settle();
  return (): LaneWriteStanding =>
    overlay.standing(COMMAND, intent, lane, ["base"]);
}

describe("a carried write's standing", () => {
  it("holds until its artifact's pin answers, then sends", () => {
    const records = openUnpinnedRecords([entryOf(ARTIFACT, { title: "base" })]);
    records.lane.mode = "queued";
    const standing = adoptCarriedRename(records);
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");
    expect(standing()).toBe("hold");

    records.lane.flush();
    records.settle();

    expect(standing()).toBe("send");
  });

  it("holds on a listed row alone, which proves nothing for it, until the pin answers", () => {
    const records = openUnpinnedRecords([entryOf(ARTIFACT, { title: "base" })]);
    records.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    records.settle();
    records.lane.mode = "queued";
    const standing = adoptCarriedRename(records);
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");
    expect(records.port.listedArtifact(ARTIFACT)).not.toBeNull();
    expect(standing()).toBe("hold");

    records.lane.flush();
    records.settle();

    expect(standing()).toBe("send");
  });

  it("refuses once the pin answers with another creation time", () => {
    const records = openUnpinnedRecords([entryOf(ARTIFACT, { title: "base" })]);
    records.lane.mode = "queued";
    const standing = adoptCarriedRename(records);
    expect(standing()).toBe("hold");

    records.lane.upsert([entryOf(ARTIFACT, { title: "base", createdAt: 2 })]);
    records.lane.flush();
    records.settle();

    expect(standing()).toBe("refuse");
  });

  it("refuses once the session answers for another authority than it was bound to", () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const standing = adoptCarriedRename(records);
    expect(standing()).toBe("send");

    records.lane.changeAuthorityEpoch("epoch-next");
    records.settle();

    expect(standing()).toBe("refuse");
  });
});

const WIRE_USER = "lane-write-wire-user";

/**
 * The app's own unary stack on a real pool session. `onRename` scripts what the
 * endpoint does with each `epic.renameArtifact` request it receives.
 */
function openPoolWire(
  acknowledgeOpen: boolean,
  onRename: (socket: PoolEndpointSocket) => "answer" | "drop",
) {
  const endpoint = new FakePoolEndpoint("wss://pool.test/rpc", {
    omittedStreamMethods: [],
    acknowledgeOpen,
  });
  const received: unknown[] = [];
  endpoint.requestHandler = (socket, streamId, json) => {
    if (json.method !== "epic.renameArtifact") return;
    received.push(json.idempotencyKey);
    if (onRename(socket) === "drop") {
      socket.closeFromServer();
      return;
    }
    socket.sendResponse(streamId, {
      requestId: json.requestId,
      method: json.method,
      result: { updated: true, committedSeq: null },
      error: null,
    });
  };
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory entry");
  const client = new HostClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    messenger: realPoolMessengerStack(endpoint, WIRE_USER),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === POOL_HOST_ID ? entry : null),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-test-bearer",
      identity: {
        userId: WIRE_USER,
        username: "owner",
        providerHandle: null,
      },
    }),
  );
  // Without it the session sends no idempotency key and replays nothing.
  endpoint.advertisedCapabilities = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
  disposals.push(() => {
    client.dispose();
    retireAllRemoteSessions();
  });
  return {
    endpoint,
    received,
    requester: client.createRequester(entry),
    /** Lets the handshake the endpoint sat on complete. */
    connect: async (): Promise<void> => {
      await vi.waitFor(() =>
        expect(endpoint.sockets.at(0)?.opens).toHaveLength(1),
      );
      endpoint.setAcknowledgeOpen(true);
      endpoint.sockets[0].sendOpenAck();
    },
  };
}

function dispatchOnWire(
  requester: HostClient<typeof hostRpcRegistry>,
  write: AdmittedWrite,
) {
  return outcomeOf(
    dispatchEpicWriteCommand(
      {
        epicId: EPIC,
        requester: () => requester,
        owner: WIRE_USER,
        lane: { standing: write.standing, handedOff: write.handedOff },
      },
      COMMAND,
      write.intent,
    ),
  );
}

describe("a lane write on a real pool session", () => {
  it.each([
    [
      "its standing is lost",
      (records: LaneRecords) => records.lane.setIndexConfirmed(false),
      HELD,
    ],
    [
      "a peer sets the very title it would set",
      (records: LaneRecords) =>
        records.lane.upsert([entryOf(ARTIFACT, { title: RENAME.title })]),
      { kind: "rejected", resolution: { kind: "superseded" } },
    ],
  ])(
    "is never written once %s while the connection is down",
    async (_, change, expected) => {
      const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
      const wire = openPoolWire(false, () => "answer");
      const write = openOverlay(records).admit(RENAME);
      const outcome = dispatchOnWire(wire.requester, write);

      change(records);
      records.settle();
      await wire.connect();

      expect(await outcome).toMatchObject(expected);
      expect(wire.received).toEqual([]);
    },
  );

  it("is written once when the standing is back before the connection", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const wire = openPoolWire(false, () => "answer");
    const write = openOverlay(records).admit(RENAME);
    const outcome = dispatchOnWire(wire.requester, write);

    records.lane.setIndexConfirmed(false);
    records.settle();
    records.lane.setIndexConfirmed(true);
    records.settle();
    await wire.connect();

    expect(await outcome).toBeNull();
    expect(wire.received).toEqual([COMMAND]);
  });

  it("ends in doubt, and is not written again, when the standing is lost after a send that may have landed", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const wire = openPoolWire(true, () => {
      records.lane.setIndexConfirmed(false);
      records.settle();
      return "drop";
    });
    const write = openOverlay(records).admit(RENAME);

    const outcome = await dispatchOnWire(wire.requester, write);

    expect(outcome).toMatchObject({ kind: "unknown-outcome" });
    expect(wire.received).toEqual([COMMAND]);
  });
});

describe("a held lane write in the write queue", () => {
  it("never becomes unknown, however long it is held, and is sent once it is not", async () => {
    let now = 0;
    const timers: { delayMs: number; run: () => void }[] = [];
    const environment: RuntimeEnvironment = {
      clock: { now: () => now },
      scheduler: {
        schedule: (delayMs, run) => {
          timers.push({ delayMs, run });
          return { cancel: () => undefined };
        },
        scheduleMicrotask: (run) => run(),
      },
      logger: {
        debug: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    };
    let held = true;
    let sends = 0;
    const unknown: string[] = [];
    const queue = createCommandQueue<EpicWriteCommandIntent>({
      environment,
      idFactory: { next: () => COMMAND },
      send: () => {
        sends += 1;
        return held
          ? Promise.reject(new LaneWriteHeldError())
          : Promise.resolve({
              kind: "committed",
              hostId: HOST_ID,
              entityVersion: null,
            });
      },
      classifyFailure: classifyEpicWriteCommandFailure,
      accept: () => true,
      onEnqueued: () => true,
      onUnknownOutcome: (command) => unknown.push(command.commandId),
      onResolved: () => undefined,
    });
    disposals.push(() => queue.dispose());
    queue.enqueue({ intent: RENAME, expectedEntityVersion: null });
    const fireNextRetry = async (): Promise<void> => {
      await vi.waitFor(() => expect(timers).toHaveLength(1));
      const [timer] = timers.splice(0);
      now += timer.delayMs;
      timer.run();
    };

    await vi.waitFor(() => expect(timers).toHaveLength(1));
    expect(timers[0].delayMs).toBe(500);
    while (now <= COMMAND_AUTO_RETRY_WINDOW_MS) await fireNextRetry();
    await vi.waitFor(() => expect(timers).toHaveLength(1));
    expect(queue.list()).toMatchObject([
      { state: "pending", delivery: "queued" },
    ]);
    expect(unknown).toEqual([]);

    const sendsWhileHeld = sends;
    held = false;
    await fireNextRetry();

    await vi.waitFor(() =>
      expect(queue.list()).toMatchObject([{ state: "committed" }]),
    );
    expect(sends).toBe(sendsWhileHeld + 1);
  });
});

/** A real session handle over the records, once its record mode is current. */
async function openSessionHandle(
  records: LaneRecords,
  requester: HostClient<typeof hostRpcRegistry>,
) {
  return (await openSessionWithWorker(records, requester)).handle;
}

/** As {@link openSessionHandle}, with the in-process worker it opened. */
async function openSessionWithWorker(
  records: LaneRecords,
  requester: HostClient<typeof hostRpcRegistry>,
) {
  const task: LaneSessionDriver = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: () => {
      queueMicrotask(() => servePagedTask(task, records.authority()));
    },
  });
  resetFakeDurableStreamTransports();
  const opened: InProcessEpicRuntimeWorker[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const created = createInProcessEpicRuntimeWorker(task.factories);
    opened.push(created);
    return created.createWorker();
  });
  disposals.push(() => {
    __setEpicRuntimeWorkerFactoryForTests(null);
    resetHostConnectionRegistry();
    resetNegotiatedManifests();
  });
  const handle = createEpicSessionHandle({
    epicId: EPIC,
    hostId: HOST_ID,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    openTransport: fakeDurableStreamTransports().opener,
    readRequesterTarget: () => ({
      targetHostId: HOST_ID,
      targetHostClient: requester,
      sessionHostId: null,
      sessionHostClient: null,
    }),
    onAuthError: () => undefined,
    adoptLegacyPersistKey: () => undefined,
    markHealthy: () => undefined,
    onRuntimeFatal: () => undefined,
    artifactRecordsFor: () => records.port,
  });
  disposals.push(() => handle.dispose());
  await vi.waitFor(() =>
    expect(handle.store.getState().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: records.authority(),
    }),
  );
  const worker = opened.at(0);
  if (worker === undefined) throw new Error("the session opened no worker");
  return { handle, worker };
}

interface QueuedInSession {
  readonly records: LaneRecords;
  readonly host: HeldHost;
  readonly worker: InProcessEpicRuntimeWorker;
  readonly blocker: string;
  readonly queued: string;
  readonly state: () =>
    | CommandRecord<EpicWriteCommandIntent>["state"]
    | undefined;
  readonly end: () => Promise<CommandRecord<EpicWriteCommandIntent>>;
}

/**
 * A session with another artifact's rename out at the host and `intent`
 * queued behind it, every pin held and answered.
 */
async function queueInSession(
  intent: LaneWriteIntent,
): Promise<QueuedInSession> {
  const records = openRecords([
    ...entriesFor(intent),
    entryOf(OTHER_ARTIFACT, { title: "other" }),
  ]);
  const host = openMessenger();
  const { handle, worker } = await openSessionWithWorker(
    records,
    openRequester(host.messenger),
  );
  const blocker = await handle.store
    .getState()
    .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
  if (blocker === null) throw new Error("the queue refused the blocker");
  await vi.waitFor(() =>
    expect(keysOf(host.messenger.calls)).toEqual([blocker]),
  );
  const queued = await handle.store.getState().enqueueWriteCommand(intent);
  if (queued === null) throw new Error("the queue refused the write");
  return {
    records,
    host,
    worker,
    blocker,
    queued,
    state: () =>
      handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === queued)?.state,
    end: () => handle.store.getState().waitForWriteCommand(queued),
  };
}

function isWriteReply(frame: unknown): boolean {
  return (
    typeof frame === "object" &&
    frame !== null &&
    "frame" in frame &&
    frame.frame === "main-result" &&
    "result" in frame &&
    typeof frame.result === "object" &&
    frame.result !== null &&
    "value" in frame.result &&
    typeof frame.result.value === "object" &&
    frame.result.value !== null &&
    "hostId" in frame.result.value &&
    frame.result.value.hostId === HOST_ID
  );
}

/**
 * Answers the blocker, and has its result reach the worker ahead of everything
 * main says of `change`, so the queued write's turn comes before the worker
 * has heard any of it.
 */
async function answerBlockerAheadOf(
  session: QueuedInSession,
  change: () => void,
): Promise<void> {
  const replyPosted = Promise.withResolvers<void>();
  const unhold = session.worker.holdMainFramesFrom((frame) => {
    if (!isWriteReply(frame)) return false;
    replyPosted.resolve();
    return true;
  });
  session.host.release();
  await replyPosted.promise;
  change();
  session.worker.setDelivery("queued");
  unhold();
  expect(await session.worker.deliverNext()).toBe(true);
  await session.worker.flush();
  session.worker.setDelivery("sync");
  await session.worker.flush();
}

/** The index loses its confirmation, the title reverts, and no pin answers. */
function revertTitleUnanswered(records: LaneRecords): void {
  records.lane.setIndexConfirmed(false);
  records.settle();
  records.lane.mode = "queued";
  records.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
  records.lane.setIndexConfirmed(true);
  records.settle();
}

/** The attempt marks a frame from main to the worker carries. */
function marksIn(frame: unknown): unknown[] {
  const found = ["event", "command", "payload", "dispatches"].reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null
        ? Reflect.get(value, key)
        : undefined,
    frame,
  );
  return Array.isArray(found) ? found : [];
}

/**
 * A session's rename waiting in the host coordinator behind an identical
 * request that is out at the host.
 */
async function queueSessionBehindBlocker() {
  const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
  const host = openMessenger();
  const requester = openRequester(host.messenger);
  const { handle, worker } = await openSessionWithWorker(records, requester);
  const marks: unknown[] = [];
  // Holds no frame: it only reads what main sends the worker.
  worker.holdMainFramesFrom((frame) => {
    marks.push(...marksIn(frame));
    return false;
  });
  const blocker = sendBlocker(requester, RENAME);
  const scheduled = vi.spyOn(HostRequestCoordinator.prototype, "request");
  const commandId = await handle.store.getState().enqueueWriteCommand(RENAME);
  if (commandId === null) throw new Error("the queue refused the rename");
  await vi.waitFor(() => expect(scheduled).toHaveBeenCalledTimes(1));
  return {
    records,
    handle,
    commandId,
    marks,
    calls: host.messenger.calls,
    release: async () => {
      host.release();
      await blocker;
    },
  };
}

describe("a session's own write path", () => {
  it("sends a rename whose artifact's pin never answers, then the rename queued behind it", async () => {
    const records = openUnpinnedRecords([
      entryOf(ARTIFACT, { title: "base" }),
      entryOf(OTHER_ARTIFACT, { title: "base" }),
    ]);
    records.pin(OTHER_ARTIFACT);
    const host = openMessenger();
    const handle = await openSessionHandle(
      records,
      openRequester(host.messenger),
    );
    records.lane.mode = "queued";

    const first = await handle.store.getState().enqueueWriteCommand(RENAME);
    const second = await handle.store
      .getState()
      .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
    if (first === null || second === null) {
      throw new Error("the queue refused a rename");
    }
    await vi.waitFor(() =>
      expect(keysOf(host.messenger.calls)).toEqual([first]),
    );
    host.release();

    await expect(
      handle.store.getState().waitForWriteCommand(second),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(host.messenger.calls)).toEqual([first, second]);
    expect(records.port.read(ARTIFACT)?.state).toBe("pending");
  });

  it("sends a rename once when its artifact was answered deleted under an earlier confirmation", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const host = openMessenger();
    const handle = await openSessionHandle(
      records,
      openRequester(host.messenger),
    );
    records.lane.remove([markerOf(ARTIFACT)]);
    records.settle();
    reconfirmWithPinsQueued(records);
    expect(records.port.answerConfirmed(ARTIFACT)).toBe(false);
    expect(records.port.read(ARTIFACT)?.state).toBe("deleted");

    const commandId = await handle.store.getState().enqueueWriteCommand(RENAME);
    if (commandId === null) throw new Error("the queue refused the rename");
    await vi.waitFor(() =>
      expect(keysOf(host.messenger.calls)).toEqual([commandId]),
    );
    host.release();

    await expect(
      handle.store.getState().waitForWriteCommand(commandId),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(host.messenger.calls)).toEqual([commandId]);
  });

  it("holds a lane rename that lost its standing in the coordinator", async () => {
    const queued = await queueSessionBehindBlocker();
    const { records, handle, commandId } = queued;
    const send = handle.store.getState().writeCommandSend(commandId);
    if (send === null) throw new Error("the session kept no send");
    records.lane.setIndexConfirmed(false);
    records.settle();
    await queued.release();

    expect(await send).toMatchObject({ ok: false, failure: HELD });
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);

    records.lane.setIndexConfirmed(true);
    records.settle();
    await vi.waitFor(
      () => expect(keysOf(queued.calls)).toEqual([BLOCKER, commandId]),
      { timeout: 4_000 },
    );
  });

  it("ends a rename superseded, unsent, when a peer sets the very title it would set while its request waits in the coordinator", async () => {
    const queued = await queueSessionBehindBlocker();
    const { records, handle, commandId } = queued;

    records.lane.upsert([entryOf(ARTIFACT, { title: RENAME.title })]);
    records.settle();
    expect(records.port.answerConfirmed(ARTIFACT)).toBe(true);
    await queued.release();

    await expect(
      handle.store.getState().waitForWriteCommand(commandId),
    ).resolves.toMatchObject({ state: "superseded" });
    expect(keysOf(queued.calls)).toEqual([BLOCKER]);
  });

  it("marks a rename's attempt only once the transport takes its request", async () => {
    const queued = await queueSessionBehindBlocker();
    const { handle, commandId } = queued;
    expect(queued.marks).toEqual([]);

    await queued.release();

    await expect(
      handle.store.getState().waitForWriteCommand(commandId),
    ).resolves.toMatchObject({ state: "committed" });
    expect(queued.marks).toHaveLength(1);
    expect(queued.marks[0]).toMatchObject({ commandId, attempt: 1 });
  });

  it("keeps a rename the worker sends while the port has no index session, and sends it once the session is back", async () => {
    const { records, withdraw, giveBack } = openWithdrawableRecords([
      entryOf(ARTIFACT, { title: "base" }),
      entryOf(OTHER_ARTIFACT, { title: "base" }),
    ]);
    const host = openMessenger();
    const handle = await openSessionHandle(
      records,
      openRequester(host.messenger),
    );

    const first = await handle.store.getState().enqueueWriteCommand(RENAME);
    if (first === null) throw new Error("the queue refused the first rename");
    await vi.waitFor(() =>
      expect(keysOf(host.messenger.calls)).toEqual([first]),
    );
    const second = await handle.store
      .getState()
      .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
    if (second === null) throw new Error("the queue refused the second rename");
    expect(handle.store.getState().writeCommandSend(second)).toBeNull();

    withdraw();
    host.release();
    await vi.waitFor(() =>
      expect(handle.store.getState().writeCommandSend(second)).not.toBeNull(),
    );

    expect(
      await handle.store.getState().writeCommandSend(second),
    ).toMatchObject({ ok: false, failure: HELD });
    expect(keysOf(host.messenger.calls)).toEqual([first]);
    expect(
      handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === second),
    ).toMatchObject({ state: "pending" });

    giveBack();
    await vi.waitFor(
      () => expect(keysOf(host.messenger.calls)).toEqual([first, second]),
      { timeout: 4_000 },
    );
  });

  it("sends a move once when the blocker's result is ahead of a lost confirmation and its destination's earlier answer contradicts it", async () => {
    const session = await queueInSession(MOVE);
    const { records } = session;
    records.lane.upsert([entryOf(DEST, { parentId: null })]);
    records.settle();
    expect(records.port.answerConfirmed(DEST)).toBe(true);
    expect(session.state()).toBe("pending");

    await answerBlockerAheadOf(session, () => {
      reconfirmWithPinsQueued(records);
      expect(records.port.indexConfirmed()).toBe(true);
      expect(records.port.answerConfirmed(DEST)).toBe(false);
    });

    await expect(session.end()).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(session.host.messenger.calls)).toEqual([
      session.blocker,
      session.queued,
    ]);
  });

  it("sends a queued rename once when a peer's title and its revert are both read after the confirmation is back", async () => {
    const session = await queueInSession(RENAME);
    const { records, worker } = session;
    worker.setDelivery("queued");
    records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    records.settle();
    revertTitleUnanswered(records);
    expect(records.port.indexConfirmed()).toBe(true);
    expect(records.port.answerConfirmed(ARTIFACT)).toBe(false);

    await worker.flush();
    expect(session.state()).toBe("pending");
    expect(keysOf(session.host.messenger.calls)).toEqual([session.blocker]);
    worker.setDelivery("sync");
    session.host.release();

    await expect(session.end()).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(session.host.messenger.calls)).toEqual([
      session.blocker,
      session.queued,
    ]);
  });

  it("sends a queued rename once when main no longer has a current answer for a peer's title", async () => {
    const session = await queueInSession(RENAME);
    const { records } = session;
    records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    records.settle();
    expect(records.port.answerConfirmed(ARTIFACT)).toBe(true);
    expect(session.state()).toBe("pending");

    await answerBlockerAheadOf(session, () => {
      revertTitleUnanswered(records);
      expect(records.port.indexConfirmed()).toBe(true);
      expect(records.port.answerConfirmed(ARTIFACT)).toBe(false);
    });

    await expect(session.end()).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(session.host.messenger.calls)).toEqual([
      session.blocker,
      session.queued,
    ]);
  });

  it("sends a queued rename once when the pin shows the title this person's earlier rename set", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const host = openMessenger();
    const handle = await openSessionHandle(
      records,
      openRequester(host.messenger),
    );
    const first = await handle.store
      .getState()
      .enqueueWriteCommand({ ...RENAME, title: "First" });
    if (first === null) throw new Error("the queue refused the first rename");
    await vi.waitFor(() =>
      expect(keysOf(host.messenger.calls)).toEqual([first]),
    );
    const second = await handle.store.getState().enqueueWriteCommand(RENAME);
    if (second === null) throw new Error("the queue refused the second rename");

    records.lane.upsert([entryOf(ARTIFACT, { title: "First" })]);
    records.settle();
    host.release();

    await expect(
      handle.store.getState().waitForWriteCommand(second),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(host.messenger.calls)).toEqual([first, second]);
  });

  it("ends a queued rename superseded, unsent, when the peer's title stays and the artifact's parent changes before its turn", async () => {
    const session = await queueInSession(RENAME);
    const { records } = session;
    records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    records.settle();
    await session.worker.flush();
    expect(session.state()).toBe("pending");

    await answerBlockerAheadOf(session, () => {
      records.lane.upsert([
        entryOf(ARTIFACT, { title: "peer", parentId: OTHER_ARTIFACT }),
      ]);
      records.settle();
      expect(records.port.answerConfirmed(ARTIFACT)).toBe(true);
      expect(records.port.pinnedRow(ARTIFACT)?.artifact).toMatchObject({
        title: "peer",
        parentId: OTHER_ARTIFACT,
      });
    });

    await expect(session.end()).resolves.toMatchObject({ state: "superseded" });
    expect(keysOf(session.host.messenger.calls)).toEqual([session.blocker]);
  });

  it("ends a queued rename superseded, unsent, when a peer's title reaches main while the blocker's result is on its way", async () => {
    const session = await queueInSession(RENAME);
    const { records } = session;

    await answerBlockerAheadOf(session, () => {
      records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
      records.settle();
      expect(records.port.answerConfirmed(ARTIFACT)).toBe(true);
    });

    await expect(session.end()).resolves.toMatchObject({ state: "superseded" });
    expect(keysOf(session.host.messenger.calls)).toEqual([session.blocker]);
  });

  it.each([
    [
      "rename superseded by a peer's title",
      RENAME,
      entryOf(ARTIFACT, { title: "peer" }),
      "superseded",
    ],
    [
      "rename superseded by a peer setting the very title it would set",
      RENAME,
      entryOf(ARTIFACT, { title: RENAME.title }),
      "superseded",
    ],
    [
      "move abandoned by its destination's new parent",
      MOVE,
      entryOf(DEST, { parentId: null }),
      "abandoned",
    ],
  ])(
    "ends a queued %s unsent at its turn while that answer holds",
    async (_, intent, change, state) => {
      const session = await queueInSession(intent);
      session.records.lane.upsert([change]);
      session.records.settle();
      expect(session.records.port.answerConfirmed(change.artifact.id)).toBe(
        true,
      );
      expect(session.state()).toBe("pending");

      session.host.release();

      await vi.waitFor(() => expect(session.state()).toBe(state));
      expect(keysOf(session.host.messenger.calls)).toEqual([session.blocker]);
    },
  );
});

/**
 * Answers the first write it is given with `first`, a failure or an answer the
 * case still owes, and each one after it as done.
 */
function answeringFirst(
  first: HostRpcError | Promise<{ updated: true; committedSeq: null }>,
) {
  let given = false;
  return ():
    | Promise<{ updated: true; committedSeq: null }>
    | { updated: true; committedSeq: null } => {
    if (given) return { updated: true, committedSeq: null };
    given = true;
    if (first instanceof Promise) return first;
    throw first;
  };
}

function openFailingMessenger(
  first: HostRpcError | Promise<{ updated: true; committedSeq: null }>,
) {
  let requests = 0;
  return new MockHostMessenger<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${String((requests += 1))}`,
    handlers: { "epic.renameArtifact": answeringFirst(first) },
  });
}

/** `host` behind a first dial that fails before any request is taken. */
function failingFirstDial(
  host: MockHostMessenger<typeof hostRpcRegistry>,
): IHostMessenger<typeof hostRpcRegistry> {
  let dialled = false;
  return {
    request: (method, params, options) => {
      if (dialled) return host.request(method, params, options);
      dialled = true;
      return Promise.reject(droppedSend(false));
    },
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      host.requestWithResponseTimeout(method, params, timeoutMs, options),
  };
}

/**
 * `host` behind a second dial that stays open until `open`, which takes the
 * request as a transport does, only while it may still be dispatched.
 */
function holdingSecondDial(host: IHostMessenger<typeof hostRpcRegistry>) {
  const gate = Promise.withResolvers<void>();
  const secondDial = Promise.withResolvers<void>();
  let dials = 0;
  const messenger: IHostMessenger<typeof hostRpcRegistry> = {
    request: (method, params, options) => {
      dials += 1;
      if (dials !== 2) return host.request(method, params, options);
      secondDial.resolve();
      return gate.promise.then(() => {
        const { abortSignal } = options.authority;
        if (abortSignal.aborted || !hostDispatchIsCurrent(abortSignal)) {
          throw new HostRequestAbortedError({
            message: "Host request authority was aborted before the dial",
            requestId: "held-dial",
            method,
            mayHaveDispatched: false,
          });
        }
        return host.request(method, params, options);
      });
    },
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      host.requestWithResponseTimeout(method, params, timeoutMs, options),
  };
  return {
    messenger,
    secondDial: secondDial.promise,
    open: (): void => gate.resolve(),
  };
}

/**
 * `host` behind a record of every dial's key. While `failsRetries` answers
 * yes, a dial of the first key after its first fails before the request is
 * taken.
 */
function recordingDials(
  host: MockHostMessenger<typeof hostRpcRegistry>,
  failsRetries: () => boolean,
) {
  const dials: (string | null)[] = [];
  const messenger: IHostMessenger<typeof hostRpcRegistry> = {
    request: (method, params, options) => {
      const key = options.idempotencyKey;
      const isRetry = dials.includes(key) && key === dials[0];
      dials.push(key);
      if (isRetry && failsRetries()) {
        return Promise.reject(droppedSend(false));
      }
      return host.request(method, params, options);
    },
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      host.requestWithResponseTimeout(method, params, timeoutMs, options),
  };
  return { messenger, dials };
}

/** The host's answer that its replay cache is full: it did not run the write. */
function cacheSaturated(): HostRpcError {
  return new HostRpcError({
    ...FAILED_SEND,
    code: "E_IDEMPOTENCY_CACHE_SATURATED",
  });
}

function installFakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  disposals.push(() => vi.useRealTimers());
}

/** Each listed write's labels from now on, one per change. */
function collectLabels(store: OpenEpicStoreHandle["store"]) {
  const seen = new Map<string, string[]>();
  const note = (
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void => {
    for (const listed of commands) {
      const labels = seen.get(listed.commandId) ?? [];
      const label = presentEpicWriteCommand(listed).statusLabel;
      if (labels.at(-1) === label) continue;
      seen.set(listed.commandId, [...labels, label]);
    }
  };
  note(store.getState().writeCommands);
  disposals.push(store.subscribe((state) => note(state.writeCommands)));
  return (commandId: string): string[] => seen.get(commandId) ?? [];
}

const FAILED_SEND = {
  code: "RPC_ERROR",
  message: "the connection dropped",
  requestId: "request-1",
  method: "epic.renameArtifact",
  fatalDetails: null,
} as const;

/** Sent, and no reply was read. */
function lostReply(): HostRpcError {
  return new HostTransportFailureError(FAILED_SEND);
}

/** A dropped send the transport may replay: with its key, it may have left. */
function droppedSend(replaySafetyFromKey: boolean): HostRpcError {
  return new RetryableTransportError({ ...FAILED_SEND, replaySafetyFromKey });
}

describe("computer artifact Delete transport replay", () => {
  it.each([
    { change: "the original view is current", outcome: "replayed" },
    { change: "the wall clock jumps past expiry", outcome: "unknown" },
    { change: "the wall clock rolls back a minute", outcome: "unknown" },
    {
      change: "a small clock correction hides elapsed time past expiry",
      outcome: "unknown",
    },
    { change: "the selection view is replaced", outcome: "unknown" },
    { change: "the first dial fails before handoff", outcome: "sent once" },
  ] as const)("$outcome when $change", async ({ change, outcome }) => {
    const time = { now: Date.now(), monotonic: performance.now() };
    vi.spyOn(Date, "now").mockImplementation(() => time.now);
    vi.spyOn(performance, "now").mockImplementation(() => time.monotonic);
    let viewId = "press-view";
    const pressedViewId = viewId;
    const failsBeforeHandoff = outcome === "sent once";
    let received = 0;
    const host = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "request-delete",
      handlers: {
        "epic.deleteArtifact": () => {
          received += 1;
          if (received === 1 && !failsBeforeHandoff) throw droppedSend(true);
          return { deleted: true, committedSeq: null };
        },
      },
    });
    const dial = holdingSecondDial(
      failsBeforeHandoff ? failingFirstDial(host) : host,
    );
    const client = openRequester(
      createRetryingMessenger(dial.messenger, {
        ...DEFAULT_TRANSPORT_RETRY_POLICY,
        sleep: () => Promise.resolve(),
      }),
    );
    const result = outcomeOf(
      dispatchEpicWriteCommand(
        {
          epicId: EPIC,
          requester: () => client,
          owner: AUTHENTICATED_USER_FIXTURE_ID,
          canDispatchDelete: () => viewId === pressedViewId,
        },
        COMMAND,
        {
          kind: "delete-artifact",
          artifactId: ARTIFACT,
          ...(change === "the selection view is replaced"
            ? { fromSelection: true }
            : {}),
        },
      ),
    );

    await dial.secondDial;
    expect(keysOf(host.calls)).toEqual(failsBeforeHandoff ? [] : [COMMAND]);
    const expiry = ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS;
    switch (change) {
      case "the selection view is replaced":
        viewId = "replacement-view";
        break;
      case "the wall clock rolls back a minute":
        time.now -= 60_000;
        time.monotonic += 1;
        break;
      case "a small clock correction hides elapsed time past expiry":
        time.now += expiry - 1;
        time.monotonic += expiry + 1;
        break;
      case "the original view is current":
        time.now += expiry - 1;
        time.monotonic += expiry - 1;
        break;
      case "the first dial fails before handoff":
        time.monotonic += expiry + 1;
        time.now += expiry + 1;
        break;
      case "the wall clock jumps past expiry":
        time.now += expiry + 1;
        break;
    }
    dial.open();

    if (outcome === "unknown") {
      expect(await result).toMatchObject({ kind: "unknown-outcome" });
      expect(keysOf(host.calls)).toEqual([COMMAND]);
    } else {
      expect(await result).toBeNull();
      expect(keysOf(host.calls)).toEqual(
        failsBeforeHandoff ? [COMMAND] : [COMMAND, COMMAND],
      );
    }
  });
});

/** A rename whose first attempt failed with `failure`, left as `delivery`. */
function failFirstAttempt(
  failure: HostRpcError,
  delivery: "queued" | "unknown-outcome",
) {
  const messenger = openFailingMessenger(failure);
  return failFirstAttemptOver(messenger, messenger, delivery);
}

/** As {@link failFirstAttempt}, reaching `messenger` through `transport`. */
async function failFirstAttemptOver(
  messenger: MockHostMessenger<typeof hostRpcRegistry>,
  transport: IHostMessenger<typeof hostRpcRegistry>,
  delivery: "queued" | "unknown-outcome",
) {
  const records = openRecords([
    entryOf(ARTIFACT, { title: "base" }),
    entryOf(OTHER_ARTIFACT, { title: "other" }),
  ]);
  const requester = openRequester(transport);
  const { handle, worker } = await openSessionWithWorker(records, requester);
  const commandId = await handle.store.getState().enqueueWriteCommand(RENAME);
  if (commandId === null) throw new Error("the queue refused the rename");
  const command = () =>
    handle.store
      .getState()
      .writeCommands.find((listed) => listed.commandId === commandId);
  await vi.waitFor(() =>
    expect(command()).toMatchObject({
      state: "pending",
      delivery,
      attempts: 1,
    }),
  );
  return {
    records,
    worker,
    store: handle.store,
    commandId,
    command,
    messenger,
    requester,
    calls: messenger.calls,
    send: () => handle.store.getState().writeCommandSend(commandId),
    retry: () => handle.store.getState().retryWriteCommand(commandId),
  };
}

/** What a row says of a write in doubt while its retry waits or goes out. */
const UNKNOWN_WHILE_RETRYING = {
  statusLabel: "Outcome unknown",
  canRetry: false,
  canDiscard: false,
};

/** What the row of a listed write says and offers. */
function shownFor(command: CommandRecord<EpicWriteCommandIntent> | undefined) {
  if (command === undefined) throw new Error("the queue dropped the write");
  const { statusLabel, canRetry, canDiscard } =
    presentEpicWriteCommand(command);
  return { statusLabel, canRetry, canDiscard };
}

/**
 * A host that applies each key once: it loses the reply of the send that
 * applied it, and answers that key again with the receipt.
 */
function openApplyingMessenger() {
  const applied: (string | null)[] = [];
  let requests = 0;
  const messenger: MockHostMessenger<typeof hostRpcRegistry> =
    new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `request-${String((requests += 1))}`,
      handlers: {
        "epic.renameArtifact": () => {
          const key = messenger.calls.at(-1)?.idempotencyKey ?? null;
          if (applied.includes(key))
            return { updated: true, committedSeq: null };
          applied.push(key);
          throw lostReply();
        },
      },
    });
  return { messenger, applied };
}

/** An expired write: nothing to retry, only to dismiss. */
const ENDED_UNCONFIRMED = {
  statusLabel: "Outcome unknown",
  canRetry: false,
  canDiscard: true,
};

/**
 * A rename that lost its first reply, its Retry pressed 29 s later and taken
 * by the host, which still owes the answer 30 s after that loss. Another
 * rename waits behind it.
 */
async function takeRetryNearDeadline() {
  installFakeClock();
  const write = await failFirstAttempt(lostReply(), "unknown-outcome");
  const lostAt = Date.now();
  /** Moves the clock to `ms` after the first reply was lost. */
  const advanceTo = (ms: number) =>
    vi.advanceTimersByTimeAsync(lostAt + ms - Date.now());
  const answer = Promise.withResolvers<{ updated: true; committedSeq: null }>();
  write.messenger.setHandlers({
    "epic.renameArtifact": answeringFirst(answer.promise),
  });
  const behind = await write.store
    .getState()
    .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
  if (behind === null) throw new Error("the queue refused the rename");
  const first = write.commandId;

  await advanceTo(29_000);
  write.retry();
  await vi.waitFor(() => expect(keysOf(write.calls)).toEqual([first, first]));
  await advanceTo(30_500);
  expect(write.command()).toMatchObject({
    state: "pending",
    delivery: "sending",
  });
  expect(keysOf(write.calls)).toEqual([first, first]);
  return { write, behind, answer, advanceTo };
}

const RETRIED_IN_DOUBT = {
  state: "pending",
  delivery: "unknown-outcome",
  attempts: 2,
};

describe("a write an attempt of which may have run", () => {
  it.each([
    [
      "a peer has retitled its artifact",
      (records: LaneRecords) =>
        records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]),
    ],
    [
      "its artifact has been deleted",
      (records: LaneRecords) => records.lane.remove([markerOf(ARTIFACT)]),
    ],
  ])(
    "stays in doubt, and is not sent again on a retry, when the reply was lost and %s",
    async (_, change) => {
      const write = await failFirstAttempt(lostReply(), "unknown-outcome");

      change(write.records);
      write.records.settle();
      expect(write.command()).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      });
      write.retry();

      await vi.waitFor(() =>
        expect(write.command()).toMatchObject(RETRIED_IN_DOUBT),
      );
      expect(keysOf(write.calls)).toEqual([write.commandId]);
    },
  );

  it.each([
    [
      "a peer retitles the artifact",
      (records: LaneRecords) =>
        records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]),
      null,
    ],
    [
      "the pin shows the title it sets and the artifact is then deleted",
      (records: LaneRecords) =>
        records.lane.upsert([entryOf(ARTIFACT, { title: RENAME.title })]),
      (records: LaneRecords) => records.lane.remove([markerOf(ARTIFACT)]),
    ],
  ])(
    "stays in doubt, its retry never sent, when %s while that retry waits behind another request",
    async (_, change, later) => {
      const write = await failFirstAttempt(lostReply(), "unknown-outcome");
      const held = Promise.withResolvers<{
        updated: true;
        committedSeq: null;
      }>();
      write.messenger.setHandlers({
        "epic.renameArtifact": () => held.promise,
      });
      const blocker = sendBlocker(write.requester, RENAME);
      const scheduled = vi.spyOn(HostRequestCoordinator.prototype, "request");
      write.retry();
      await vi.waitFor(() => expect(scheduled).toHaveBeenCalledTimes(1));

      change(write.records);
      write.records.settle();
      await write.worker.flush();
      // What the pin shows before the retry could leave confirms nothing.
      expect(write.command()).toMatchObject({
        delivery: "sending",
        attempts: 2,
      });
      later?.(write.records);
      write.records.settle();
      held.resolve({ updated: true, committedSeq: null });
      await blocker;

      await vi.waitFor(() =>
        expect(write.command()).toMatchObject(RETRIED_IN_DOUBT),
      );
      expect(keysOf(write.calls)).toEqual([write.commandId, BLOCKER]);
    },
  );

  it("reads Outcome unknown with no Retry while its retry is held, and is not sent once a peer has retitled the artifact", async () => {
    installFakeClock();
    const write = await failFirstAttempt(lostReply(), "unknown-outcome");
    write.records.lane.setIndexConfirmed(false);
    write.records.settle();

    write.retry();

    await vi.waitFor(() =>
      expect(write.command()).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 2,
      }),
    );
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);

    write.records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    write.records.lane.setIndexConfirmed(true);
    write.records.settle();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(write.command()).toMatchObject({
      state: "pending",
      delivery: "unknown-outcome",
    });
    expect(keysOf(write.calls)).toEqual([write.commandId]);
  });

  it("is applied once when a Retry held for 40 s goes out, and reads Outcome unknown until then", async () => {
    installFakeClock();
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const host = openApplyingMessenger();
    const handle = await openSessionHandle(
      records,
      openRequester(host.messenger),
    );
    const labelsOf = collectLabels(handle.store);
    const commandId = await handle.store.getState().enqueueWriteCommand(RENAME);
    if (commandId === null) throw new Error("the queue refused the rename");
    const command = () =>
      handle.store
        .getState()
        .writeCommands.find((listed) => listed.commandId === commandId);
    await vi.waitFor(() =>
      expect(command()).toMatchObject({ delivery: "unknown-outcome" }),
    );

    records.lane.setIndexConfirmed(false);
    records.settle();
    handle.store.getState().retryWriteCommand(commandId);
    await vi.advanceTimersByTimeAsync(40_000);

    expect(command()).toMatchObject({ state: "pending", delivery: "queued" });
    expect(keysOf(host.messenger.calls)).toEqual([commandId]);

    records.lane.upsert([entryOf(ARTIFACT, { title: RENAME.title })]);
    records.lane.setIndexConfirmed(true);
    records.settle();
    await vi.advanceTimersByTimeAsync(30_000);

    await vi.waitFor(() =>
      expect(command()).toMatchObject({ state: "committed" }),
    );
    expect(keysOf(host.messenger.calls)).toEqual([commandId, commandId]);
    expect(host.applied).toEqual([commandId]);
    const changes = labelsOf(commandId);
    expect(changes.slice(changes.indexOf("Outcome unknown"))).toEqual([
      "Outcome unknown",
      "Applied by the host",
    ]);
  });

  it("reads Outcome unknown while its retry waits to dial again, and then commits", async () => {
    installFakeClock();
    const write = await failFirstAttempt(lostReply(), "unknown-outcome");
    write.messenger.setHandlers({
      "epic.renameArtifact": answeringFirst(droppedSend(false)),
    });

    write.retry();

    await vi.waitFor(() =>
      expect(write.command()).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 2,
      }),
    );
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(write.command()).toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([
      write.commandId,
      write.commandId,
      write.commandId,
    ]);
  });

  it("reads Outcome unknown while it waits for its keyed replay and while that is under way, and then commits", async () => {
    installFakeClock();
    const write = await failFirstAttempt(droppedSend(true), "queued");
    const held = Promise.withResolvers<{ updated: true; committedSeq: null }>();
    write.messenger.setHandlers({ "epic.renameArtifact": () => held.promise });
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(write.command()).toMatchObject({
      delivery: "sending",
      attempts: 2,
    });
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);
    held.resolve({ updated: true, committedSeq: null });

    await vi.waitFor(() =>
      expect(write.command()).toMatchObject({ state: "committed" }),
    );
    expect(keysOf(write.calls)).toEqual([write.commandId, write.commandId]);
  });

  it.each([
    ["may have arrived", true, "Outcome unknown"],
    ["never left", false, "Not sent yet"],
  ])(
    "says what is known of a task rename whose send %s while its replay waits, then commits it",
    async (_, mayHaveArrived, label) => {
      installFakeClock();
      let failed = false;
      const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "request-1",
        handlers: {
          "epic.updateTitle": () => {
            if (failed) return { updated: true };
            failed = true;
            throw droppedSend(mayHaveArrived);
          },
        },
      });
      const handle = await openSessionHandle(
        openRecords([entryOf(ARTIFACT, { title: "base" })]),
        openRequester(messenger),
      );

      const commandId = await handle.store.getState().enqueueWriteCommand({
        kind: "update-epic-title",
        title: "Renamed",
        updatedAt: 1,
      });
      if (commandId === null) throw new Error("the queue refused the rename");
      const command = () =>
        handle.store
          .getState()
          .writeCommands.find((listed) => listed.commandId === commandId);

      await vi.waitFor(() =>
        expect(command()).toMatchObject({ delivery: "queued", attempts: 1 }),
      );
      expect(shownFor(command()).statusLabel).toBe(label);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(command()).toMatchObject({ state: "committed" });
      expect(keysOf(messenger.calls)).toEqual([commandId, commandId]);
    },
  );

  it.each([
    { when: "after", confirmAfterMs: 33_500, inside: false },
    { when: "inside", confirmAfterMs: 9_000, inside: true },
  ])(
    "gives 30 s with Retry from the refusal of a held retry $when the 30 s of the lost reply",
    async ({ confirmAfterMs, inside }) => {
      installFakeClock();
      const write = await failFirstAttempt(lostReply(), "unknown-outcome");
      const lostAt = Date.now();
      const behind = await write.store
        .getState()
        .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
      if (behind === null) throw new Error("the queue refused the rename");

      write.records.lane.setIndexConfirmed(false);
      write.records.settle();
      write.retry();
      await vi.advanceTimersByTimeAsync(confirmAfterMs);
      const refusal: { atMs: number | null } = { atMs: null };
      disposals.push(
        write.store.subscribe(() => {
          if (write.command()?.delivery !== "unknown-outcome") return;
          refusal.atMs ??= Date.now();
        }),
      );
      write.records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
      write.records.lane.setIndexConfirmed(true);
      write.records.settle();
      // A held retry asks again within 30 s.
      for (let step = 0; step < 62 && refusal.atMs === null; step += 1) {
        await vi.advanceTimersByTimeAsync(500);
      }
      const refusedAt = refusal.atMs;
      if (refusedAt === null) throw new Error("the retry was not refused");
      expect(refusedAt - lostAt < 30_000).toBe(inside);
      expect(shownFor(write.command())).toEqual({
        statusLabel: "Outcome unknown",
        canRetry: true,
        canDiscard: false,
      });

      await vi.advanceTimersByTimeAsync(refusedAt + 29_000 - Date.now());
      expect(write.command()).toMatchObject({ state: "pending" });
      expect(keysOf(write.calls)).toEqual([write.commandId]);
      await vi.advanceTimersByTimeAsync(refusedAt + 31_000 - Date.now());

      expect(write.command()).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
      await expect(
        write.store.getState().waitForWriteCommand(behind),
      ).resolves.toMatchObject({ state: "committed" });
      expect(keysOf(write.calls)).toEqual([write.commandId, behind]);
    },
  );

  it("waits on a retry that is still dialling, however long, then commits it and the next write", async () => {
    installFakeClock();
    const host = openFailingMessenger(lostReply());
    const dial = holdingSecondDial(host);
    const write = await failFirstAttemptOver(
      host,
      dial.messenger,
      "unknown-outcome",
    );
    const lostAt = Date.now();
    const behind = await write.store
      .getState()
      .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
    if (behind === null) throw new Error("the queue refused the rename");

    await vi.advanceTimersByTimeAsync(lostAt + 25_000 - Date.now());
    write.retry();
    await dial.secondDial;
    await vi.advanceTimersByTimeAsync(lostAt + 40_000 - Date.now());
    expect(write.command()).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);
    expect(keysOf(write.calls)).toEqual([write.commandId]);
    dial.open();

    await expect(
      write.store.getState().waitForWriteCommand(write.commandId),
    ).resolves.toMatchObject({ state: "committed" });
    await expect(
      write.store.getState().waitForWriteCommand(behind),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([
      write.commandId,
      write.commandId,
      behind,
    ]);
  });

  it("waits out an index that is away for two minutes, then replays a lost keyed send by itself and lets the next write go", async () => {
    installFakeClock();
    const write = await failFirstAttempt(droppedSend(true), "queued");
    write.records.lane.setIndexConfirmed(false);
    write.records.settle();
    const behind = await write.store
      .getState()
      .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
    if (behind === null) throw new Error("the queue refused the rename");

    await vi.advanceTimersByTimeAsync(120_000);
    expect(write.command()).toMatchObject({
      state: "pending",
      delivery: "queued",
    });
    expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);
    expect(keysOf(write.calls)).toEqual([write.commandId]);
    write.records.lane.setIndexConfirmed(true);
    write.records.settle();
    // A held write asks again within 30 s.
    await vi.advanceTimersByTimeAsync(31_000);

    await expect(
      write.store.getState().waitForWriteCommand(write.commandId),
    ).resolves.toMatchObject({ state: "committed" });
    await expect(
      write.store.getState().waitForWriteCommand(behind),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([
      write.commandId,
      write.commandId,
      behind,
    ]);
  });

  it("commits when the host answers a retry it took before the deadline, and then lets the next write go", async () => {
    const { write, behind, answer, advanceTo } = await takeRetryNearDeadline();

    await advanceTo(31_000);
    answer.resolve({ updated: true, committedSeq: null });

    await expect(
      write.store.getState().waitForWriteCommand(write.commandId),
    ).resolves.toMatchObject({ state: "committed" });
    await expect(
      write.store.getState().waitForWriteCommand(behind),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([
      write.commandId,
      write.commandId,
      behind,
    ]);
  });

  it("waits 30 s from the loss of a taken retry's reply before it ends and lets the next write go", async () => {
    const { write, behind, answer, advanceTo } = await takeRetryNearDeadline();

    await advanceTo(35_000);
    answer.reject(lostReply());
    await vi.waitFor(() =>
      expect(write.command()).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      }),
    );
    await advanceTo(64_500);
    expect(write.command()).toMatchObject({ state: "pending" });
    expect(keysOf(write.calls)).toEqual([write.commandId, write.commandId]);
    await advanceTo(65_500);

    expect(write.command()).toMatchObject({
      state: "superseded",
      resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
    });
    expect(shownFor(write.command())).toEqual(ENDED_UNCONFIRMED);
    await expect(
      write.store.getState().waitForWriteCommand(behind),
    ).resolves.toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([
      write.commandId,
      write.commandId,
      behind,
    ]);
  });

  it.each([
    { fails: "cannot dial", failsDials: true },
    { fails: "is answered that the replay cache is full", failsDials: false },
  ])(
    "keeps asking under the same key while its retry $fails, then commits it and the next write",
    async ({ failsDials }) => {
      installFakeClock();
      const outage = { over: false };
      const host = openFailingMessenger(lostReply());
      const transport = recordingDials(host, () => failsDials && !outage.over);
      const write = await failFirstAttemptOver(
        host,
        transport.messenger,
        "unknown-outcome",
      );
      const lostAt = Date.now();
      const first = write.commandId;
      host.setHandlers({
        "epic.renameArtifact": () => {
          const isFirst = host.calls.at(-1)?.idempotencyKey === first;
          if (isFirst && !failsDials && !outage.over) throw cacheSaturated();
          return { updated: true, committedSeq: null };
        },
      });
      const behind = await write.store
        .getState()
        .enqueueWriteCommand({ ...RENAME, artifactId: OTHER_ARTIFACT });
      if (behind === null) throw new Error("the queue refused the rename");

      await vi.advanceTimersByTimeAsync(lostAt + 25_000 - Date.now());
      write.retry();
      // It asks again 4, 8, 16 and then 30 s after each failure.
      await vi.advanceTimersByTimeAsync(lostAt + 60_000 - Date.now());
      expect(write.command()).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 5,
      });
      expect(shownFor(write.command())).toEqual(UNKNOWN_WHILE_RETRYING);
      expect(transport.dials).toEqual([first, first, first, first, first]);
      outage.over = true;
      await vi.advanceTimersByTimeAsync(lostAt + 84_000 - Date.now());

      await expect(
        write.store.getState().waitForWriteCommand(first),
      ).resolves.toMatchObject({ state: "committed" });
      await expect(
        write.store.getState().waitForWriteCommand(behind),
      ).resolves.toMatchObject({ state: "committed" });
      expect(transport.dials).toEqual([
        ...[first, first, first, first, first, first],
        behind,
      ]);
      // A dial that fails reaches no host.
      expect(keysOf(host.calls)).toEqual(
        failsDials ? [first, first, behind] : transport.dials,
      );
    },
  );

  it("stays in doubt when its keyed send may have arrived and a peer retitles the artifact before the queue's retry", async () => {
    installFakeClock();
    const write = await failFirstAttempt(droppedSend(true), "queued");
    expect(await write.send()).toMatchObject({
      ok: false,
      failure: { kind: "queued" },
      mayHaveRun: true,
    });

    write.records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    write.records.settle();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(write.command()).toMatchObject(RETRIED_IN_DOUBT);
    expect(keysOf(write.calls)).toEqual([write.commandId]);
  });

  it("is sent again under the same key, and commits, when the pin shows the title its own attempt set", async () => {
    installFakeClock();
    const write = await failFirstAttempt(droppedSend(true), "queued");

    write.records.lane.upsert([entryOf(ARTIFACT, { title: "New" })]);
    write.records.settle();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(write.command()).toMatchObject({ state: "committed" });
    expect(keysOf(write.calls)).toEqual([write.commandId, write.commandId]);
  });

  it("stays committed when a peer retitles the artifact afterwards", async () => {
    const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
    const host = openMessenger();
    const { handle, worker } = await openSessionWithWorker(
      records,
      openRequester(host.messenger),
    );
    const commandId = await handle.store.getState().enqueueWriteCommand(RENAME);
    if (commandId === null) throw new Error("the queue refused the rename");
    await vi.waitFor(() =>
      expect(keysOf(host.messenger.calls)).toEqual([commandId]),
    );
    host.release();
    await expect(
      handle.store.getState().waitForWriteCommand(commandId),
    ).resolves.toMatchObject({ state: "committed" });

    records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    records.settle();
    await worker.flush();

    expect(
      handle.store
        .getState()
        .writeCommands.find((listed) => listed.commandId === commandId),
    ).toMatchObject({ state: "committed" });
  });
});

describe("a write whose attempt did not run", () => {
  it.each([
    [
      "its send never left and a peer sets the title it would set",
      droppedSend(false),
      RENAME.title,
    ],
    [
      "the host refused it unrun and a peer sets another title",
      cacheSaturated(),
      "peer",
    ],
  ])(
    "ends superseded, not sent again, when %s before the replay",
    async (_, failure, title) => {
      installFakeClock();
      const write = await failFirstAttempt(failure, "queued");
      expect(await write.send()).toMatchObject({
        ok: false,
        failure: { kind: "queued" },
        mayHaveRun: false,
      });
      expect(shownFor(write.command()).statusLabel).toBe("Not sent yet");

      write.records.lane.upsert([entryOf(ARTIFACT, { title })]);
      write.records.settle();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(write.command()).toMatchObject({ state: "superseded" });
      expect(keysOf(write.calls)).toEqual([write.commandId]);
    },
  );
});

describe("a write the host took and answered it did not run", () => {
  it.each([
    ["its replay cache was full", cacheSaturated()],
    ["it could not take the write", droppedSend(false)],
  ])(
    "stays in doubt with Retry past the replay window, and is never shown applied, when %s",
    async (_, refusal) => {
      installFakeClock();
      const records = openRecords([entryOf(ARTIFACT, { title: "base" })]);
      const answer = Promise.withResolvers<{
        updated: true;
        committedSeq: null;
      }>();
      const host = openFailingMessenger(answer.promise);
      const handle = await openSessionHandle(
        records,
        openRequester(failingFirstDial(host)),
      );
      const labelsOf = collectLabels(handle.store);
      const commandId = await handle.store
        .getState()
        .enqueueWriteCommand(RENAME);
      if (commandId === null) throw new Error("the queue refused the rename");
      const command = () =>
        handle.store
          .getState()
          .writeCommands.find((listed) => listed.commandId === commandId);
      await vi.waitFor(() =>
        expect(command()).toMatchObject({ delivery: "queued", attempts: 1 }),
      );

      records.lane.setIndexConfirmed(false);
      records.settle();
      await vi.advanceTimersByTimeAsync(COMMAND_AUTO_RETRY_WINDOW_MS - 40_000);
      expect(keysOf(host.calls)).toEqual([]);
      records.lane.setIndexConfirmed(true);
      records.settle();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(keysOf(host.calls)).toEqual([commandId]);

      records.lane.upsert([entryOf(ARTIFACT, { title: RENAME.title })]);
      records.settle();
      records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
      records.settle();
      // The window ends while the request is still out.
      await vi.advanceTimersByTimeAsync(30_000);
      answer.reject(refusal);
      await vi.advanceTimersByTimeAsync(31_000);

      expect(shownFor(command())).toEqual({
        statusLabel: "Outcome unknown",
        canRetry: true,
        canDiscard: false,
      });
      expect(command()).toMatchObject({ state: "pending" });
      expect(labelsOf(commandId)).not.toContain("Applied by the host");
      expect(keysOf(host.calls)).toEqual([commandId]);

      records.lane.upsert([entryOf(ARTIFACT, { title: "base" })]);
      records.settle();
      handle.store.getState().retryWriteCommand(commandId);

      await vi.waitFor(() =>
        expect(command()).toMatchObject({ state: "committed" }),
      );
      expect(keysOf(host.calls)).toEqual([commandId, commandId]);
    },
  );
});

function loseRole(seam: LaneSeam): void {
  seam.worker.status.emitFrame(
    {
      kind: "permissionChanged",
      authorityEpoch: seam.records.authority(),
      // Unchanged: an advance discards the rows and waits for new records.
      securityEpoch: 1,
      permissionRole: null,
      hasBinaryPayload: false,
    },
    null,
  );
}

async function openSeam(): Promise<LaneSeam> {
  const seam = await openLaneSeam([
    entryOf(ARTIFACT, { title: "base" }),
    entryOf(OTHER_ARTIFACT, { title: "base" }),
  ]);
  disposals.push(() => seam.dispose());
  seam.records.pin(ARTIFACT);
  seam.records.pin(OTHER_ARTIFACT);
  return seam;
}

/** A rename the store queued, with the intent main's standing is asked of. */
async function enqueueRename(seam: LaneSeam, artifactId: string) {
  const commandId = await seam.handle.store
    .getState()
    .enqueueWriteCommand({ ...RENAME, artifactId });
  if (commandId === null) throw new Error("the queue refused the rename");
  const request = seam.enqueued.at(-1);
  if (typeof request !== "object" || request === null) {
    throw new Error("nothing was enqueued");
  }
  const intent = readWriteCommandIntent(Reflect.get(request, "intent"));
  if (intent === null || !isLaneWriteIntent(intent)) {
    throw new Error("the enqueue carried no lane write");
  }
  return {
    commandId,
    intent,
    standing: (): LaneWriteStanding =>
      seam.handle.store.getState().laneWriteStanding(commandId, intent, null),
  };
}

/** A rename whose request is at the seam's host, unanswered. */
async function sendRename(seam: LaneSeam) {
  const write = await enqueueRename(seam, ARTIFACT);
  await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
  expect(write.standing()).toBe("send");
  return write;
}

describe("a lane write's standing as the store answers it", () => {
  it("holds while the role is not answered", async () => {
    const seam = await openSeam();
    const write = await sendRename(seam);

    // The store's role alone: a status lane with no role also withdraws the
    // record mode, which holds the write by itself.
    seam.handle.projection.apply({ permissionRole: null }, 1);

    expect(seam.handle.store.getState()).toMatchObject({
      permissionRole: null,
      accessLost: false,
    });
    expect(seam.handle.store.getState().artifactRecordMode).not.toBeNull();
    expect(seam.commandOf(write.commandId).state).toBe("pending");
    expect(write.standing()).toBe("hold");

    seam.handle.projection.apply({ permissionRole: "editor" }, 1);

    expect(write.standing()).toBe("send");
  });

  it("refuses once access is lost", async () => {
    const seam = await openSeam();
    const write = await sendRename(seam);

    loseRole(seam);

    await vi.waitFor(() =>
      expect(seam.handle.store.getState().accessLost).toBe(true),
    );
    expect(write.standing()).toBe("refuse");
  });

  it("abandons a queued rename unsent once the task moves to another authority with identical rows", async () => {
    const seam = await openSeam();
    const first = await sendRename(seam);
    const queued = await enqueueRename(seam, OTHER_ARTIFACT);
    expect(queued.standing()).toBe("send");

    const next = "epoch-next";
    seam.records.lane.changeAuthorityEpoch(next);
    seam.records.settle();
    const opened = seam.worker.sessions(RECORDS).length;
    seam.worker.status.emitFrame(statusSnapshot(next, "state2Index1"), null);
    await vi.waitFor(() =>
      expect(seam.worker.sessions(RECORDS)).toHaveLength(opened + 1),
    );
    const lead = seam.worker.latest(RECORDS);
    openOn(lead, 2, 0);
    lead.emitFrame(stateSnapshot(next, "Title"), null);
    await seam.worker.settle();

    expect(queued.standing()).toBe("refuse");
    seam.requests[0].answer(COMMITTED_AT_SEAM);
    await vi.waitFor(() =>
      expect(seam.commandOf(queued.commandId)).toMatchObject({
        state: "abandoned",
      }),
    );
    expect(seam.requests.map((request) => request.commandId)).toEqual([
      first.commandId,
    ]);
  });

  it("refuses a disposed handle's write, and its request still in the coordinator is not sent", async () => {
    const seam = await openSeam();
    const write = await sendRename(seam);
    const host = openMessenger();
    const requester = openRequester(host.messenger);
    const blocker = sendBlocker(requester, RENAME);
    const outcome = outcomeOf(
      dispatchEpicWriteCommand(
        {
          epicId: EPIC,
          requester: () => requester,
          owner: AUTHENTICATED_USER_FIXTURE_ID,
          lane: {
            standing: write.standing,
            handedOff: () =>
              seam.handle.store
                .getState()
                .laneWriteHandedOff(write.commandId, 1, write.intent),
          },
        },
        write.commandId,
        write.intent,
      ),
    );

    seam.handle.dispose();
    expect(write.standing()).toBe("refuse");
    host.release();
    await blocker;

    expect(await outcome).toMatchObject(ABANDONED);
    expect(keysOf(host.messenger.calls)).toEqual([BLOCKER]);
  });
});
