import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { epicMutationKeys } from "@/lib/query-keys";
import { useArtifactRowDeletePending } from "@/hooks/epic/use-artifact-row-delete";
import {
  deleteArtifactSelection,
  type ArtifactDeleteOutcome,
} from "@/lib/artifacts/delete-artifact-selection";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { epicStateSubscribeServerFrameSchemaV16 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type {
  EpicArtifactRecord,
  EpicDeletedArtifactRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import type { TicketStatus } from "@traycer/protocol/common/registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  EPIC_STATE_SUBSCRIBE_METHOD,
  EpicStateStreamClient,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import {
  EPIC_STATUS_SUBSCRIBE_METHOD,
  EpicStatusStreamClient,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  CommandRecord,
  CommandSendFailure,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicLaneUnaries } from "../runtime/epic-replica-runtime";
import {
  classifyEpicWriteCommandFailure,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
} from "../runtime/epic-write-command";
import { dispatchEpicWriteCommand } from "../runtime/epic-write-command-dispatch";
import {
  deriveEpicWriteCommandAlert,
  summarizeEpicWriteCommands,
} from "@/lib/epic-sync-pill-state";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import { settleEpicTitleWrite } from "@/lib/epic-title-write-settlement";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "../test-support/open-store-for-test";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { ExpiredEpicWriteOutcomeError } from "@/lib/local-epic-write-outcome";
import {
  useEpicDeleteArtifact,
  useEpicDeleteArtifactInBatch,
  useEpicRenameArtifact,
  useEpicUpdateArtifactStatus,
} from "@/hooks/epic/use-epic-node-mutations";
import { toastFromOwnerHostBatchWriteFailuresWithUnconfirmed } from "@/lib/owner-host-write-error-toast";

import { UNARY_CAPABILITY_IDEMPOTENCY_KEY } from "@traycer/protocol/framework/ws-protocol";
import {
  FakePoolEndpoint,
  realPoolMessengerStack,
  wireFatal,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: vi.fn(),
}));

const toastMock = vi.hoisted(() =>
  Object.assign(
    vi.fn(
      (_message: string, _options: { readonly id?: string } | undefined) =>
        undefined,
    ),
    {
      error: vi.fn(),
      success: vi.fn(),
      message: vi.fn(),
      warning: vi.fn(),
      dismiss: vi.fn(),
    },
  ),
);

vi.mock("sonner", () => ({ toast: toastMock }));

const EPIC_ID = "minimal-rename-hold-epic";
const POOL_HOST = POOL_HOST_ID;
const COMPUTER_HOST = "rename-hold-computer";
const INITIAL_EPOCH = "rename-hold-epoch-1";
const REPLACEMENT_EPOCH = "rename-hold-epoch-2";
const INITIAL_TITLE = "Alpha";
const TARGET_TITLE = "Beta";
const SUCCESSOR_TITLE = "Gamma";
const THIRD_TITLE = "Delta";
const POOL_ENTRY = poolHostDirectoryEntry("wss://pool.test/rpc");
if (POOL_ENTRY === null) throw new Error("pool fixture must build");

type WriteReply =
  | { readonly hostId: string; readonly deleted?: boolean }
  | CommandSendFailure;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

interface SentWrite {
  readonly commandId: string;
  readonly intent: EpicWriteCommandIntent;
  readonly resolve: (reply: WriteReply) => void;
  readonly completion: Promise<WriteReply>;
  readonly commandStatesAtDispatch: ReadonlyMap<string, string>;
}

interface RenameRig {
  readonly handle: OpenedStoreForTest;
  readonly dispatches: SentWrite[];
  readonly nextDispatch: () => Promise<SentWrite>;
  readonly emitArtifactChanges: (
    upserts: readonly EpicArtifactRecord[],
    tombstones: readonly EpicDeletedArtifactRecord[],
    sequence: number,
  ) => Promise<void>;
  readonly emitTitle: (
    title: string,
    updatedAt: number,
    sequence: number,
  ) => Promise<void>;
  readonly emitReplacement: (title: string) => Promise<void>;
  readonly emitArtifactReplacement: (
    artifacts: readonly EpicArtifactRecord[],
  ) => Promise<void>;
  readonly emitArtifactReplacementAt: (
    artifacts: readonly EpicArtifactRecord[],
    authorityEpoch: string,
  ) => Promise<void>;
  readonly resumeArtifactView: (position: number) => Promise<void>;
  readonly emitResumeTooOld: (title: string) => Promise<void>;
  readonly emitStatusAuthority: (authorityEpoch: string) => void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred answer was resolved before initialization");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value) => resolvePromise(value) };
}

type WriteCommand = (
  commandId: string,
  intent: EpicWriteCommandIntent,
) => Promise<WriteReply>;

interface PoolWireWriteHarness {
  readonly messenger: MockHostMessenger<typeof hostRpcRegistry>;
  readonly sendWriteCommand: WriteCommand;
  readonly releaseAnswer: () => void;
  readonly dispose: () => void;
}

function poolWireWriteHarness(
  code:
    | "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
    | "E_WRITE_NOT_STARTED"
    | ((
        method: string,
        artifactId: string | null,
      ) => "E_IDEMPOTENCY_OUTCOME_UNKNOWN" | "E_WRITE_NOT_STARTED"),
): PoolWireWriteHarness {
  const answer = deferred<void>();
  const queryClient = new QueryClient();
  const requestId = "pool-artifact-wire-answer";
  const errorFor = async (
    method: string,
    artifactId: string | null,
  ): Promise<never> => {
    await answer.promise;
    const replyCode =
      typeof code === "function" ? code(method, artifactId) : code;
    const error = HostRpcError.fromWireEnvelope(
      {
        code: replyCode,
        message:
          replyCode === "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
            ? "The authoritative write outcome could not be confirmed."
            : "The authoritative write did not start.",
      },
      requestId,
      method,
    );
    markTargetAnswer(error);
    throw error;
  };
  const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => requestId,
    handlers: {
      "epic.renameArtifact": () => errorFor("epic.renameArtifact", null),
      "epic.deleteArtifact": ({ artifactId }) =>
        errorFor("epic.deleteArtifact", artifactId),
      "epic.reparentArtifact": () => errorFor("epic.reparentArtifact", null),
      "epic.updateArtifactStatus": () =>
        errorFor("epic.updateArtifactStatus", null),
      "epic.updateTitle": () => errorFor("epic.updateTitle", null),
    },
  });
  const spine = new HostClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST ? POOL_ENTRY : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-write-test-token",
    }),
  );
  const requester = spine.createRequesterForHostId(POOL_HOST);
  return {
    messenger,
    sendWriteCommand: async (commandId, intent) => {
      try {
        return await dispatchEpicWriteCommand(
          {
            epicId: EPIC_ID,
            requester: () => requester,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          commandId,
          intent,
        );
      } catch (error: unknown) {
        return classifyEpicWriteCommandFailure(error);
      }
    },
    releaseAnswer: () => answer.resolve(),
    dispose: () => {
      answer.resolve();
      spine.dispose();
      queryClient.clear();
    },
  };
}

function expectPoolArtifactDeleteCall(
  messenger: MockHostMessenger<typeof hostRpcRegistry>,
  index: number,
  artifactId: string,
  commandId: string,
): void {
  const call = messenger.calls.at(index);
  if (call === undefined) throw new Error("expected pool delete call");
  expect(call.method).toBe("epic.deleteArtifact");
  expect(call.idempotencyKey).toBe(commandId);
  expect(call.authority.endpoint.hostId).toBe(POOL_HOST);
  if (
    typeof call.params !== "object" ||
    call.params === null ||
    !("epicId" in call.params) ||
    !("artifactId" in call.params)
  ) {
    throw new Error("expected epic and artifact ids in pool delete params");
  }
  expect(call.params.epicId).toBe(EPIC_ID);
  expect(call.params.artifactId).toBe(artifactId);
}

function makeRig(
  hostId: string,
  sendWriteCommand: WriteCommand | undefined,
): RenameRig {
  const transport = new FakeStreamClient(true);
  const waitingDispatches: Array<(write: SentWrite) => void> = [];
  const availableDispatches: SentWrite[] = [];
  const dispatches: SentWrite[] = [];
  let commandStatesAtDispatch = (): ReadonlyMap<string, string> => new Map();
  const laneUnaries: EpicLaneUnaries = absentLaneUnaries();

  const stateStreamClientFactory = (
    epicId: string,
    callbacks: ConstructorParameters<
      typeof EpicStateStreamClient
    >[0]["callbacks"],
    resumeProvider: ConstructorParameters<
      typeof EpicStateStreamClient
    >[0]["resumeProvider"],
  ) => {
    const client = new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId,
      callbacks,
      resumeProvider,
    });
    stateSession().negotiatedSchemaVersion = { major: 1, minor: 6 };
    return client;
  };
  const statusStreamClientFactory = (
    epicId: string,
    callbacks: ConstructorParameters<
      typeof EpicStatusStreamClient
    >[0]["callbacks"],
  ) =>
    new EpicStatusStreamClient({
      wsStreamClient: transport,
      epicId,
      callbacks,
    });
  const statusIndex = (): number =>
    transport.subscribes.findIndex(
      (entry) => entry.method === EPIC_STATUS_SUBSCRIBE_METHOD,
    );
  const stateIndex = (): number =>
    transport.subscribes.findLastIndex(
      (entry) => entry.method === EPIC_STATE_SUBSCRIBE_METHOD,
    );
  const statusSession = () => {
    const index = statusIndex();
    const session = transport.sessions.at(index);
    if (index < 0 || session === undefined) {
      throw new Error("the actual status lane session was not opened");
    }
    return session;
  };
  const stateSession = () => {
    const index = stateIndex();
    const session = transport.sessions.at(index);
    if (index < 0 || session === undefined) {
      throw new Error("the actual state lane session was not opened");
    }
    return session;
  };

  const handle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: null,
      factories: {
        laneSelection: {
          support: () => "supported",
          subscribeSupport: () => () => {},
          unaries: laneUnaries,
          stateStreamClientFactory,
          statusStreamClientFactory,
          artifactStreamClientFactory: () => ({
            applyUpdate: () => undefined,
            awareness: () => undefined,
            close: () => undefined,
          }),
        },
      },
      writeCommand: (commandId, intent) => {
        const answer = deferred<WriteReply>();
        const completion =
          sendWriteCommand === undefined
            ? answer.promise
            : sendWriteCommand(commandId, intent);
        const sent: SentWrite = {
          commandId,
          intent,
          resolve: answer.resolve,
          completion,
          commandStatesAtDispatch: commandStatesAtDispatch(),
        };
        dispatches.push(sent);
        const waiter = waitingDispatches.shift();
        if (waiter === undefined) availableDispatches.push(sent);
        else waiter(sent);
        return completion;
      },
    },
    hostId,
  );

  const nextDispatch = (): Promise<SentWrite> => {
    const available = availableDispatches.shift();
    if (available !== undefined) return Promise.resolve(available);
    return new Promise((resolve) => waitingDispatches.push(resolve));
  };

  commandStatesAtDispatch = () => {
    const states = new Map<string, string>();
    for (const record of handle.store.getState().writeCommands) {
      states.set(record.commandId, record.state);
    }
    return states;
  };

  function emitStatusAuthority(authorityEpoch: string): void {
    const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch,
      securityEpoch: authorityEpoch === INITIAL_EPOCH ? 1 : 2,
      permissionRole: "editor",
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    statusSession().emit(parsed, null);
  }

  async function emitReplacementSnapshot(
    title: string,
    artifacts: readonly EpicArtifactRecord[],
    authorityEpoch: string,
  ): Promise<void> {
    emitStatusAuthority(authorityEpoch);
    await drain(handle);
    const parsed = epicStateSubscribeServerFrameSchemaV16.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch,
      basis: "authorityEpochChanged",
      position: 1,
      reconciledWithCloud: true,
      epicMeta: { revision: 1, meta: { title, updatedAt: 3000 } },
      artifactRecords: [...artifacts],
      deletedArtifacts: [],
      commentThreads: [],
    });
    stateSession().emit(parsed, null);
    await drain(handle);
  }

  async function emitReplacement(title: string): Promise<void> {
    await emitReplacementSnapshot(title, [], REPLACEMENT_EPOCH);
  }

  async function emitArtifactReplacement(
    artifacts: readonly EpicArtifactRecord[],
  ): Promise<void> {
    await emitReplacementSnapshot(INITIAL_TITLE, artifacts, REPLACEMENT_EPOCH);
  }

  async function emitResumeTooOld(title: string): Promise<void> {
    const parsed = epicStateSubscribeServerFrameSchemaV16.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: INITIAL_EPOCH,
      basis: "resumeTooOld",
      position: 1,
      reconciledWithCloud: true,
      epicMeta: { revision: 1, meta: { title, updatedAt: 4000 } },
      artifactRecords: [],
      deletedArtifacts: [],
      commentThreads: [],
    });
    stateSession().emit(parsed, null);
    await drain(handle);
  }

  const emitTitle = async (
    title: string,
    updatedAt: number,
    sequence: number,
  ): Promise<void> => {
    const parsed = epicStateSubscribeServerFrameSchemaV16.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: INITIAL_EPOCH,
      seq: sequence,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: { revision: sequence, meta: { title, updatedAt } },
    });
    stateSession().emit(parsed, null);
    await drain(handle);
  };

  async function emitArtifactChanges(
    upserts: readonly EpicArtifactRecord[],
    tombstones: readonly EpicDeletedArtifactRecord[],
    sequence: number,
  ): Promise<void> {
    const parsed = epicStateSubscribeServerFrameSchemaV16.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: INITIAL_EPOCH,
      seq: sequence,
      artifactUpserts: [...upserts],
      artifactTombstones: [...tombstones],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (parsed.kind !== "delta") {
      throw new Error("expected an artifact state delta");
    }
    stateSession().emit(parsed, null);
    await drain(handle);
  }

  emitStatusAuthority(INITIAL_EPOCH);
  const initial = epicStateSubscribeServerFrameSchemaV16.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: INITIAL_EPOCH,
    basis: "cold",
    position: 1,
    reconciledWithCloud: true,
    epicMeta: {
      revision: 1,
      meta: { title: INITIAL_TITLE, updatedAt: 1000 },
    },
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
  });
  stateSession().emit(initial, null);

  return {
    handle,
    dispatches,
    nextDispatch,
    emitArtifactChanges,
    emitTitle,
    emitReplacement,
    emitArtifactReplacement,
    emitArtifactReplacementAt: (artifacts, authorityEpoch) =>
      emitReplacementSnapshot(INITIAL_TITLE, artifacts, authorityEpoch),
    async resumeArtifactView(position) {
      stateSession().emitStatus("reconnecting");
      stateSession().emitStatus("open");
      stateSession().emit(
        epicStateSubscribeServerFrameSchemaV16.parse({
          kind: "resumed",
          hasBinaryPayload: false,
          authorityEpoch: INITIAL_EPOCH,
          position,
          reconciledWithCloud: true,
        }),
        null,
      );
      await drain(handle);
    },
    emitResumeTooOld,
    emitStatusAuthority,
  };
}

async function drain(handle: OpenedStoreForTest): Promise<void> {
  await handle.flush();
}

async function enqueueTitle(
  handle: OpenedStoreForTest,
  title: string,
  updatedAt: number,
): Promise<string> {
  const commandId = await handle.store
    .getState()
    .enqueueWriteCommand({ kind: "update-epic-title", title, updatedAt });
  if (commandId === null) throw new Error("the title command was not enqueued");
  return commandId;
}

type EpicWriteCommandRecord = CommandRecord<EpicWriteCommandIntent>;

function recordFor(
  handle: OpenedStoreForTest,
  commandId: string,
): EpicWriteCommandRecord {
  const record = handle.store
    .getState()
    .writeCommands.find((candidate) => candidate.commandId === commandId);
  if (record === undefined)
    throw new Error("the write command was not retained");
  return record;
}

function waitForRecord(
  handle: OpenedStoreForTest,
  commandId: string,
  predicate: (record: EpicWriteCommandRecord) => boolean,
): Promise<EpicWriteCommandRecord> {
  const current = recordFor(handle, commandId);
  if (predicate(current)) return Promise.resolve(current);
  return new Promise((resolve) => {
    const unsubscribe = handle.store.subscribe((state) => {
      const record = state.writeCommands.find(
        (candidate) => candidate.commandId === commandId,
      );
      if (record === undefined || !predicate(record)) return;
      unsubscribe();
      resolve(record);
    });
  });
}

type QueuedArtifactIntent = Exclude<
  EpicWriteCommandIntent,
  { readonly kind: "update-epic-title" }
>;
type SpecRecord = Extract<EpicArtifactRecord, { readonly kind: "spec" }>;
type TicketRecord = Extract<EpicArtifactRecord, { readonly kind: "ticket" }>;
/** A 1.6 ticket, which names an assignee. */
type OlderTicketRecord = TicketRecord & { readonly assignee: string };
type SpecTombstone = Extract<
  EpicDeletedArtifactRecord,
  { readonly kind: "spec" }
>;

const ARTIFACT_ID = "artifact-write-hold-target";
const TICKET_ID = "artifact-write-hold-ticket";
const PARENT_ONE_ID = "artifact-write-hold-parent-one";
const PARENT_TWO_ID = "artifact-write-hold-parent-two";
const PARENT_THREE_ID = "artifact-write-hold-parent-three";

function specRecord(
  id: string,
  title: string,
  parentId: string | null,
  revision: number,
): SpecRecord {
  return {
    kind: "spec",
    id,
    folderName: id,
    title,
    createdAt: 1000,
    updatedAt: 1000,
    createdManually: false,
    parentId,
    layout: "folder",
    revision,
  };
}

function olderTicketRecord(
  title: string,
  status: TicketStatus,
  revision: number,
): OlderTicketRecord {
  return {
    kind: "ticket",
    id: TICKET_ID,
    folderName: TICKET_ID,
    title,
    createdAt: 1000,
    updatedAt: 1000,
    createdManually: false,
    parentId: null,
    layout: "folder",
    revision,
    assignee: "",
    status,
  };
}

function specTombstone(revision: number): SpecTombstone {
  return {
    kind: "spec",
    id: ARTIFACT_ID,
    title: "Plan",
    deletedAt: "2026-11-28T00:00:00.000Z",
    folderName: ARTIFACT_ID,
    parentId: null,
    createdAt: 1000,
    createdManually: false,
    status: null,
    revision,
  };
}

interface ArtifactWriteScenario {
  readonly name: string;
  readonly hostId: string;
  readonly intent: QueuedArtifactIntent;
  readonly seed: readonly EpicArtifactRecord[];
  readonly targetUpserts: readonly EpicArtifactRecord[];
  readonly targetTombstones: readonly EpicDeletedArtifactRecord[];
  readonly changedUpserts: readonly EpicArtifactRecord[];
  readonly expectTarget: (rig: RenameRig) => void;
  readonly expectChanged: (rig: RenameRig) => void;
}

const PARENTS = [
  specRecord(PARENT_ONE_ID, "One", null, 1),
  specRecord(PARENT_TWO_ID, "Two", null, 1),
  specRecord(PARENT_THREE_ID, "Three", null, 1),
];

const RENAME_HOLD: ArtifactWriteScenario = {
  name: "rename",
  hostId: POOL_HOST,
  intent: {
    kind: "rename-artifact",
    artifactId: ARTIFACT_ID,
    title: "Beta",
  },
  seed: [specRecord(ARTIFACT_ID, "Alpha", null, 1)],
  targetUpserts: [specRecord(ARTIFACT_ID, "Beta", null, 2)],
  targetTombstones: [],
  changedUpserts: [specRecord(ARTIFACT_ID, "Peer title", null, 3)],
  expectTarget: (rig) =>
    expect(rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title).toBe(
      "Beta",
    ),
  expectChanged: (rig) =>
    expect(rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title).toBe(
      "Peer title",
    ),
};

const REPARENT_HOLD: ArtifactWriteScenario = {
  name: "reparent",
  hostId: POOL_HOST,
  intent: {
    kind: "reparent-artifact",
    artifactId: ARTIFACT_ID,
    parentId: PARENT_ONE_ID,
  },
  seed: [...PARENTS, specRecord(ARTIFACT_ID, "Child", null, 1)],
  targetUpserts: [specRecord(ARTIFACT_ID, "Child", PARENT_ONE_ID, 2)],
  targetTombstones: [],
  changedUpserts: [specRecord(ARTIFACT_ID, "Child", PARENT_THREE_ID, 3)],
  expectTarget: (rig) =>
    expect(
      rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.parentId,
    ).toBe(PARENT_ONE_ID),
  expectChanged: (rig) =>
    expect(
      rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.parentId,
    ).toBe(PARENT_THREE_ID),
};

const STATUS_HOLD: ArtifactWriteScenario = {
  name: "ticket status",
  hostId: COMPUTER_HOST,
  intent: {
    kind: "update-artifact-status",
    artifactId: TICKET_ID,
    artifactType: "ticket",
    status: 1,
  },
  seed: [olderTicketRecord("Task", 0, 1)],
  targetUpserts: [olderTicketRecord("Task", 1, 2)],
  targetTombstones: [],
  changedUpserts: [olderTicketRecord("Task", 2, 3)],
  expectTarget: (rig) =>
    expect(rig.handle.store.getState().artifacts.byId[TICKET_ID]?.status).toBe(
      1,
    ),
  expectChanged: (rig) =>
    expect(rig.handle.store.getState().artifacts.byId[TICKET_ID]?.status).toBe(
      2,
    ),
};

const DELETE_HOLD: ArtifactWriteScenario = {
  name: "delete",
  hostId: POOL_HOST,
  intent: { kind: "delete-artifact", artifactId: ARTIFACT_ID },
  seed: [specRecord(ARTIFACT_ID, "Plan", null, 1)],
  targetUpserts: [],
  targetTombstones: [specTombstone(2)],
  changedUpserts: [specRecord(ARTIFACT_ID, "Plan", null, 3)],
  expectTarget: (rig) =>
    expect(
      Object.hasOwn(rig.handle.store.getState().artifacts.byId, ARTIFACT_ID),
    ).toBe(false),
  expectChanged: (rig) =>
    expect(
      Object.hasOwn(rig.handle.store.getState().artifacts.byId, ARTIFACT_ID),
    ).toBe(true),
};

const ARTIFACT_WRITE_CASES = [
  RENAME_HOLD,
  REPARENT_HOLD,
  STATUS_HOLD,
  DELETE_HOLD,
] as const;

const POOL_ARTIFACT_WIRE_CASES = [
  {
    name: "rename",
    scenario: RENAME_HOLD,
    method: "epic.renameArtifact",
    field: "rename",
  },
  {
    name: "reparent",
    scenario: REPARENT_HOLD,
    method: "epic.reparentArtifact",
    field: "reparent",
  },
  {
    name: "status",
    scenario: STATUS_HOLD,
    method: "epic.updateArtifactStatus",
    field: "status",
  },
  {
    name: "delete",
    scenario: DELETE_HOLD,
    method: "epic.deleteArtifact",
    field: null,
  },
] as const;

interface ArtifactSuccessorScenario {
  readonly name: string;
  readonly first: ArtifactWriteScenario;
  readonly successor: QueuedArtifactIntent;
  readonly successorUpserts: readonly EpicArtifactRecord[];
}

const ARTIFACT_SUCCESSOR_CASES: readonly ArtifactSuccessorScenario[] = [
  {
    name: "rename successor",
    first: RENAME_HOLD,
    successor: {
      kind: "rename-artifact",
      artifactId: ARTIFACT_ID,
      title: "Gamma",
    },
    successorUpserts: [specRecord(ARTIFACT_ID, "Gamma", null, 3)],
  },
  {
    name: "reparent successor",
    first: REPARENT_HOLD,
    successor: {
      kind: "reparent-artifact",
      artifactId: ARTIFACT_ID,
      parentId: PARENT_TWO_ID,
    },
    successorUpserts: [specRecord(ARTIFACT_ID, "Child", PARENT_TWO_ID, 3)],
  },
  {
    name: "status successor",
    first: STATUS_HOLD,
    successor: {
      kind: "update-artifact-status",
      artifactId: TICKET_ID,
      artifactType: "ticket",
      status: 2,
    },
    successorUpserts: [olderTicketRecord("Task", 2, 3)],
  },
];

const ARTIFACT_HELD_FAILURES: readonly {
  readonly name: string;
  readonly scenario: ArtifactWriteScenario;
  readonly reply: CommandSendFailure;
}[] = [
  {
    name: "rename refusal",
    scenario: RENAME_HOLD,
    reply: {
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "permission denied",
        retryable: false,
      },
    },
  },
  {
    name: "reparent pre-send failure",
    scenario: REPARENT_HOLD,
    reply: {
      kind: "queued",
      reason: "request was not sent",
      boundedRetry: false,
      retryAfterMs: null,
    },
  },
  {
    name: "status retryable transport failure",
    scenario: STATUS_HOLD,
    reply: {
      kind: "queued",
      reason: "the unary dial failed after its retry budget",
      boundedRetry: true,
      retryAfterMs: 1000,
    },
  },
  {
    name: "delete unknown outcome",
    scenario: DELETE_HOLD,
    reply: {
      kind: "unknown-outcome",
      reason: "the response was lost",
    },
  },
];

async function enqueueArtifactWrite(
  handle: OpenedStoreForTest,
  intent: QueuedArtifactIntent,
): Promise<string> {
  const commandId = await handle.store.getState().enqueueWriteCommand(intent);
  if (commandId === null)
    throw new Error("the artifact command was not enqueued");
  return commandId;
}

async function seedArtifactScenario(
  rig: RenameRig,
  scenario: ArtifactWriteScenario,
): Promise<void> {
  await rig.emitArtifactChanges(scenario.seed, [], 2);
}

async function emitScenarioTarget(
  rig: RenameRig,
  scenario: ArtifactWriteScenario,
  sequence: number,
): Promise<void> {
  await rig.emitArtifactChanges(
    scenario.targetUpserts,
    scenario.targetTombstones,
    sequence,
  );
  scenario.expectTarget(rig);
}

async function beginUnqueuedOverlay(
  rig: RenameRig,
  scenario: ArtifactWriteScenario,
): Promise<string | null> {
  if (scenario.intent.kind === "rename-artifact") {
    return rig.handle.store
      .getState()
      .beginRenameMutation(scenario.intent.artifactId, scenario.intent.title);
  }
  if (scenario.intent.kind === "reparent-artifact") {
    return rig.handle.store
      .getState()
      .beginReparentMutation(
        scenario.intent.artifactId,
        scenario.intent.parentId,
      );
  }
  return null;
}

interface HeldSuccessor {
  readonly firstId: string;
  readonly first: SentWrite;
  readonly firstResult: Promise<CommandRecord<EpicWriteCommandIntent>>;
  readonly secondId: string;
  readonly secondDispatch: Promise<SentWrite>;
}

async function holdFirstThenQueueSuccessor(
  rig: RenameRig,
  successorTitle: string,
  successorUpdatedAt: number,
): Promise<HeldSuccessor> {
  await drain(rig.handle);
  const firstDispatch = rig.nextDispatch();
  const firstId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
  const first = await firstDispatch;
  await rig.emitTitle(TARGET_TITLE, 2000, 2);
  const firstResult = rig.handle.store.getState().waitForWriteCommand(firstId);
  const secondDispatch = rig.nextDispatch();
  const secondId = await enqueueTitle(
    rig.handle,
    successorTitle,
    successorUpdatedAt,
  );
  return { firstId, first, firstResult, secondId, secondDispatch };
}

function writeCommandAlert(rig: RenameRig) {
  return deriveEpicWriteCommandAlert(
    summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
  );
}

function heldFailureState(
  reply: CommandSendFailure,
): "rejected" | "committed" | "superseded" {
  if (reply.kind === "rejected") return "rejected";
  if (reply.kind === "unknown-outcome") return "committed";
  return "superseded";
}

function trackTitleSettlement(
  handle: OpenedStoreForTest,
  result: Promise<CommandRecord<EpicWriteCommandIntent>>,
): void {
  settleEpicTitleWrite(result, {
    onCommitted: () => undefined,
    source: "minimal rename hold",
    handle,
  });
}

function createMutationWrapper(
  handle: OpenedStoreForTest,
  queryClient: QueryClient | undefined,
) {
  const client = queryClient ?? new QueryClient();
  return function MutationWrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client },
      createElement(
        EpicSessionHostClientContext.Provider,
        { value: null },
        createElement(EpicSessionContext.Provider, { value: handle }, children),
      ),
    );
  };
}

type ArtifactMutationSurface = "rename" | "status" | "delete";

function deletePress(rig: RenameRig, artifactId: string) {
  return {
    epicId: EPIC_ID,
    artifactId,
    artifactDeleteView:
      rig.handle.store.getState().artifactDeleteView?.id ?? null,
  };
}

function renderArtifactMutation(
  rig: RenameRig,
  surface: ArtifactMutationSurface,
): () => Promise<unknown> {
  const wrapper = createMutationWrapper(rig.handle, undefined);
  if (surface === "rename") {
    const { result } = renderHook(
      () => useEpicRenameArtifact(ARTIFACT_ID, false),
      { wrapper },
    );
    return () =>
      result.current.mutateAsync({
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        title: "Beta",
      });
  }
  if (surface === "status") {
    const { result } = renderHook(
      () => useEpicUpdateArtifactStatus(TICKET_ID),
      { wrapper },
    );
    return () =>
      result.current.mutateAsync({
        epicId: EPIC_ID,
        artifactId: TICKET_ID,
        artifactType: "ticket",
        status: 1,
      });
  }
  const { result } = renderHook(() => useEpicDeleteArtifact(ARTIFACT_ID), {
    wrapper,
  });
  return () => result.current.mutateAsync(deletePress(rig, ARTIFACT_ID));
}

const ARTIFACT_MUTATION_SURFACES = [
  {
    name: "rename",
    scenario: RENAME_HOLD,
    surface: "rename",
    failureCopy: "Couldn't rename artifact.",
  },
  {
    name: "status update",
    scenario: STATUS_HOLD,
    surface: "status",
    failureCopy: "Couldn't update status.",
  },
  {
    name: "delete",
    scenario: DELETE_HOLD,
    surface: "delete",
    failureCopy: "Couldn't delete artifact.",
  },
] as const;

afterEach(() => {
  vi.mocked(reportableErrorToast).mockClear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
  vi.mocked(toast.warning).mockClear();
});

const DEFINITIVE_REFUSAL: CommandSendFailure = {
  kind: "rejected",
  resolution: {
    kind: "rejected",
    code: "FORBIDDEN",
    reason: "permission denied",
    retryable: false,
  },
};

const HELD_SUCCESSOR_FAILURES: readonly {
  readonly name: string;
  readonly reply: CommandSendFailure;
}[] = [
  {
    name: "definitive refusal",
    reply: DEFINITIVE_REFUSAL,
  },
  {
    name: "predispatch failure",
    reply: {
      kind: "queued",
      reason: "request was not sent",
      boundedRetry: false,
      retryAfterMs: null,
    },
  },
  {
    name: "retryable failure",
    reply: {
      kind: "queued",
      reason: "the unary dial failed after its retry budget",
      boundedRetry: true,
      retryAfterMs: 1000,
    },
  },
  {
    name: "unknown outcome",
    reply: {
      kind: "unknown-outcome",
      reason: "the response was lost",
    },
  },
];

describe("minimal title echo hold through the real records lane and command queue", () => {
  it("refuses an exact E_WRITE_NOT_STARTED pool answer under a live title hold", async () => {
    const answer = deferred<void>();
    const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "held-write-not-started",
      handlers: {
        "epic.updateTitle": async () => {
          await answer.promise;
          const error = HostRpcError.fromWireEnvelope(
            {
              code: "E_WRITE_NOT_STARTED",
              message: "The authoritative write did not start.",
            },
            "held-write-not-started",
            "epic.updateTitle",
          );
          markTargetAnswer(error);
          throw error;
        },
      },
    });
    const queryClient = new QueryClient();
    const spine = new HostClient<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === POOL_HOST ? POOL_ENTRY : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "pool-write-test-token",
      }),
    );
    const requester = spine.createRequesterForHostId(POOL_HOST);
    const rig = makeRig(POOL_HOST, async (commandId, intent) => {
      try {
        return await dispatchEpicWriteCommand(
          {
            epicId: EPIC_ID,
            requester: () => requester,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          commandId,
          intent,
        );
      } catch (error: unknown) {
        return classifyEpicWriteCommandFailure(error);
      }
    });
    const onCommitted = vi.fn();
    const key = writeFieldKey("epic-title", null);

    try {
      await drain(rig.handle);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);
      settleEpicTitleWrite(result, {
        onCommitted,
        source: "live hold test",
        handle: rig.handle,
      });

      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]).toMatchObject({
        method: "epic.updateTitle",
        idempotencyKey: commandId,
        authority: { endpoint: { hostId: POOL_HOST } },
      });
      await rig.emitTitle(TARGET_TITLE, 2000, 2);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(true);

      answer.resolve();
      const settled = await result;
      await sent.completion;
      await drain(rig.handle);

      expect(settled).toMatchObject({
        state: "rejected",
        delivery: "settled",
        resolution: {
          kind: "rejected",
          code: "E_WRITE_NOT_STARTED",
          reason: "The authoritative write did not start.",
          retryable: false,
        },
      });
      expect(
        rig.handle.store.getState().occupiedWriteFields[key],
      ).toBeUndefined();
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(false);
      expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
      expect(messenger.calls).toHaveLength(1);
      expect(reportableErrorToast).toHaveBeenCalledWith(
        "Couldn't rename task.",
        undefined,
        expect.objectContaining({
          message: "The authoritative write did not start.",
        }),
      );
      expect(onCommitted).not.toHaveBeenCalled();
      expect(toast.message).not.toHaveBeenCalled();
    } finally {
      answer.resolve();
      rig.handle.dispose();
      spine.dispose();
      queryClient.clear();
    }
  });

  it("releases a rejected held title immediately and admits a fresh title write", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    let sent: SentWrite | null = null;
    const key = writeFieldKey("epic-title", null);
    try {
      await drain(rig.handle);
      const dispatch = rig.nextDispatch();
      const submission = rig.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: TARGET_TITLE,
        updatedAt: 2000,
      });
      if (submission === "busy")
        throw new Error("the initial task title was unexpectedly busy");
      const commandId = await submission;
      if (commandId === null) throw new Error("the task title was not queued");
      sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      await rig.emitTitle(TARGET_TITLE, 2000, 2);
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(true);

      sent.resolve(DEFINITIVE_REFUSAL);
      expect(await result).toMatchObject({
        state: "rejected",
        delivery: "settled",
        resolution: DEFINITIVE_REFUSAL.resolution,
      });
      await sent.completion;
      await drain(rig.handle);

      expect(
        rig.handle.store.getState().occupiedWriteFields[key],
      ).toBeUndefined();
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(false);

      const nextDispatch = rig.nextDispatch();
      const nextSubmission = rig.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: "Next title",
        updatedAt: 3000,
      });
      if (nextSubmission === "busy")
        throw new Error("the rejected title still blocked the pencil");
      const nextId = await nextSubmission;
      if (nextId === null) throw new Error("the next title was not queued");
      const next = await nextDispatch;
      expect(next.commandId).toBe(nextId);
      next.resolve({ hostId: POOL_HOST });
      await next.completion;
      await rig.handle.store.getState().waitForWriteCommand(nextId);
      await rig.emitTitle("Next title", 3000, 3);
    } finally {
      if (sent !== null) {
        sent.resolve({ hostId: POOL_HOST });
        await sent.completion;
        await drain(rig.handle);
      }
      rig.handle.dispose();
    }
  });

  it("holds a pool target frame until its unary succeeds", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);
    expect(rig.handle.store.getState().epic.title).toBe(INITIAL_TITLE);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    expect(sent.commandId).toBe(commandId);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: TARGET_TITLE,
      updatedAt: 2000,
    });
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    const result = rig.handle.store.getState().waitForWriteCommand(commandId);
    sent.resolve({ hostId: POOL_HOST });
    expect(await result).toMatchObject({
      state: "committed",
      delivery: "settled",
    });
    expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
    rig.handle.dispose();
  });

  it("keeps the response-first pool control committed when the matching frame follows", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    const result = rig.handle.store.getState().waitForWriteCommand(commandId);
    sent.resolve({ hostId: POOL_HOST });
    expect(await result).toMatchObject({ state: "committed" });

    expect(rig.handle.store.getState().epic.updatedAt).toBe(1000);
    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: TARGET_TITLE,
      updatedAt: 2000,
    });
    rig.handle.dispose();
  });

  it("uses the same frame-first hold for a computer state lane", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: TARGET_TITLE,
      updatedAt: 2000,
    });
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    const result = rig.handle.store.getState().waitForWriteCommand(commandId);
    sent.resolve({ hostId: COMPUTER_HOST });
    expect(await result).toMatchObject({ state: "committed" });
    rig.handle.dispose();
  });

  it.each([
    { projectedTitle: "B", frame: "normalized" },
    { projectedTitle: " B ", frame: "original padded" },
  ] as const)(
    "does not hold a padded task-title intent when the $frame frame arrives",
    async ({ projectedTitle }) => {
      const rig = makeRig(POOL_HOST, undefined);
      let sent: SentWrite | null = null;
      try {
        await drain(rig.handle);
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueTitle(rig.handle, " B ", 2000);
        sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await rig.emitTitle(projectedTitle, 2000, 2);
        expect(recordFor(rig.handle, commandId).state).toBe("superseded");

        sent.resolve({ hostId: POOL_HOST });
        expect(await result).toMatchObject({
          state: "superseded",
          delivery: "settled",
        });
      } finally {
        if (sent !== null) {
          sent.resolve({ hostId: POOL_HOST });
          await sent.completion;
          await drain(rig.handle);
        }
        rig.handle.dispose();
      }
    },
  );

  it("lets a different title supersede the held target", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    await rig.emitTitle("Gamma", 3000, 3);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: "Gamma",
      updatedAt: 3000,
    });
    expect(
      await rig.handle.store.getState().waitForWriteCommand(commandId),
    ).toMatchObject({ state: "superseded" });

    sent.resolve({ hostId: POOL_HOST });
    await drain(rig.handle);
    expect(rig.handle.store.getState().epic.title).toBe("Gamma");
    rig.handle.dispose();
  });

  it("does not reuse the matching frame after the title moves away and back", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    await rig.emitTitle(INITIAL_TITLE, 1000, 3);
    expect(
      await rig.handle.store.getState().waitForWriteCommand(commandId),
    ).toMatchObject({ state: "superseded" });
    await rig.emitTitle(TARGET_TITLE, 4000, 4);
    expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);

    sent.resolve({ hostId: POOL_HOST });
    await drain(rig.handle);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "superseded",
    });
    rig.handle.dispose();
  });

  it("does not hold the first echo when a sibling title was already queued", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);

    const sendFirst = rig.nextDispatch();
    const firstId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const first = await sendFirst;
    const secondId = await enqueueTitle(rig.handle, "Gamma", 3000);

    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
    expect(recordFor(rig.handle, firstId)).toMatchObject({
      state: "superseded",
    });
    expect(recordFor(rig.handle, secondId)).toMatchObject({
      state: "superseded",
    });

    first.resolve({ hostId: POOL_HOST });
    await drain(rig.handle);
    expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
    rig.handle.dispose();
  });

  it.each([
    { order: "frame-first", hostId: POOL_HOST },
    { order: "reply-first", hostId: POOL_HOST },
  ] as const)(
    "transfers the held pool frame to one queued successor ($order)",
    async ({ order, hostId }) => {
      const rig = makeRig(hostId, undefined);
      const pair = await holdFirstThenQueueSuccessor(
        rig,
        SUCCESSOR_TITLE,
        3000,
      );
      trackTitleSettlement(rig.handle, pair.firstResult);

      expect(rig.handle.store.getState().epic).toMatchObject({
        title: SUCCESSOR_TITLE,
        updatedAt: 2000,
      });
      expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([
        pair.firstId,
      ]);
      expect(writeCommandAlert(rig)).toBeNull();

      pair.first.resolve({ hostId });
      expect(await pair.firstResult).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
      expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
      expect(reportableErrorToast).not.toHaveBeenCalled();

      const second = await pair.secondDispatch;
      expect(second.commandId).toBe(pair.secondId);
      expect(second.intent).toEqual({
        kind: "update-epic-title",
        title: SUCCESSOR_TITLE,
        updatedAt: 3000,
      });
      expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe(
        "committed",
      );
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([
        pair.firstId,
        pair.secondId,
      ]);
      expect(writeCommandAlert(rig)).toBeNull();

      const secondResult = rig.handle.store
        .getState()
        .waitForWriteCommand(pair.secondId);
      trackTitleSettlement(rig.handle, secondResult);
      if (order === "frame-first") {
        await rig.emitTitle(SUCCESSOR_TITLE, 3000, 3);
        expect(rig.handle.store.getState().epic).toMatchObject({
          title: SUCCESSOR_TITLE,
          updatedAt: 3000,
        });
        expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
      } else {
        second.resolve({ hostId });
        expect(await secondResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(rig.handle.store.getState().epic).toMatchObject({
          title: SUCCESSOR_TITLE,
          updatedAt: 2000,
        });
        await rig.emitTitle(SUCCESSOR_TITLE, 3000, 3);
      }
      if (order === "frame-first") {
        second.resolve({ hostId });
        expect(await secondResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
      }
      expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
        state: "committed",
      });
      expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
        state: "committed",
      });
      expect(rig.handle.store.getState().epic).toMatchObject({
        title: SUCCESSOR_TITLE,
        updatedAt: 3000,
      });
      expect(rig.dispatches).toHaveLength(2);
      expect(writeCommandAlert(rig)).toBeNull();
      expect(reportableErrorToast).not.toHaveBeenCalled();
      rig.handle.dispose();
    },
  );

  it("transfers the held frame on the computer lane", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    const pair = await holdFirstThenQueueSuccessor(rig, SUCCESSOR_TITLE, 3000);
    trackTitleSettlement(rig.handle, pair.firstResult);
    expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "queued",
      attempts: 0,
    });
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: SUCCESSOR_TITLE,
      updatedAt: 2000,
    });

    pair.first.resolve({ hostId: COMPUTER_HOST });
    expect(await pair.firstResult).toMatchObject({ state: "committed" });
    const second = await pair.secondDispatch;
    expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe("committed");
    const secondResult = rig.handle.store
      .getState()
      .waitForWriteCommand(pair.secondId);
    trackTitleSettlement(rig.handle, secondResult);
    await rig.emitTitle(SUCCESSOR_TITLE, 3000, 3);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: SUCCESSOR_TITLE,
      updatedAt: 3000,
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    second.resolve({ hostId: COMPUTER_HOST });
    expect(await secondResult).toMatchObject({ state: "committed" });
    expect(rig.dispatches).toHaveLength(2);
    expect(writeCommandAlert(rig)).toBeNull();
    expect(reportableErrorToast).not.toHaveBeenCalled();
    rig.handle.dispose();
  });

  it.each([
    { movement: "an unrelated title", title: "Outside", updatedAt: 3000 },
    {
      movement: "a return to the original title",
      title: INITIAL_TITLE,
      updatedAt: 3000,
    },
    {
      movement: "the unsent successor's target",
      title: SUCCESSOR_TITLE,
      updatedAt: 3000,
    },
  ])("lets the current row win on $movement", async ({ title, updatedAt }) => {
    const rig = makeRig(POOL_HOST, undefined);
    const pair = await holdFirstThenQueueSuccessor(rig, SUCCESSOR_TITLE, 3000);
    const secondResult = rig.handle.store
      .getState()
      .waitForWriteCommand(pair.secondId);

    await rig.emitTitle(title, updatedAt, 3);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title,
      updatedAt,
    });
    expect(await pair.firstResult).toMatchObject({
      state: "superseded",
      delivery: "settled",
    });
    expect(await secondResult).toMatchObject({
      state: "superseded",
      delivery: "settled",
    });
    expect(writeCommandAlert(rig)).toBe("superseded");

    pair.first.resolve({ hostId: POOL_HOST });
    await pair.first.completion;
    await drain(rig.handle);
    expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
      state: "superseded",
      delivery: "settled",
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "superseded",
      delivery: "settled",
      attempts: 0,
    });
    expect(rig.dispatches.map((write) => write.commandId)).toEqual([
      pair.firstId,
    ]);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title,
      updatedAt,
    });
    expect(writeCommandAlert(rig)).toBe("superseded");
    rig.handle.dispose();
  });

  it("keeps the transferred successor queued across a timestamp-only title projection", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    const pair = await holdFirstThenQueueSuccessor(rig, SUCCESSOR_TITLE, 3000);

    await rig.emitTitle(TARGET_TITLE, 2500, 3);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: SUCCESSOR_TITLE,
      updatedAt: 2500,
    });
    expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "queued",
      attempts: 0,
    });
    expect(rig.dispatches.map((write) => write.commandId)).toEqual([
      pair.firstId,
    ]);

    pair.first.resolve({ hostId: POOL_HOST });
    expect(await pair.firstResult).toMatchObject({ state: "committed" });
    const second = await pair.secondDispatch;
    expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe("committed");
    second.resolve({ hostId: POOL_HOST });
    await rig.handle.store.getState().waitForWriteCommand(pair.secondId);
    rig.handle.dispose();
  });

  it("lets a dispatched successor return to the original title under its own hold", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    const pair = await holdFirstThenQueueSuccessor(rig, INITIAL_TITLE, 3000);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: INITIAL_TITLE,
      updatedAt: 2000,
    });
    expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "queued",
      attempts: 0,
    });

    pair.first.resolve({ hostId: POOL_HOST });
    expect(await pair.firstResult).toMatchObject({ state: "committed" });
    const second = await pair.secondDispatch;
    expect(second.intent).toEqual({
      kind: "update-epic-title",
      title: INITIAL_TITLE,
      updatedAt: 3000,
    });
    expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe("committed");
    const secondResult = rig.handle.store
      .getState()
      .waitForWriteCommand(pair.secondId);
    await rig.emitTitle(INITIAL_TITLE, 3000, 3);
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: INITIAL_TITLE,
      updatedAt: 3000,
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });
    second.resolve({ hostId: POOL_HOST });
    expect(await secondResult).toMatchObject({ state: "committed" });
    expect(rig.dispatches).toHaveLength(2);
    rig.handle.dispose();
  });

  it.each(HELD_SUCCESSOR_FAILURES)(
    "reconciles the held title after its $name while keeping the successor eligible",
    async ({ reply }) => {
      const rig = makeRig(POOL_HOST, undefined);
      const pair = await holdFirstThenQueueSuccessor(
        rig,
        SUCCESSOR_TITLE,
        3000,
      );

      pair.first.resolve(reply);
      await pair.first.completion;
      const expectedState = heldFailureState(reply);
      const firstResult = await pair.firstResult;
      expect(firstResult).toMatchObject({
        state: expectedState,
        delivery: "settled",
      });
      if (reply.kind === "rejected") {
        expect(firstResult.resolution).toEqual(reply.resolution);
      } else if (reply.kind === "unknown-outcome") {
        expect(firstResult.resolution).toMatchObject({ kind: "committed" });
      } else {
        expect(firstResult.resolution).toMatchObject({ kind: "superseded" });
      }
      expect(recordFor(rig.handle, pair.firstId)).toMatchObject({
        state: expectedState,
        delivery: "settled",
      });

      const second = await pair.secondDispatch;
      expect(second.commandId).toBe(pair.secondId);
      expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe(
        expectedState,
      );
      expect(second.intent).toEqual({
        kind: "update-epic-title",
        title: SUCCESSOR_TITLE,
        updatedAt: 3000,
      });
      const secondResult = rig.handle.store
        .getState()
        .waitForWriteCommand(pair.secondId);
      await rig.emitTitle(SUCCESSOR_TITLE, 3000, 3);
      expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      second.resolve({ hostId: POOL_HOST });
      expect(await secondResult).toMatchObject({ state: "committed" });
      expect(rig.handle.store.getState().epic).toMatchObject({
        title: SUCCESSOR_TITLE,
        updatedAt: 3000,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([
        pair.firstId,
        pair.secondId,
      ]);
      rig.handle.dispose();
    },
  );

  it("caps the frame transfer at one accepted successor", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    const pair = await holdFirstThenQueueSuccessor(rig, SUCCESSOR_TITLE, 3000);
    const thirdId = await enqueueTitle(rig.handle, THIRD_TITLE, 4000);
    const firstResult = rig.handle.store
      .getState()
      .waitForWriteCommand(pair.firstId);
    expect(await firstResult).toMatchObject({
      state: "superseded",
      delivery: "settled",
    });
    expect(recordFor(rig.handle, pair.secondId)).toMatchObject({
      state: "pending",
      delivery: "queued",
      attempts: 0,
    });
    expect(recordFor(rig.handle, thirdId)).toMatchObject({
      state: "pending",
      delivery: "queued",
      attempts: 0,
    });
    expect(rig.handle.store.getState().epic).toMatchObject({
      title: THIRD_TITLE,
      updatedAt: 2000,
    });

    pair.first.resolve({ hostId: POOL_HOST });
    await pair.first.completion;
    const second = await pair.secondDispatch;
    expect(second.commandStatesAtDispatch.get(pair.firstId)).toBe("superseded");
    expect(second.commandId).toBe(pair.secondId);
    second.resolve({ hostId: POOL_HOST });
    await rig.handle.store.getState().waitForWriteCommand(pair.secondId);
    const third = await rig.nextDispatch();
    expect(third.commandId).toBe(thirdId);
    third.resolve({ hostId: POOL_HOST });
    await rig.handle.store.getState().waitForWriteCommand(thirdId);
    expect(rig.dispatches.map((write) => write.commandId)).toEqual([
      pair.firstId,
      pair.secondId,
      thirdId,
    ]);
    rig.handle.dispose();
  });

  it("does not let a late answer from the old authority affect a replacement", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    await rig.emitReplacement("Replacement");
    expect(rig.handle.store.getState().epic.title).toBe("Replacement");
    expect(
      await rig.handle.store.getState().waitForWriteCommand(commandId),
    ).toMatchObject({ state: "superseded" });

    sent.resolve({ hostId: COMPUTER_HOST });
    await drain(rig.handle);
    expect(rig.handle.store.getState().epic.title).toBe("Replacement");
    rig.handle.dispose();
  });

  it("supersedes a held command when a same-authority resumeTooOld reseeds the state lane", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await drain(rig.handle);

    const send = rig.nextDispatch();
    const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
    const sent = await send;
    await rig.emitTitle(TARGET_TITLE, 2000, 2);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    await rig.emitResumeTooOld("Reseeded");
    expect(rig.handle.store.getState().epic.title).toBe("Reseeded");
    expect(
      await rig.handle.store.getState().waitForWriteCommand(commandId),
    ).toMatchObject({ state: "superseded" });

    sent.resolve({ hostId: POOL_HOST });
    await drain(rig.handle);
    expect(rig.handle.store.getState().epic.title).toBe("Reseeded");
    rig.handle.dispose();
  });

  it("releases an unheld title field immediately after an exact E_WRITE_NOT_STARTED answer", async () => {
    const answer = deferred<void>();
    const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "unheld-write-not-started",
      handlers: {
        "epic.updateTitle": async () => {
          await answer.promise;
          const error = HostRpcError.fromWireEnvelope(
            {
              code: "E_WRITE_NOT_STARTED",
              message: "The authoritative write did not start.",
            },
            "unheld-write-not-started",
            "epic.updateTitle",
          );
          markTargetAnswer(error);
          throw error;
        },
      },
    });
    const queryClient = new QueryClient();
    const spine = new HostClient<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === POOL_HOST ? POOL_ENTRY : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "pool-write-test-token",
      }),
    );
    const requester = spine.createRequesterForHostId(POOL_HOST);
    const rig = makeRig(POOL_HOST, async (commandId, intent) => {
      try {
        return await dispatchEpicWriteCommand(
          {
            epicId: EPIC_ID,
            requester: () => requester,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          commandId,
          intent,
        );
      } catch (error: unknown) {
        return classifyEpicWriteCommandFailure(error);
      }
    });
    const key = writeFieldKey("epic-title", null);

    try {
      await drain(rig.handle);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(true);
      expect(messenger.calls).toHaveLength(1);

      answer.resolve();
      expect(await result).toMatchObject({
        state: "rejected",
        delivery: "settled",
        resolution: {
          kind: "rejected",
          code: "E_WRITE_NOT_STARTED",
          reason: "The authoritative write did not start.",
          retryable: false,
        },
      });
      await sent.completion;
      await drain(rig.handle);

      expect(
        rig.handle.store.getState().occupiedWriteFields[key],
      ).toBeUndefined();
      expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(false);
      expect(rig.handle.store.getState().epic.title).toBe(INITIAL_TITLE);
      expect(messenger.calls).toHaveLength(1);
    } finally {
      answer.resolve();
      rig.handle.dispose();
      spine.dispose();
      queryClient.clear();
    }
  });
});

async function expectHeldFailure(reply: CommandSendFailure): Promise<void> {
  const rig = makeRig(POOL_HOST, undefined);
  await drain(rig.handle);

  const send = rig.nextDispatch();
  const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
  const sent = await send;
  await rig.emitTitle(TARGET_TITLE, 2000, 2);
  expect(rig.handle.store.getState().epic).toMatchObject({
    title: TARGET_TITLE,
    updatedAt: 2000,
  });
  expect(recordFor(rig.handle, commandId)).toMatchObject({
    state: "pending",
    delivery: "sending",
  });

  const result = rig.handle.store.getState().waitForWriteCommand(commandId);
  sent.resolve(reply);
  const expectedState = heldFailureState(reply);
  const settled = await result;
  expect(settled).toMatchObject({
    state: expectedState,
    delivery: "settled",
    attempts: 1,
  });
  if (reply.kind === "rejected") {
    expect(settled.resolution).toEqual(reply.resolution);
  } else if (reply.kind === "unknown-outcome") {
    expect(settled.resolution).toMatchObject({ kind: "committed" });
  } else {
    expect(settled.resolution).toMatchObject({ kind: "superseded" });
  }
  expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
  rig.handle.dispose();
}

describe("a matching frame is not unary success", () => {
  it("keeps a held match's definitive refusal and its details", async () => {
    await expectHeldFailure({
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "permission denied",
        retryable: false,
      },
    });
  });

  it("releases the held match as superseded after a proved predispatch failure", async () => {
    await expectHeldFailure({
      kind: "queued",
      reason: "request was not sent",
      boundedRetry: false,
      retryAfterMs: null,
    });
  });

  it("does not retry a held match after another retryable failure", async () => {
    await expectHeldFailure({
      kind: "queued",
      reason: "the unary dial failed after its retry budget",
      boundedRetry: true,
      retryAfterMs: 1000,
    });
  });

  it("commits the held title when its matching frame precedes an unknown outcome", async () => {
    await expectHeldFailure({
      kind: "unknown-outcome",
      reason: "the response was lost",
    });
  });
});

describe("unknown outcome expiry presentation", () => {
  it.each([POOL_HOST, COMPUTER_HOST])(
    "shows one neutral expiry notice and keeps late authority frames truthful on %s",
    async (hostId) => {
      const rig = makeRig(hostId, undefined);
      const onCommitted = vi.fn();
      const key = writeFieldKey("epic-title", null);
      try {
        await drain(rig.handle);
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);
        const unknownState = waitForRecord(
          rig.handle,
          commandId,
          (record) => record.delivery === "unknown-outcome",
        );
        settleEpicTitleWrite(result, {
          onCommitted,
          source: "expiry test",
          handle: rig.handle,
        });

        sent.resolve({
          kind: "unknown-outcome",
          reason: "The reply was lost.",
        });
        await sent.completion;
        await unknownState;
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "unknown-outcome",
          attempts: 1,
        });
        expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
        expect(writeCommandAlert(rig)).toBe("outcomeUnknown");
        expect(toast.message).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(30_000);
        expect(await result).toMatchObject({
          state: "superseded",
          resolution: {
            kind: "superseded",
            via: UNCONFIRMED_WRITE_EXPIRY,
          },
        });
        expect(rig.handle.store.getState().epic.title).toBe(INITIAL_TITLE);
        expect(
          rig.handle.store.getState().occupiedWriteFields[key],
        ).toBeUndefined();
        expect(readWriteFieldBusy(rig.handle, "epic-title", null)).toBe(false);
        expect(writeCommandAlert(rig)).toBe("expiredOutcomeUnknown");
        expect(
          summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
        ).toMatchObject({
          pendingCount: 0,
          unknownOutcomeCount: 0,
          supersededCount: 0,
          hasExpiredUnknownOutcome: true,
        });
        expect(rig.dispatches.map((write) => write.commandId)).toEqual([
          commandId,
        ]);
        expect(toast).toHaveBeenCalledTimes(1);
        expect(toastMock.mock.calls[0]?.[0]).toBe(HOST_UNKNOWN_OUTCOME_NOTICE);
        expect(toastMock.mock.calls[0]?.[1]?.id).toEqual(expect.any(String));
        expect(toast.message).not.toHaveBeenCalled();
        expect(toast.error).not.toHaveBeenCalled();
        expect(reportableErrorToast).not.toHaveBeenCalled();
        expect(onCommitted).not.toHaveBeenCalled();

        vi.useRealTimers();
        await rig.emitTitle(TARGET_TITLE, 2000, 2);
        expect(rig.handle.store.getState().epic.title).toBe(TARGET_TITLE);
        expect(recordFor(rig.handle, commandId).resolution).toMatchObject({
          kind: "superseded",
          via: UNCONFIRMED_WRITE_EXPIRY,
        });
        expect(writeCommandAlert(rig)).toBe("expiredOutcomeUnknown");

        await rig.emitTitle("observed-peer", 3000, 3);
        expect(rig.handle.store.getState().epic.title).toBe("observed-peer");
        expect(recordFor(rig.handle, commandId).resolution).toMatchObject({
          kind: "superseded",
          via: UNCONFIRMED_WRITE_EXPIRY,
        });
        expect(writeCommandAlert(rig)).toBe("expiredOutcomeUnknown");
        expect(toast).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
        expect(reportableErrorToast).not.toHaveBeenCalled();
      } finally {
        rig.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("keeps acknowledged landed expiry in the existing replaced presentation", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    const onCommitted = vi.fn();
    try {
      await drain(rig.handle);
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueTitle(rig.handle, TARGET_TITLE, 2000);
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);
      settleEpicTitleWrite(result, {
        onCommitted,
        source: "expiry test",
        handle: rig.handle,
      });

      sent.resolve({ hostId: POOL_HOST });
      expect(await result).toMatchObject({
        state: "committed",
        resolution: { kind: "committed", hostId: POOL_HOST },
      });
      expect(onCommitted).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(30_000);
      await waitForRecord(
        rig.handle,
        commandId,
        (record) => record.state === "superseded",
      );
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "superseded",
        resolution: { kind: "superseded", via: "landed-overlay-ttl" },
      });
      expect(writeCommandAlert(rig)).toBe("superseded");
      expect(toast).not.toHaveBeenCalled();
      expect(toast.message).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(reportableErrorToast).not.toHaveBeenCalled();
    } finally {
      rig.handle.dispose();
      vi.useRealTimers();
    }
  });
});

describe("artifact write echo holds through the real records lane and queue", () => {
  it.each(POOL_ARTIFACT_WIRE_CASES)(
    "commits the held $name after its exact unknown answer follows the matching frame",
    async ({ scenario, method, field }) => {
      const wire = poolWireWriteHarness("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
      const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
      const key =
        field === null
          ? null
          : writeFieldKey(field, scenario.intent.artifactId);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const submission = rig.handle.store
          .getState()
          .submitWriteCommand(scenario.intent);
        if (submission === "busy")
          throw new Error(`the initial ${scenario.name} was unexpectedly busy`);
        const commandId = await submission;
        if (commandId === null)
          throw new Error(`the ${scenario.name} was not enqueued`);
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        if (key !== null)
          expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(
            true,
          );
        expect(wire.messenger.calls).toMatchObject([
          {
            method,
            idempotencyKey: commandId,
            authority: { endpoint: { hostId: POOL_HOST } },
          },
        ]);

        wire.releaseAnswer();
        expect(await result).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        await sent.completion;
        await drain(rig.handle);

        expect(wire.messenger.calls).toHaveLength(1);
        expect(recordFor(rig.handle, commandId).state).toBe("committed");
        if (key !== null)
          expect(
            rig.handle.store.getState().occupiedWriteFields[key],
          ).toBeUndefined();
        expect(writeCommandAlert(rig)).toBeNull();
        expect(reportableErrorToast).not.toHaveBeenCalled();
      } finally {
        wire.dispose();
        rig.handle.dispose();
      }
    },
  );

  it("keeps an interrupted artifact hold superseded after its exact pool unknown answer arrives", async () => {
    const wire = poolWireWriteHarness("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      await rig.emitArtifactReplacement([
        specRecord(ARTIFACT_ID, "Beta", null, 3),
      ]);
      expect(await result).toMatchObject({
        state: "superseded",
        delivery: "settled",
      });
      expect(
        rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title,
      ).toBe("Beta");

      wire.releaseAnswer();
      await sent.completion;
      await drain(rig.handle);

      expect(wire.messenger.calls).toHaveLength(1);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "superseded",
        resolution: { kind: "superseded" },
      });
      expect(
        rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title,
      ).toBe("Beta");
    } finally {
      wire.dispose();
      rig.handle.dispose();
    }
  });

  it.each(ARTIFACT_SUCCESSOR_CASES)(
    "reconciles the transferred $name predecessor from its exact unknown wire answer",
    async ({ first: scenario, successor, successorUpserts }) => {
      const wire = poolWireWriteHarness("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
      const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
      try {
        await seedArtifactScenario(rig, scenario);
        const firstDispatch = rig.nextDispatch();
        const firstId = await enqueueArtifactWrite(rig.handle, scenario.intent);
        const first = await firstDispatch;
        const firstResult = rig.handle.store
          .getState()
          .waitForWriteCommand(firstId);

        await emitScenarioTarget(rig, scenario, 3);
        const successorDispatch = rig.nextDispatch();
        const successorId = await enqueueArtifactWrite(rig.handle, successor);
        const successorResult = rig.handle.store
          .getState()
          .waitForWriteCommand(successorId);
        expect(recordFor(rig.handle, firstId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        expect(recordFor(rig.handle, successorId)).toMatchObject({
          state: "pending",
          delivery: "queued",
          attempts: 0,
        });
        expect(wire.messenger.calls).toHaveLength(1);

        wire.releaseAnswer();
        expect(await firstResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        await first.completion;

        const next = await successorDispatch;
        expect(next.commandId).toBe(successorId);
        expect(next.intent).toEqual(successor);
        expect(next.commandStatesAtDispatch.get(firstId)).toBe("committed");
        const unknownSuccessor = waitForRecord(
          rig.handle,
          successorId,
          (record) => record.delivery === "unknown-outcome",
        );
        await next.completion;
        await drain(rig.handle);
        await unknownSuccessor;
        expect(recordFor(rig.handle, successorId)).toMatchObject({
          state: "pending",
          delivery: "unknown-outcome",
          attempts: 1,
        });
        expect(wire.messenger.calls).toHaveLength(2);
        expect(wire.messenger.calls.map((call) => call.idempotencyKey)).toEqual(
          [firstId, successorId],
        );

        await rig.emitArtifactChanges(successorUpserts, [], 4);
        expect(await successorResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(recordFor(rig.handle, firstId).state).toBe("committed");
        expect(recordFor(rig.handle, successorId).state).toBe("committed");
        expect(writeCommandAlert(rig)).toBeNull();
      } finally {
        wire.dispose();
        rig.handle.dispose();
      }
    },
  );

  it.each(POOL_ARTIFACT_WIRE_CASES)(
    "keeps pool $name pending after its exact unknown wire answer",
    async ({ scenario, method, field }) => {
      const wire = poolWireWriteHarness("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
      const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
      const key =
        field === null
          ? null
          : writeFieldKey(field, scenario.intent.artifactId);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const submission = rig.handle.store
          .getState()
          .submitWriteCommand(scenario.intent);
        if (submission === "busy")
          throw new Error(`the initial ${scenario.name} was unexpectedly busy`);
        const commandId = await submission;
        if (commandId === null)
          throw new Error(`the ${scenario.name} was not enqueued`);
        const sent = await dispatch;
        const unknownState = waitForRecord(
          rig.handle,
          commandId,
          (record) => record.delivery === "unknown-outcome",
        );

        expect(wire.messenger.calls).toHaveLength(1);
        expect(wire.messenger.calls[0]).toMatchObject({
          method,
          idempotencyKey: commandId,
          authority: { endpoint: { hostId: POOL_HOST } },
        });
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        if (key !== null)
          expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(
            true,
          );

        wire.releaseAnswer();
        await sent.completion;
        await drain(rig.handle);
        await unknownState;

        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "unknown-outcome",
          attempts: 1,
        });
        expect(rig.dispatches.map((write) => write.commandId)).toEqual([
          commandId,
        ]);
        if (key !== null)
          expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(
            true,
          );
      } finally {
        wire.dispose();
        rig.handle.dispose();
      }
    },
  );

  it("settles a row and a selection delete of the same artifact from one unknown outcome", async () => {
    const wire = poolWireWriteHarness("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
    const wrapper = createMutationWrapper(rig.handle, undefined);
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      const { result } = renderHook(
        () => ({
          row: useEpicDeleteArtifact(ARTIFACT_ID),
          selection: useEpicDeleteArtifactInBatch(),
        }),
        { wrapper },
      );
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const input = deletePress(rig, ARTIFACT_ID);
      const settled = Promise.allSettled([
        result.current.row.mutateAsync(input),
        result.current.selection.mutateAsync(input),
      ]);
      const { commandId } = await rig.nextDispatch();
      const unknown = waitForRecord(
        rig.handle,
        commandId,
        (record) => record.delivery === "unknown-outcome",
      );
      wire.releaseAnswer();
      await unknown;
      await vi.advanceTimersByTimeAsync(29_999);
      expect(recordFor(rig.handle, commandId).state).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(wire.messenger.calls).toHaveLength(1);
      expectPoolArtifactDeleteCall(wire.messenger, 0, ARTIFACT_ID, commandId);
      for (const outcome of await settled) {
        if (outcome.status !== "rejected")
          throw new Error("the joined delete expected an unconfirmed outcome");
        const reason: unknown = outcome.reason;
        expect(reason).toBeInstanceOf(ExpiredEpicWriteOutcomeError);
      }
      expect(recordFor(rig.handle, commandId).resolution).toMatchObject({
        kind: "superseded",
        via: UNCONFIRMED_WRITE_EXPIRY,
      });
    } finally {
      vi.useRealTimers();
      wire.dispose();
      rig.handle.dispose();
    }
  });

  it.each(["unknown", "committed"] as const)(
    "does not send an overlapping selection delete after a %s row delete and restore",
    async (answer) => {
      const rig = makeRig(COMPUTER_HOST, undefined);
      try {
        await seedArtifactScenario(rig, DELETE_HOLD);
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const row = await enqueueArtifactWrite(rig.handle, DELETE_HOLD.intent);
        const sent = await rig.nextDispatch();
        const selection = await enqueueArtifactWrite(rig.handle, {
          ...DELETE_HOLD.intent,
          fromSelection: true,
          kind: "delete-artifact",
          artifactId: ARTIFACT_ID,
        });
        sent.resolve(
          answer === "unknown"
            ? { kind: "unknown-outcome", reason: "reply was lost" }
            : { hostId: COMPUTER_HOST },
        );
        await waitForRecord(rig.handle, row, (record) =>
          answer === "unknown"
            ? record.delivery === "unknown-outcome"
            : record.state === "committed",
        );

        const removal = emitScenarioTarget(rig, DELETE_HOLD, 3);
        await vi.advanceTimersByTimeAsync(0);
        await removal;
        const restore = rig.emitArtifactReplacement(DELETE_HOLD.changedUpserts);
        await vi.advanceTimersByTimeAsync(1);
        await restore;
        DELETE_HOLD.expectChanged(rig);
        await vi.advanceTimersByTimeAsync(29_999);

        expect(rig.dispatches.map(({ commandId }) => commandId)).toEqual([row]);
        expect(recordFor(rig.handle, selection).delivery).toBe("settled");
        expect(selection).toBe(row);
        DELETE_HOLD.expectChanged(rig);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    },
  );

  it("makes a restored row pressable while the old Delete mutation is still pending", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    const queryClient = new QueryClient();
    const cache = queryClient.getMutationCache();
    const reply = Promise.withResolvers<void>();
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      const view = rig.handle.store.getState().artifactDeleteView;
      if (view === null) throw new Error("Expected a whole-list view");
      const mutation = cache.build(queryClient, {
        mutationKey: [
          ...epicMutationKeys.deleteArtifact(),
          "row",
          EPIC_ID,
          COMPUTER_HOST,
          ARTIFACT_ID,
          null,
        ],
        meta: { handle: rig.handle, session: null, active: null, client: null },
        mutationFn: () => reply.promise,
      });
      const finished = mutation.execute({ artifactDeleteView: view.id });
      const { result, unmount } = renderHook(
        () => useArtifactRowDeletePending(ARTIFACT_ID),
        { wrapper: createMutationWrapper(rig.handle, queryClient) },
      );
      const onCacheChange = vi.fn();
      const unsubscribe = cache.subscribe(onCacheChange);
      try {
        expect(result.current).toBe(true);
        await act(async () => {
          await rig.emitArtifactReplacement([
            specRecord(ARTIFACT_ID, "Restored plan", null, 3),
          ]);
        });
        expect(rig.handle.store.getState().artifactDeleteView?.id).not.toBe(
          view.id,
        );
        expect(mutation.state.status).toBe("pending");
        expect(onCacheChange).not.toHaveBeenCalled();
        expect(result.current).toBe(false);
      } finally {
        unsubscribe();
        unmount();
        reply.resolve();
        await finished;
      }
    } finally {
      rig.handle.dispose();
    }
  });

  it.each(["resumed", "replaced"] as const)(
    "keeps the original expiry when an in-doubt Delete is retried under a %s view",
    async (view) => {
      const rig = makeRig(COMPUTER_HOST, undefined);
      try {
        await seedArtifactScenario(rig, DELETE_HOLD);
        const state = () => rig.handle.store.getState();
        const pressedView = state().artifactDeleteView?.id;
        expect(pressedView).toBeDefined();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const commandId = await enqueueArtifactWrite(
          rig.handle,
          DELETE_HOLD.intent,
        );
        const first = await rig.nextDispatch();
        first.resolve({ kind: "unknown-outcome", reason: "reply was lost" });
        await waitForRecord(
          rig.handle,
          commandId,
          (record) => record.delivery === "unknown-outcome",
        );

        const records =
          view === "resumed"
            ? rig.resumeArtifactView(2)
            : rig.emitArtifactReplacement([
                specRecord(ARTIFACT_ID, "Restored plan", null, 3),
              ]);
        await vi.advanceTimersByTimeAsync(1);
        await records;
        const title = view === "resumed" ? "Plan" : "Restored plan";
        expect(state().artifacts.byId[ARTIFACT_ID]?.title).toBe(title);
        if (view === "resumed") {
          expect(state().artifactDeleteView?.id).toBe(pressedView);
          expect(state().artifactMembershipNeedsSnapshot).toBe(true);
        } else {
          expect(state().artifactDeleteView?.id).not.toBe(pressedView);
        }

        await vi.advanceTimersByTimeAsync(9_999);
        state().retryWriteCommand(commandId);
        await vi.advanceTimersByTimeAsync(19_999);
        expect(rig.dispatches).toHaveLength(1);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "unknown-outcome",
          attempts: 1,
        });

        await vi.advanceTimersByTimeAsync(1);
        expect(recordFor(rig.handle, commandId).resolution).toMatchObject({
          kind: "superseded",
          via: UNCONFIRMED_WRITE_EXPIRY,
        });
        expect(state().artifacts.byId[ARTIFACT_ID]?.title).toBe(title);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    },
  );

  it.each(["unknown", "in flight"] as const)(
    "gives a fresh delete of a restored row its own command when the old one is %s",
    async (delivery) => {
      const rig = makeRig(COMPUTER_HOST, undefined);
      try {
        await seedArtifactScenario(rig, DELETE_HOLD);
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const first = await enqueueArtifactWrite(
          rig.handle,
          DELETE_HOLD.intent,
        );
        const sent = await rig.nextDispatch();
        if (delivery === "unknown") {
          sent.resolve({ kind: "unknown-outcome", reason: "reply was lost" });
          await waitForRecord(
            rig.handle,
            first,
            (record) => record.delivery === "unknown-outcome",
          );
        }

        // We missed the removal. The next snapshot already has the restored row.
        const restore = rig.emitArtifactReplacement([
          specRecord(ARTIFACT_ID, "Restored plan", null, 3),
        ]);
        await vi.advanceTimersByTimeAsync(1);
        await restore;
        const state = () => rig.handle.store.getState();
        expect(state().artifacts.byId[ARTIFACT_ID].title).toBe("Restored plan");

        const fresh = await enqueueArtifactWrite(rig.handle, {
          kind: "delete-artifact",
          artifactId: ARTIFACT_ID,
          fromSelection: true,
        });
        expect(fresh).not.toBe(first);
        expect(recordFor(rig.handle, fresh).delivery).toBe("queued");
        if (delivery === "unknown") {
          await vi.advanceTimersByTimeAsync(29_999);
          expect(recordFor(rig.handle, first).resolution).toMatchObject({
            kind: "superseded",
            via: UNCONFIRMED_WRITE_EXPIRY,
          });
        } else {
          sent.resolve({ hostId: COMPUTER_HOST, deleted: true });
          await state().waitForWriteCommand(first);
          // An acknowledgment about the former view must not hide this row.
          expect(state().artifacts.byId[ARTIFACT_ID].title).toBe(
            "Restored plan",
          );
        }

        const freshSend = await rig.nextDispatch();
        expect(rig.dispatches.map(({ commandId }) => commandId)).toEqual([
          first,
          fresh,
        ]);
        freshSend.resolve({ hostId: COMPUTER_HOST, deleted: true });
        expect(await state().waitForWriteCommand(fresh)).toMatchObject({
          state: "committed",
        });
        expect(state().artifacts.byId[ARTIFACT_ID]).toBeUndefined();
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    },
  );

  it("refuses a queued delete after another restore and sends the following delete", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    const otherId = "another-artifact";
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const first = await enqueueArtifactWrite(rig.handle, DELETE_HOLD.intent);
      const sent = await rig.nextDispatch();
      sent.resolve({ kind: "unknown-outcome", reason: "reply was lost" });
      await waitForRecord(
        rig.handle,
        first,
        (record) => record.delivery === "unknown-outcome",
      );
      const restore = rig.emitArtifactReplacement([
        specRecord(ARTIFACT_ID, "Restored plan", null, 3),
      ]);
      await vi.advanceTimersByTimeAsync(1);
      await restore;

      const waiting = await enqueueArtifactWrite(rig.handle, {
        kind: "delete-artifact",
        artifactId: ARTIFACT_ID,
        fromSelection: true,
      });
      expect(waiting).not.toBe(first);
      expect(recordFor(rig.handle, waiting).delivery).toBe("queued");
      const secondRestore = rig.emitArtifactReplacementAt(
        [
          specRecord(ARTIFACT_ID, "Restored again", null, 5),
          specRecord(otherId, "Another artifact", null, 1),
        ],
        "rename-hold-epoch-3",
      );
      await vi.advanceTimersByTimeAsync(1);
      await secondRestore;
      const following = await enqueueArtifactWrite(rig.handle, {
        kind: "delete-artifact",
        artifactId: otherId,
      });
      expect(recordFor(rig.handle, following).delivery).toBe("queued");

      await vi.advanceTimersByTimeAsync(29_998);
      expect(rig.dispatches.map(({ commandId }) => commandId)).toEqual([
        first,
        following,
      ]);
      expect(recordFor(rig.handle, first).resolution).toMatchObject({
        kind: "superseded",
        via: UNCONFIRMED_WRITE_EXPIRY,
      });
      expect(recordFor(rig.handle, waiting).state).toBe("abandoned");
      expect(
        rig.handle.store.getState().artifacts.byId[ARTIFACT_ID].title,
      ).toBe("Restored again");
      const next = await rig.nextDispatch();
      expect(next.commandId).toBe(following);
      next.resolve({ hostId: COMPUTER_HOST });
      expect(
        await rig.handle.store.getState().waitForWriteCommand(following),
      ).toMatchObject({ state: "committed" });
    } finally {
      vi.useRealTimers();
      rig.handle.dispose();
    }
  });

  it.each([
    { view: "replacement snapshot", replace: true },
    { view: "same snapshot", replace: false },
  ])(
    "keeps a deferred child delete on the selection's view after a $view",
    async ({ replace }) => {
      const rig = makeRig(COMPUTER_HOST, undefined);
      const child = "selected-child";
      const state = () => rig.handle.store.getState();
      try {
        await seedArtifactScenario(rig, DELETE_HOLD);
        const { result } = renderHook(() => useEpicDeleteArtifactInBatch(), {
          wrapper: createMutationWrapper(rig.handle, undefined),
        });
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const first = await enqueueArtifactWrite(
          rig.handle,
          DELETE_HOLD.intent,
        );
        const original = await rig.nextDispatch();
        original.resolve({ kind: "unknown-outcome", reason: "reply was lost" });
        await waitForRecord(
          rig.handle,
          first,
          (record) => record.delivery === "unknown-outcome",
        );

        const restore = rig.emitArtifactReplacement([
          specRecord(ARTIFACT_ID, "Restored parent", null, 3),
          specRecord(child, "Restored child", ARTIFACT_ID, 3),
        ]);
        await vi.advanceTimersByTimeAsync(1);
        await restore;
        const artifactDeleteView = state().artifactDeleteView?.id ?? null;
        expect(artifactDeleteView).not.toBeNull();

        const settled = deleteArtifactSelection({
          ids: [ARTIFACT_ID, child],
          parents: new Map([
            [ARTIFACT_ID, null],
            [child, ARTIFACT_ID],
          ]),
          writeQueue: {
            isDeleted: (id) =>
              wholeListArtifactAnswer(state(), id) === "deleted",
            acknowledgeInheritedDelete: () => undefined,
          },
          goesWith: (id, ancestor) =>
            state().artifacts.byId[id]?.parentId === ancestor,
          send: async (artifactId): Promise<ArtifactDeleteOutcome<unknown>> => {
            const variables = {
              epicId: EPIC_ID,
              artifactId,
              artifactDeleteView,
            };
            try {
              await result.current.mutateAsync(variables);
              return { outcome: "deleted" };
            } catch (error: unknown) {
              return { outcome: "refused", error };
            }
          },
        });
        await vi.advanceTimersByTimeAsync(0);
        const waitingParent = state().writeCommands.find(
          (command) => command.commandId !== first,
        );
        expect(waitingParent).toMatchObject({
          delivery: "queued",
          intent: { kind: "delete-artifact", artifactId: ARTIFACT_ID },
        });
        expect(rig.dispatches).toHaveLength(1);

        if (replace) {
          const replacement = rig.emitArtifactReplacementAt(
            [
              specRecord(ARTIFACT_ID, "Parent restored again", null, 5),
              specRecord(child, "Child restored again", ARTIFACT_ID, 5),
            ],
            "rename-hold-epoch-3",
          );
          await vi.advanceTimersByTimeAsync(1);
          await replacement;
        }
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(0);

        if (replace) {
          expect(rig.dispatches.map(({ intent }) => intent)).toEqual([
            DELETE_HOLD.intent,
          ]);
          expect(state().artifacts.byId[child].title).toBe(
            "Child restored again",
          );
          expect(state().artifacts.byId[ARTIFACT_ID].title).toBe(
            "Parent restored again",
          );
          expect((await settled).get(child)?.outcome).toBe("refused");
        } else {
          const parent = await rig.nextDispatch();
          expect(parent.commandId).toBe(waitingParent?.commandId);
          parent.resolve(DEFINITIVE_REFUSAL);
          const next = await rig.nextDispatch();
          expect(next.intent).toMatchObject({
            kind: "delete-artifact",
            artifactId: child,
          });
          next.resolve({ hostId: COMPUTER_HOST, deleted: true });
          expect((await settled).get(child)?.outcome).toBe("deleted");
        }
        expect((await settled).get(ARTIFACT_ID)?.outcome).toBe("refused");
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    },
  );

  it("tracks one successful delete for a row and selection that share it", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    const track = vi.spyOn(Analytics.getInstance(), "track");
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      const { result } = renderHook(
        () => ({
          row: useEpicDeleteArtifact(ARTIFACT_ID),
          selection: useEpicDeleteArtifactInBatch(),
        }),
        { wrapper: createMutationWrapper(rig.handle, undefined) },
      );
      const input = deletePress(rig, ARTIFACT_ID);
      await act(async () => {
        const finished = Promise.all([
          result.current.row.mutateAsync(input),
          result.current.selection.mutateAsync(input),
        ]);
        const sent = await rig.nextDispatch();
        await drain(rig.handle);
        sent.resolve({ hostId: COMPUTER_HOST, deleted: true });
        expect(await finished).toEqual([{ deleted: true }, { deleted: true }]);
      });

      expect(rig.dispatches).toHaveLength(1);
      DELETE_HOLD.expectTarget(rig);
      expect(
        track.mock.calls.filter(
          ([event]) => event === AnalyticsEvent.ArtifactDeleted,
        ),
      ).toEqual([[AnalyticsEvent.ArtifactDeleted, null]]);
    } finally {
      track.mockRestore();
      rig.handle.dispose();
    }
  });

  it("presents a no-echo pool artifact delete as unconfirmed after the real queue TTL", async () => {
    const secondArtifactId = "artifact-write-hold-second-target";
    const wire = poolWireWriteHarness((method, artifactId) =>
      method === "epic.deleteArtifact" && artifactId === ARTIFACT_ID
        ? "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
        : "E_WRITE_NOT_STARTED",
    );
    const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
    const wrapper = createMutationWrapper(rig.handle, undefined);
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      await rig.emitArtifactChanges(
        [
          ...DELETE_HOLD.seed,
          specRecord(secondArtifactId, "Second artifact", null, 1),
        ],
        [],
        3,
      );
      const { result } = renderHook(() => useEpicDeleteArtifactInBatch(), {
        wrapper,
      });
      let settledPromise!: Promise<
        PromiseSettledResult<{ readonly deleted: boolean }>[]
      >;
      act(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        settledPromise = Promise.allSettled([
          result.current.mutateAsync(deletePress(rig, ARTIFACT_ID)),
          result.current.mutateAsync(deletePress(rig, secondArtifactId)),
        ]);
      });
      const unknownDispatch = await rig.nextDispatch();
      expect(wire.messenger.calls).toHaveLength(1);
      expectPoolArtifactDeleteCall(
        wire.messenger,
        0,
        ARTIFACT_ID,
        unknownDispatch.commandId,
      );
      const unknownState = waitForRecord(
        rig.handle,
        unknownDispatch.commandId,
        (record) => record.delivery === "unknown-outcome",
      );
      wire.releaseAnswer();
      await unknownDispatch.completion;
      await unknownState;
      expect(recordFor(rig.handle, unknownDispatch.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
        attempts: 1,
      });

      const refusedDispatchPromise = rig.nextDispatch();
      await vi.advanceTimersByTimeAsync(30_000);
      const refusedDispatch = await refusedDispatchPromise;
      expect(wire.messenger.calls).toHaveLength(2);
      expectPoolArtifactDeleteCall(
        wire.messenger,
        1,
        secondArtifactId,
        refusedDispatch.commandId,
      );
      await refusedDispatch.completion;
      await waitForRecord(
        rig.handle,
        refusedDispatch.commandId,
        (record) => record.state === "rejected",
      );
      expect(recordFor(rig.handle, refusedDispatch.commandId)).toMatchObject({
        state: "rejected",
        resolution: { kind: "rejected", code: "E_WRITE_NOT_STARTED" },
      });
      expect(wire.messenger.calls).toHaveLength(2);

      const settled = await settledPromise;
      if (settled[0]?.status !== "rejected")
        throw new Error("the unknown delete must settle through the queue TTL");
      if (settled[1]?.status !== "rejected")
        throw new Error("the refused delete must remain a rejection");
      const unknownOutcomeReason: unknown = settled[0].reason;
      if (!(unknownOutcomeReason instanceof ExpiredEpicWriteOutcomeError))
        throw new Error("the unknown delete must become a typed expiry");
      const unknownOutcomeError = unknownOutcomeReason;
      const refusedReason: unknown = settled[1].reason;
      if (!(refusedReason instanceof HostRpcError))
        throw new Error("the second delete must preserve its refusal");
      const refusedError = refusedReason;
      expect(unknownOutcomeError).not.toBeInstanceOf(HostRpcError);
      expect(refusedError).toMatchObject({
        code: "E_WRITE_NOT_STARTED",
        method: "epic.deleteArtifact",
      });
      expect(
        recordFor(rig.handle, unknownDispatch.commandId).resolution,
      ).toMatchObject({ kind: "superseded", via: UNCONFIRMED_WRITE_EXPIRY });
      expect(rig.dispatches.map(({ commandId }) => commandId)).toEqual([
        unknownDispatch.commandId,
        refusedDispatch.commandId,
      ]);
      expect(wire.messenger.calls).toHaveLength(2);

      // This is the sidebar's settled-result conversion: the expired queued
      // write contributes an unconfirmed row; only the definite refusal is
      // handed to the shared aggregate presenter.
      const copy = {
        single: "Couldn't delete artifact.",
        partial: (applied: number, failed: number) =>
          `Deleted ${String(applied)} of ${String(applied + failed)} selected artifacts.`,
        none: (attempted: number) =>
          `Couldn't delete any of the ${String(attempted)} selected artifacts.`,
        unconfirmed: (attempted: number) =>
          `Couldn't confirm all ${String(attempted)} selected artifacts were deleted.`,
      };
      toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
        [
          {
            kind: "artifact",
            hostId: POOL_HOST,
            selectedRows: 1,
            error: refusedError,
          },
        ],
        { beforeDispatch: 0, afterDispatch: 1 },
        copy,
      );
      expect(reportableErrorToast).toHaveBeenCalledWith(
        expect.stringContaining(
          "Couldn't confirm all 2 selected artifacts were deleted.",
        ),
        expect.anything(),
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
      wire.dispose();
      rig.handle.dispose();
    }
  }, 45_000);

  it.each(POOL_ARTIFACT_WIRE_CASES)(
    "releases pool $name on its exact E_WRITE_NOT_STARTED wire answer",
    async ({ scenario, method, field }) => {
      const wire = poolWireWriteHarness("E_WRITE_NOT_STARTED");
      const rig = makeRig(POOL_HOST, wire.sendWriteCommand);
      const key =
        field === null
          ? null
          : writeFieldKey(field, scenario.intent.artifactId);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const submission = rig.handle.store
          .getState()
          .submitWriteCommand(scenario.intent);
        if (submission === "busy")
          throw new Error(`the initial ${scenario.name} was unexpectedly busy`);
        const commandId = await submission;
        if (commandId === null)
          throw new Error(`the ${scenario.name} was not enqueued`);
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        expect(wire.messenger.calls).toHaveLength(1);
        expect(wire.messenger.calls[0]).toMatchObject({
          method,
          idempotencyKey: commandId,
          authority: { endpoint: { hostId: POOL_HOST } },
        });
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        if (key !== null)
          expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(
            true,
          );

        wire.releaseAnswer();
        expect(await result).toMatchObject({
          state: "rejected",
          delivery: "settled",
          resolution: {
            kind: "rejected",
            code: "E_WRITE_NOT_STARTED",
            retryable: false,
          },
        });
        await sent.completion;
        await drain(rig.handle);

        expect(wire.messenger.calls).toHaveLength(1);
        expect(recordFor(rig.handle, commandId).state).toBe("rejected");
        if (key !== null)
          expect(
            rig.handle.store.getState().occupiedWriteFields[key],
          ).toBeUndefined();
      } finally {
        wire.dispose();
        rig.handle.dispose();
      }
    },
  );

  it("releases a rejected held artifact rename immediately and admits a fresh rename", async () => {
    const rig = makeRig(RENAME_HOLD.hostId, undefined);
    let sent: SentWrite | null = null;
    const key = writeFieldKey("rename", ARTIFACT_ID);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const dispatch = rig.nextDispatch();
      const submission = rig.handle.store
        .getState()
        .submitWriteCommand(RENAME_HOLD.intent);
      if (submission === "busy")
        throw new Error("the initial artifact rename was unexpectedly busy");
      const commandId = await submission;
      if (commandId === null)
        throw new Error("the artifact rename was not queued");
      sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(readWriteFieldBusy(rig.handle, "rename", ARTIFACT_ID)).toBe(true);

      sent.resolve(DEFINITIVE_REFUSAL);
      expect(await result).toMatchObject({
        state: "rejected",
        delivery: "settled",
        resolution: DEFINITIVE_REFUSAL.resolution,
      });
      await sent.completion;
      await drain(rig.handle);

      expect(
        rig.handle.store.getState().occupiedWriteFields[key],
      ).toBeUndefined();
      expect(readWriteFieldBusy(rig.handle, "rename", ARTIFACT_ID)).toBe(false);

      const nextDispatch = rig.nextDispatch();
      const nextSubmission = rig.handle.store.getState().submitWriteCommand({
        kind: "rename-artifact",
        artifactId: ARTIFACT_ID,
        title: "Next title",
      });
      if (nextSubmission === "busy")
        throw new Error("the rejected rename still blocked the tile");
      const nextId = await nextSubmission;
      if (nextId === null) throw new Error("the next rename was not queued");
      const next = await nextDispatch;
      expect(next.commandId).toBe(nextId);
      next.resolve({ hostId: RENAME_HOLD.hostId });
      await next.completion;
      await rig.handle.store.getState().waitForWriteCommand(nextId);
      await rig.emitArtifactChanges(
        [specRecord(ARTIFACT_ID, "Next title", null, 4)],
        [],
        4,
      );
    } finally {
      if (sent !== null) {
        sent.resolve({ hostId: RENAME_HOLD.hostId });
        await sent.completion;
        await drain(rig.handle);
      }
      rig.handle.dispose();
    }
  });

  it("does not hold a padded artifact rename when the raw target differs from its normalized stamp", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    let sent: SentWrite | null = null;
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueArtifactWrite(rig.handle, {
        kind: "rename-artifact",
        artifactId: ARTIFACT_ID,
        title: " Beta ",
      });
      sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      await rig.emitArtifactChanges(
        [specRecord(ARTIFACT_ID, " Beta ", null, 3)],
        [],
        3,
      );
      expect(recordFor(rig.handle, commandId).state).toBe("superseded");

      sent.resolve({ hostId: POOL_HOST });
      expect(await result).toMatchObject({
        state: "superseded",
        delivery: "settled",
      });
    } finally {
      if (sent !== null) {
        sent.resolve({ hostId: POOL_HOST });
        await sent.completion;
        await drain(rig.handle);
      }
      rig.handle.dispose();
    }
  });

  it.each(ARTIFACT_WRITE_CASES)(
    "holds the $name target frame until its successful answer",
    async (scenario) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueArtifactWrite(
          rig.handle,
          scenario.intent,
        );
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        expect(writeCommandAlert(rig)).toBeNull();

        sent.resolve({ hostId: scenario.hostId });
        expect(await result).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(writeCommandAlert(rig)).toBeNull();
        expect(reportableErrorToast).not.toHaveBeenCalled();
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it.each(ARTIFACT_WRITE_CASES)(
    "keeps the $name answer-first control committed",
    async (scenario) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueArtifactWrite(
          rig.handle,
          scenario.intent,
        );
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);
        sent.resolve({ hostId: scenario.hostId });
        expect(await result).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        let field: "rename" | "reparent" | "status" | null = null;
        if (scenario.intent.kind === "rename-artifact") field = "rename";
        else if (scenario.intent.kind === "reparent-artifact")
          field = "reparent";
        else if (scenario.intent.kind === "update-artifact-status")
          field = "status";
        if (field !== null) {
          expect(
            rig.handle.store.getState().occupiedWriteFields[
              writeFieldKey(field, scenario.intent.artifactId)
            ],
          ).toBe(true);
          expect(
            rig.handle.store.getState().submitWriteCommand(scenario.intent),
          ).toBe("busy");
        }

        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(writeCommandAlert(rig)).toBeNull();
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("retries an unknown rename with the same command id while its field stays busy, then admits the next gesture after the echo", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    const key = writeFieldKey("rename", ARTIFACT_ID);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const firstDispatch = rig.nextDispatch();
      const submission = rig.handle.store
        .getState()
        .submitWriteCommand(RENAME_HOLD.intent);
      if (submission === "busy")
        throw new Error("the initial rename was refused");
      const commandId = await submission;
      if (commandId === null) throw new Error("the rename was not enqueued");
      const first = await firstDispatch;
      expect(first.commandId).toBe(commandId);
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);

      first.resolve({ kind: "unknown-outcome", reason: "reply was lost" });
      await first.completion;
      await drain(rig.handle);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      });
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(
        rig.handle.store.getState().submitWriteCommand({
          kind: "rename-artifact",
          artifactId: ARTIFACT_ID,
          title: "Second title",
        }),
      ).toBe("busy");

      const retryDispatch = rig.nextDispatch();
      rig.handle.store.getState().retryWriteCommand(commandId);
      const retry = await retryDispatch;
      expect(retry.commandId).toBe(commandId);
      expect(retry.intent).toEqual(RENAME_HOLD.intent);
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);
      expect(
        rig.handle.store.getState().submitWriteCommand({
          kind: "rename-artifact",
          artifactId: ARTIFACT_ID,
          title: "Third title",
        }),
      ).toBe("busy");

      retry.resolve({ hostId: POOL_HOST });
      await retry.completion;
      await drain(rig.handle);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
      expect(rig.handle.store.getState().occupiedWriteFields[key]).toBe(true);

      await rig.emitArtifactChanges(
        [specRecord(ARTIFACT_ID, "Beta", null, 3)],
        [],
        3,
      );
      expect(
        rig.handle.store.getState().occupiedWriteFields[key],
      ).toBeUndefined();

      const nextDispatch = rig.nextDispatch();
      const nextSubmission = rig.handle.store.getState().submitWriteCommand({
        kind: "rename-artifact",
        artifactId: ARTIFACT_ID,
        title: "Next title",
      });
      if (nextSubmission === "busy")
        throw new Error("the cleared rename field stayed busy");
      const nextId = await nextSubmission;
      expect(nextId).not.toBeNull();
      const next = await nextDispatch;
      expect(next.commandId).toBe(nextId);
      next.resolve({ hostId: POOL_HOST });
      await next.completion;
      await drain(rig.handle);
    } finally {
      rig.handle.dispose();
    }
  });

  it.each(ARTIFACT_HELD_FAILURES)(
    "reconciles the held artifact write after $name",
    async ({ scenario, reply }) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueArtifactWrite(
          rig.handle,
          scenario.intent,
        );
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        sent.resolve(reply);
        const expectedState = heldFailureState(reply);
        const settled = await result;
        expect(settled).toMatchObject({
          state: expectedState,
          delivery: "settled",
        });
        if (reply.kind === "rejected") {
          expect(settled.resolution).toEqual(reply.resolution);
          expect(writeCommandAlert(rig)).toBe("rejected");
        } else if (reply.kind === "unknown-outcome") {
          expect(settled.resolution).toMatchObject({ kind: "committed" });
          expect(writeCommandAlert(rig)).toBeNull();
        } else {
          expect(settled.resolution).toMatchObject({ kind: "superseded" });
          expect(writeCommandAlert(rig)).toBe("superseded");
        }
        if (reply.kind === "rejected") {
          // The queue's terminal retirement already removed this command's
          // overlay stamp; a second retire proves no held stamp remains.
          expect(
            await rig.handle.store
              .getState()
              .retirePendingMutation(commandId, "failed"),
          ).toBe(false);
        }
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("retries an unheld queued rename under its original command ID", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const firstDispatch = rig.nextDispatch();
      const firstId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const first = await firstDispatch;
      const firstResult = rig.handle.store
        .getState()
        .waitForWriteCommand(firstId);

      first.resolve({
        kind: "queued",
        reason: "request was not sent",
        boundedRetry: false,
        retryAfterMs: null,
      });
      await first.completion;
      await drain(rig.handle);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 1,
      });

      const retryDispatch = rig.nextDispatch();
      rig.handle.store.getState().retryWriteCommand(firstId);
      const retry = await retryDispatch;
      expect(first.commandId).toBe(firstId);
      expect(retry.commandId).toBe(firstId);
      expect(retry.intent).toEqual(RENAME_HOLD.intent);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
        attempts: 2,
      });
      retry.resolve({ hostId: POOL_HOST });
      expect(await firstResult).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
    } finally {
      rig.handle.dispose();
    }
  });

  it.each([RENAME_HOLD, REPARENT_HOLD, STATUS_HOLD] as const)(
    "ends the $name hold when the observed field changes",
    async (scenario) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const commandId = await enqueueArtifactWrite(
          rig.handle,
          scenario.intent,
        );
        const sent = await dispatch;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        await rig.emitArtifactChanges(scenario.changedUpserts, [], 4);
        scenario.expectChanged(rig);
        expect(await result).toMatchObject({
          state: "superseded",
          delivery: "settled",
        });

        sent.resolve({ hostId: scenario.hostId });
        await sent.completion;
        await drain(rig.handle);
        expect(recordFor(rig.handle, commandId).state).toBe("superseded");
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("releases a computer delete hold when a replacement authority serves the artifact", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    try {
      await seedArtifactScenario(rig, DELETE_HOLD);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueArtifactWrite(
        rig.handle,
        DELETE_HOLD.intent,
      );
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);

      await emitScenarioTarget(rig, DELETE_HOLD, 3);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      await rig.emitArtifactChanges(DELETE_HOLD.changedUpserts, [], 4);
      DELETE_HOLD.expectTarget(rig);

      await rig.emitArtifactReplacement(DELETE_HOLD.changedUpserts);
      DELETE_HOLD.expectChanged(rig);
      expect(await result).toMatchObject({
        state: "superseded",
        delivery: "settled",
      });

      sent.resolve({ hostId: COMPUTER_HOST });
      await sent.completion;
      expect(recordFor(rig.handle, commandId).state).toBe("superseded");
    } finally {
      rig.handle.dispose();
    }
  });

  it("ends an artifact rename hold when the raw title returns to its baseline", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const dispatch = rig.nextDispatch();
      const commandId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const sent = await dispatch;
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);
      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      expect(recordFor(rig.handle, commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      await rig.emitArtifactChanges(
        [specRecord(ARTIFACT_ID, "Alpha", null, 3)],
        [],
        4,
      );
      expect(
        rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title,
      ).toBe("Alpha");
      expect(await result).toMatchObject({ state: "superseded" });
      sent.resolve({ hostId: POOL_HOST });
      await sent.completion;
      expect(recordFor(rig.handle, commandId).state).toBe("superseded");
    } finally {
      rig.handle.dispose();
    }
  });

  it.each(ARTIFACT_SUCCESSOR_CASES)(
    "hands a held $name to its valid same-field successor",
    async ({ first: scenario, successor, successorUpserts }) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const firstDispatch = rig.nextDispatch();
        const firstId = await enqueueArtifactWrite(rig.handle, scenario.intent);
        const first = await firstDispatch;
        const firstResult = rig.handle.store
          .getState()
          .waitForWriteCommand(firstId);
        await emitScenarioTarget(rig, scenario, 3);
        expect(recordFor(rig.handle, firstId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });

        const successorDispatch = rig.nextDispatch();
        const successorId = await enqueueArtifactWrite(rig.handle, successor);
        const successorResult = rig.handle.store
          .getState()
          .waitForWriteCommand(successorId);
        expect(recordFor(rig.handle, successorId)).toMatchObject({
          state: "pending",
          delivery: "queued",
          attempts: 0,
        });
        expect(rig.dispatches.map((write) => write.commandId)).toEqual([
          firstId,
        ]);

        first.resolve({ hostId: scenario.hostId });
        expect(await firstResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        const next = await successorDispatch;
        expect(next.commandId).toBe(successorId);
        expect(next.intent).toEqual(successor);
        expect(next.commandStatesAtDispatch.get(firstId)).toBe("committed");
        expect(rig.dispatches.map((write) => write.commandId)).toEqual([
          firstId,
          successorId,
        ]);

        await rig.emitArtifactChanges(successorUpserts, [], 4);
        expect(recordFor(rig.handle, successorId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        next.resolve({ hostId: scenario.hostId });
        expect(await successorResult).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(writeCommandAlert(rig)).toBeNull();
        expect(reportableErrorToast).not.toHaveBeenCalled();
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it.each(ARTIFACT_SUCCESSOR_CASES)(
    "keeps the $name pre-frame sibling control superseded",
    async ({ first: scenario, successor }) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const dispatch = rig.nextDispatch();
        const firstId = await enqueueArtifactWrite(rig.handle, scenario.intent);
        const first = await dispatch;
        const firstResult = rig.handle.store
          .getState()
          .waitForWriteCommand(firstId);
        const successorId = await enqueueArtifactWrite(rig.handle, successor);
        const successorResult = rig.handle.store
          .getState()
          .waitForWriteCommand(successorId);

        await emitScenarioTarget(rig, scenario, 3);
        expect(await firstResult).toMatchObject({
          state: "superseded",
          delivery: "settled",
        });
        expect(await successorResult).toMatchObject({
          state: "superseded",
          delivery: "settled",
          attempts: 0,
        });
        expect(rig.dispatches.map((write) => write.commandId)).toEqual([
          firstId,
        ]);

        first.resolve({ hostId: scenario.hostId });
        await first.completion;
        await drain(rig.handle);
        expect(recordFor(rig.handle, firstId).state).toBe("superseded");
        expect(recordFor(rig.handle, successorId)).toMatchObject({
          state: "superseded",
          attempts: 0,
        });
        expect(rig.dispatches).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("keeps a held rename when its queued cross-kind write targets another artifact", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    try {
      await rig.emitArtifactChanges(
        [...RENAME_HOLD.seed, olderTicketRecord("Task", 0, 1)],
        [],
        2,
      );
      const firstDispatch = rig.nextDispatch();
      const firstId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const first = await firstDispatch;
      const firstResult = rig.handle.store
        .getState()
        .waitForWriteCommand(firstId);
      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      const secondIntent: QueuedArtifactIntent = {
        kind: "update-artifact-status",
        artifactId: TICKET_ID,
        artifactType: "ticket",
        status: 1,
      };
      const secondDispatch = rig.nextDispatch();
      const secondId = await enqueueArtifactWrite(rig.handle, secondIntent);
      expect(recordFor(rig.handle, secondId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([firstId]);

      first.resolve({ hostId: POOL_HOST });
      expect(await firstResult).toMatchObject({ state: "committed" });
      const second = await secondDispatch;
      expect(second.commandStatesAtDispatch.get(firstId)).toBe("committed");
      expect(second.intent).toEqual(secondIntent);
      const secondResult = rig.handle.store
        .getState()
        .waitForWriteCommand(secondId);
      await rig.emitArtifactChanges([olderTicketRecord("Task", 1, 2)], [], 4);
      expect(recordFor(rig.handle, secondId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      second.resolve({ hostId: POOL_HOST });
      expect(await secondResult).toMatchObject({ state: "committed" });
      expect(writeCommandAlert(rig)).toBeNull();
    } finally {
      rig.handle.dispose();
    }
  });

  it("keeps an unrelated write queued after the held write is superseded until its reply arrives", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    let first: SentWrite | null = null;
    let second: SentWrite | null = null;
    let secondDispatch: Promise<SentWrite> | null = null;
    try {
      await rig.emitArtifactChanges(
        [...RENAME_HOLD.seed, olderTicketRecord("Task", 0, 1)],
        [],
        2,
      );
      const firstDispatch = rig.nextDispatch();
      const firstId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      first = await firstDispatch;
      const firstResult = rig.handle.store
        .getState()
        .waitForWriteCommand(firstId);
      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      const secondIntent: QueuedArtifactIntent = {
        kind: "update-artifact-status",
        artifactId: TICKET_ID,
        artifactType: "ticket",
        status: 1,
      };
      secondDispatch = rig.nextDispatch();
      const secondId = await enqueueArtifactWrite(rig.handle, secondIntent);
      const secondResult = rig.handle.store
        .getState()
        .waitForWriteCommand(secondId);
      expect(recordFor(rig.handle, secondId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([firstId]);

      await rig.emitArtifactChanges(
        [specRecord(ARTIFACT_ID, "Peer title", null, 4)],
        [],
        4,
      );
      expect(await firstResult).toMatchObject({
        state: "superseded",
        delivery: "settled",
      });
      expect(
        rig.handle.store.getState().artifacts.byId[ARTIFACT_ID]?.title,
      ).toBe("Peer title");
      expect(recordFor(rig.handle, secondId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([firstId]);

      first.resolve({ hostId: POOL_HOST });
      second = await secondDispatch;
      expect(second.commandId).toBe(secondId);
      expect(second.intent).toEqual(secondIntent);
      expect(second.commandStatesAtDispatch.get(firstId)).toBe("superseded");
      expect(recordFor(rig.handle, secondId)).toMatchObject({
        state: "pending",
        delivery: "sending",
        attempts: 1,
      });

      await rig.emitArtifactChanges([olderTicketRecord("Task", 1, 5)], [], 5);
      second.resolve({ hostId: POOL_HOST });
      expect(await secondResult).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
    } finally {
      first?.resolve({ hostId: POOL_HOST });
      if (first !== null) {
        await first.completion;
        await drain(rig.handle);
      }
      if (second === null && secondDispatch !== null) {
        second = await secondDispatch;
      }
      second?.resolve({ hostId: POOL_HOST });
      if (second !== null) await second.completion;
      await drain(rig.handle);
      rig.handle.dispose();
    }
  });

  it("clears a computer hold on authority replacement and ignores its late answer for the next write", async () => {
    const rig = makeRig(COMPUTER_HOST, undefined);
    try {
      await seedArtifactScenario(rig, STATUS_HOLD);
      const firstDispatch = rig.nextDispatch();
      const firstId = await enqueueArtifactWrite(
        rig.handle,
        STATUS_HOLD.intent,
      );
      const first = await firstDispatch;
      const firstResult = rig.handle.store
        .getState()
        .waitForWriteCommand(firstId);
      await emitScenarioTarget(rig, STATUS_HOLD, 3);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      await rig.emitArtifactReplacement(STATUS_HOLD.targetUpserts);
      expect(
        rig.handle.store.getState().artifacts.byId[TICKET_ID]?.status,
      ).toBe(1);
      expect(await firstResult).toMatchObject({
        state: "superseded",
        delivery: "settled",
      });

      const nextIntent: QueuedArtifactIntent = {
        kind: "update-artifact-status",
        artifactId: TICKET_ID,
        artifactType: "ticket",
        status: 2,
      };
      const nextDispatch = rig.nextDispatch();
      const nextId = await enqueueArtifactWrite(rig.handle, nextIntent);
      expect(recordFor(rig.handle, nextId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });

      first.resolve({ hostId: COMPUTER_HOST });
      const next = await nextDispatch;
      expect(recordFor(rig.handle, firstId).state).toBe("superseded");
      expect(next.commandStatesAtDispatch.get(firstId)).toBe("superseded");
      expect(next.commandId).toBe(nextId);
      expect(recordFor(rig.handle, nextId)).toMatchObject({
        state: "pending",
        delivery: "sending",
        attempts: 1,
      });
      const nextResult = rig.handle.store
        .getState()
        .waitForWriteCommand(nextId);
      next.resolve({ hostId: COMPUTER_HOST });
      expect(await nextResult).toMatchObject({ state: "committed" });
    } finally {
      rig.handle.dispose();
    }
  });

  it("tears down a held delete without waiting for a terminal write row", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    await seedArtifactScenario(rig, DELETE_HOLD);
    const dispatch = rig.nextDispatch();
    const commandId = await enqueueArtifactWrite(
      rig.handle,
      DELETE_HOLD.intent,
    );
    const sent = await dispatch;
    await emitScenarioTarget(rig, DELETE_HOLD, 3);
    expect(recordFor(rig.handle, commandId)).toMatchObject({
      state: "pending",
      delivery: "sending",
    });

    rig.handle.dispose();
    sent.resolve({ hostId: POOL_HOST });
    await sent.completion;
  });

  it.each([
    { name: "nonqueued rename", scenario: RENAME_HOLD },
    { name: "nonqueued reparent", scenario: REPARENT_HOLD },
  ])(
    "does not hold the $name overlay without a queued send",
    async ({ scenario }) => {
      const rig = makeRig(scenario.hostId, undefined);
      try {
        await seedArtifactScenario(rig, scenario);
        const requestId = await beginUnqueuedOverlay(rig, scenario);
        if (requestId === null) throw new Error("the overlay was not stamped");
        await emitScenarioTarget(rig, scenario, 3);
        expect(
          await rig.handle.store
            .getState()
            .retirePendingMutation(requestId, "landed"),
        ).toBe(false);
        expect(rig.dispatches).toHaveLength(0);
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("supersedes the transferred rename when its first target observation changes", async () => {
    const rig = makeRig(POOL_HOST, undefined);
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      const dispatch = rig.nextDispatch();
      const firstId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const first = await dispatch;
      const firstResult = rig.handle.store
        .getState()
        .waitForWriteCommand(firstId);
      await emitScenarioTarget(rig, RENAME_HOLD, 3);
      const successor = ARTIFACT_SUCCESSOR_CASES[0];
      const successorId = await enqueueArtifactWrite(
        rig.handle,
        successor.successor,
      );
      const successorResult = rig.handle.store
        .getState()
        .waitForWriteCommand(successorId);
      expect(recordFor(rig.handle, firstId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      expect(recordFor(rig.handle, successorId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 0,
      });
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([firstId]);

      await rig.emitArtifactChanges(RENAME_HOLD.changedUpserts, [], 4);
      RENAME_HOLD.expectChanged(rig);
      first.resolve({
        kind: "unknown-outcome",
        reason: "the response was lost",
      });
      await first.completion;
      expect(await firstResult).toMatchObject({
        state: "superseded",
        resolution: { kind: "superseded" },
      });
      expect(await successorResult).toMatchObject({
        state: "superseded",
        attempts: 0,
      });

      first.resolve({ hostId: POOL_HOST });
      await first.completion;
      await drain(rig.handle);
      expect(rig.dispatches.map((write) => write.commandId)).toEqual([firstId]);
      expect(recordFor(rig.handle, successorId).attempts).toBe(0);
    } finally {
      rig.handle.dispose();
    }
  });

  it.each(ARTIFACT_MUTATION_SURFACES)(
    "keeps a record-first $name success silent through its mutation hook",
    async ({ scenario, surface }) => {
      const rig = makeRig(scenario.hostId, undefined);
      const mutation: { current: Promise<unknown> | null } = { current: null };
      try {
        vi.mocked(toast.error).mockClear();
        await seedArtifactScenario(rig, scenario);
        const runMutation = renderArtifactMutation(rig, surface);
        act(() => {
          mutation.current = runMutation();
        });
        const currentMutation = mutation.current;
        const sent = await rig.nextDispatch();
        const commandId = sent.commandId;

        await act(async () => {
          await emitScenarioTarget(rig, scenario, 3);
        });
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        expect(toast.error).not.toHaveBeenCalled();

        sent.resolve({ hostId: scenario.hostId });
        if (currentMutation === null)
          throw new Error("mutation was not started");
        await act(async () => {
          await currentMutation;
        });
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "committed",
          delivery: "settled",
        });
        expect(toast.error).not.toHaveBeenCalled();
      } finally {
        for (const sent of rig.dispatches) {
          sent.resolve({ hostId: scenario.hostId });
        }
        await Promise.all(rig.dispatches.map((sent) => sent.completion));
        await mutation.current?.catch(() => undefined);
        await drain(rig.handle);
        rig.handle.dispose();
      }
    },
  );

  it.each(ARTIFACT_MUTATION_SURFACES)(
    "keeps a refused $name visible through its mutation hook",
    async ({ scenario, surface, failureCopy }) => {
      const rig = makeRig(scenario.hostId, undefined);
      const mutation: { current: Promise<unknown> | null } = { current: null };
      try {
        vi.mocked(toast.error).mockClear();
        await seedArtifactScenario(rig, scenario);
        const runMutation = renderArtifactMutation(rig, surface);
        act(() => {
          mutation.current = runMutation();
        });
        const currentMutation = mutation.current;
        const sent = await rig.nextDispatch();
        const commandId = sent.commandId;
        const result = rig.handle.store
          .getState()
          .waitForWriteCommand(commandId);

        await act(async () => {
          await emitScenarioTarget(rig, scenario, 3);
        });
        expect(recordFor(rig.handle, commandId)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });

        if (currentMutation === null)
          throw new Error("mutation was not started");
        const mutationRejected = expect(currentMutation).rejects.toThrow();
        await act(async () => {
          sent.resolve({
            kind: "rejected",
            resolution: {
              kind: "rejected",
              code: "FORBIDDEN",
              reason: "permission denied",
              retryable: false,
            },
          });
          expect(await result).toMatchObject({
            state: "rejected",
            resolution: {
              kind: "rejected",
              code: "FORBIDDEN",
              reason: "permission denied",
              retryable: false,
            },
          });
          await mutationRejected;
        });
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith(failureCopy, {
          description: "permission denied",
        });
      } finally {
        for (const sent of rig.dispatches) {
          sent.resolve({ hostId: scenario.hostId });
        }
        await Promise.all(rig.dispatches.map((sent) => sent.completion));
        await mutation.current?.catch(() => undefined);
        await drain(rig.handle);
        rig.handle.dispose();
      }
    },
  );
});

describe("a keyed rename the pool asks to resend, with no replacement", () => {
  it("commits on the third send of one key, applied once, with no notice", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/pool-replacement", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    endpoint.advertisedCapabilities = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
    const keys: unknown[] = [];
    let applied = 0;
    endpoint.requestHandler = (socket, streamId, json) => {
      keys.push(json.idempotencyKey);
      if (keys.length === 1) {
        socket.sendFatal(0, wireFatal("HOST_RESTARTING", true));
      } else if (keys.length === 2) {
        socket.sendFatal(streamId, wireFatal("TASK_READ_UNAVAILABLE", true));
      } else {
        applied += 1;
        socket.sendResponse(streamId, {
          requestId: json.requestId,
          method: json.method,
          result: {},
          error: null,
        });
      }
    };
    const messenger = realPoolMessengerStack(endpoint, "pool-replacement-user");
    const queryClient = new QueryClient();
    const spine = new HostClient<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === POOL_HOST ? POOL_ENTRY : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "pool-write-test-token",
      }),
    );
    const requester = spine.createRequesterForHostId(POOL_HOST);
    const rig = makeRig(POOL_HOST, async (commandId, intent) => {
      try {
        return await dispatchEpicWriteCommand(
          {
            epicId: EPIC_ID,
            requester: () => requester,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          commandId,
          intent,
        );
      } catch (error: unknown) {
        return classifyEpicWriteCommandFailure(error);
      }
    });
    try {
      await seedArtifactScenario(rig, RENAME_HOLD);
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const commandId = await enqueueArtifactWrite(
        rig.handle,
        RENAME_HOLD.intent,
      );
      const result = rig.handle.store.getState().waitForWriteCommand(commandId);
      const settled = { value: false };
      void result.then(() => {
        settled.value = true;
      });
      while (!settled.value) await vi.advanceTimersByTimeAsync(250);
      expect(await result).toMatchObject({
        state: "committed",
        resolution: { kind: "committed" },
      });
      expect(keys).toEqual([commandId, commandId, commandId]);
      expect(applied).toBe(1);
      expect(toastMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      rig.handle.dispose();
      spine.dispose();
      queryClient.clear();
      retireAllRemoteSessions();
    }
  });
});
