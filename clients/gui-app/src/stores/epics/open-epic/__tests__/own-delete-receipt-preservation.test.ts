import { expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { CommandSendFailure } from "@traycer-clients/shared/replica-runtime";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  epicStateSubscribeServerFrameSchemaV16,
  type EpicArtifactRecord,
  type EpicDeletedArtifactRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import {
  deriveEpicWriteCommandAlert,
  summarizeEpicWriteCommands,
} from "@/lib/epic-sync-pill-state";
import {
  deleteArtifactSelection,
  hasArtifactAncestor,
} from "@/lib/artifacts/delete-artifact-selection";
import { presentEpicWriteCommand } from "@/lib/epic-write-command-copy";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { dispatchEpicWriteCommand } from "../runtime/epic-write-command-dispatch";
import { hostRpcRegistry } from "@/lib/host";
import {
  isUnconfirmedWriteExpiry,
  type EpicWriteCommandIntent,
} from "../runtime/epic-write-command";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import {
  captureAdoptionBaseline,
  type DeleteAdoptionWitness,
} from "../runtime/epic-write-adoption-baseline";
import type { ArtifactsSlice } from "../types";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import { openPoolWriteAdoptionFixture } from "../test-support/pool-write-adoption-fixture";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "../test-support/open-store-for-test";

function captureDeleteConfirmation({
  taskId,
  artifactId,
  artifacts,
}: {
  readonly taskId: string;
  readonly artifactId: string;
  readonly artifacts: ArtifactsSlice | null;
}): { readonly confirmedWitness?: DeleteAdoptionWitness | null } {
  if (artifacts === null) return {};
  const witness = captureAdoptionBaseline(
    { taskId, title: "", artifacts },
    { kind: "delete-artifact", artifactId },
  );
  return {
    confirmedWitness: witness?.kind === "delete-artifact" ? witness : null,
  };
}

const epoch = "own-delete-receipt";
const host = "delete-receipt-computer";
const rootId = "delete-root";
const childId = "delete-child";
const otherId = "delete-unconfirmed-neighbor";
const savedTitle = "Saved title";

type SendReply =
  | { readonly hostId: string; readonly deleted?: boolean }
  | CommandSendFailure;
type Sent = {
  readonly id: string;
  readonly intent: EpicWriteCommandIntent;
  readonly answer: (receipt: SendReply) => void;
};
type Rig = {
  readonly handle: OpenedStoreForTest;
  readonly sends: Sent[];
  readonly snapshot: (
    withChild: boolean,
    moveCascade: boolean,
    neighbor: boolean,
  ) => Promise<void>;
  readonly resume: () => Promise<void>;
  readonly delta: (
    seq: number,
    upserts: EpicArtifactRecord[],
    tombstones: EpicDeletedArtifactRecord[],
  ) => Promise<void>;
};

type TicketRecord = Extract<EpicArtifactRecord, { kind: "ticket" }>;
/** A 1.6 ticket, which names an assignee. */
type OlderTicketRecord = TicketRecord & { readonly assignee: string };

function olderArtifact(
  id: string,
  parentId: string | null,
  revision: number,
  values: Partial<TicketRecord>,
): OlderTicketRecord {
  return {
    id,
    kind: "ticket",
    folderName: id,
    title: "Old title",
    assignee: "",
    status: 0,
    createdAt: 1000,
    updatedAt: revision * 1000,
    createdManually: false,
    parentId,
    layout: "folder",
    revision,
    ...values,
  };
}

function deleted(row: EpicArtifactRecord): EpicDeletedArtifactRecord {
  const { layout: _layout, updatedAt: _updatedAt, ...record } = row;
  return { ...record, deletedAt: "2026-11-29T01:18:21.000Z" };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function openRig(
  hostId: string,
  actualSender:
    | ((id: string, intent: EpicWriteCommandIntent) => Promise<SendReply>)
    | undefined,
): Rig {
  const streams: {
    state: EpicStateStreamCallbacks | null;
    status: EpicStatusStreamCallbacks | null;
  } = { state: null, status: null };
  const sends: Sent[] = [];
  const handle = openStoreForTestAtHost(
    {
      epicId: epoch,
      userId: null,
      factories: {
        laneSelection: {
          support: () => "supported",
          subscribeSupport: () => () => undefined,
          unaries: absentLaneUnaries(),
          stateStreamClientFactory: (_id, callbacks) => {
            streams.state = callbacks;
            return {
              close: () => undefined,
              requestReconnect: () => undefined,
            };
          },
          statusStreamClientFactory: (_id, callbacks) => {
            streams.status = callbacks;
            return { close: () => undefined };
          },
          artifactStreamClientFactory: () => ({
            applyUpdate: () => undefined,
            awareness: () => undefined,
            close: () => undefined,
          }),
        },
      },
      writeCommand: (id, intent) => {
        if (actualSender !== undefined) {
          sends.push({ id, intent, answer: () => undefined });
          return actualSender(id, intent);
        }
        const answer = deferred<SendReply>();
        sends.push({ id, intent, answer: answer.resolve });
        return answer.promise;
      },
    },
    hostId,
  );
  const { state, status } = streams;
  if (state === null || status === null)
    throw new Error("missing records lanes");
  const stateStream = state;
  status.onConnectionStatus("open", null, null, null);
  state.onConnectionStatus("open", null, null, null);
  const statusSnapshot = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (statusSnapshot.kind !== "snapshot")
    throw new Error("invalid status fixture");
  status.onSnapshot(statusSnapshot, true);

  async function delta(
    seq: number,
    upserts: EpicArtifactRecord[],
    tombstones: EpicDeletedArtifactRecord[],
  ): Promise<void> {
    const frame = epicStateSubscribeServerFrameSchemaV16.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: epoch,
      seq,
      artifactUpserts: upserts,
      artifactTombstones: tombstones,
      epicMeta: null,
      commentThreadUpserts: [],
      commentThreadRemovals: [],
    });
    if (frame.kind !== "delta") throw new Error("invalid records fixture");
    stateStream.onDelta(frame);
    await handle.flush();
  }
  return {
    handle,
    sends,
    delta,
    async resume() {
      stateStream.onConnectionStatus("reconnecting", null, null, null);
      await handle.flush();
      stateStream.onConnectionStatus("open", null, null, null);
      const frame = epicStateSubscribeServerFrameSchemaV16.parse({
        kind: "resumed",
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        position: 1,
        reconciledWithCloud: true,
      });
      if (frame.kind !== "resumed") throw new Error("invalid records fixture");
      stateStream.onResumed(frame);
      await handle.flush();
    },
    snapshot: async (withChild, moveCascade, neighbor) => {
      const snapshot = epicStateSubscribeServerFrameSchemaV16.parse({
        kind: "snapshot",
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        basis: "cold",
        position: 1,
        reconciledWithCloud: true,
        deletedArtifacts: [],
        commentThreads: [],
        epicMeta: {
          revision: 1,
          meta: { title: "Synthetic task", updatedAt: 1000 },
        },
        artifactRecords: [
          olderArtifact(rootId, null, 1, {}),
          ...(withChild
            ? [olderArtifact(childId, moveCascade ? otherId : rootId, 1, {})]
            : []),
          ...(moveCascade || neighbor
            ? [olderArtifact(otherId, null, 1, {})]
            : []),
        ],
      });
      if (snapshot.kind !== "snapshot")
        throw new Error("invalid records snapshot");
      state.onSnapshot(snapshot);
      await handle.flush();
    },
  };
}

async function seed(
  rig: Rig,
  withChild: boolean,
  moveCascade: boolean,
  neighbor: boolean,
): Promise<void> {
  await rig.snapshot(withChild, moveCascade, neighbor);
}

type Field = "rename" | "status" | "move";
type Scope = "direct" | "cascade";
type Order = "answer-first" | "frame-first";

function fieldIntent(
  field: Field,
  targetId: string,
  scope: Scope,
): EpicWriteCommandIntent {
  switch (field) {
    case "rename":
      return {
        kind: "rename-artifact",
        artifactId: targetId,
        title: savedTitle,
      };
    case "status":
      return {
        kind: "update-artifact-status",
        artifactId: targetId,
        artifactType: "ticket",
        status: 1,
      };
    case "move":
      return {
        kind: "reparent-artifact",
        artifactId: targetId,
        parentId: scope === "direct" ? otherId : rootId,
      };
  }
}

async function enqueueAndDispatch(
  rig: Rig,
  intent: EpicWriteCommandIntent,
): Promise<{ readonly id: string; readonly answer: Sent["answer"] }> {
  const id = await rig.handle.store.getState().enqueueWriteCommand(intent);
  if (id === null) throw new Error(`write was not admitted: ${intent.kind}`);
  await rig.handle.flush();
  const sent = rig.sends.find(({ id: sentId }) => sentId === id);
  if (sent === undefined)
    throw new Error(`write was not dispatched: ${intent.kind}`);
  return { id, answer: sent.answer };
}

async function commit(
  rig: Rig,
  intent: EpicWriteCommandIntent,
  hostId: string,
): Promise<string> {
  const { id, answer } = await enqueueAndDispatch(rig, intent);
  const outcome = rig.handle.store.getState().waitForWriteCommand(id);
  answer({ hostId });
  await rig.handle.flush();
  expect(await outcome).toMatchObject({ commandId: id, state: "committed" });
  return id;
}

function ownTombstone(
  field: Field,
  id: string,
  parentId: string | null,
): EpicDeletedArtifactRecord {
  return deleted(
    olderArtifact(id, parentId, 3, {
      title: field === "rename" ? savedTitle : "Old title",
      status: field === "status" ? 1 : 0,
    }),
  );
}

async function runOwnDelete({
  hostId,
  scope,
  field,
  order,
  entryPoint,
  resumed,
  expectedReceipt,
}: {
  readonly hostId: string;
  readonly scope: Scope;
  readonly field: Field;
  readonly order: Order;
  readonly entryPoint: "confirmed" | "row" | "selection";
  readonly resumed: boolean;
  readonly expectedReceipt: "committed" | "superseded";
}): Promise<void> {
  const rig = openRig(hostId, undefined);
  try {
    const cascade = scope === "cascade";
    const move = field === "move";
    await seed(rig, cascade, move && cascade, move && !cascade);
    if (resumed) await rig.resume();
    expect(rig.handle.store.getState().artifactMembershipNeedsSnapshot).toBe(
      resumed,
    );
    const targetId = scope === "cascade" ? childId : rootId;
    const fieldCommand = fieldIntent(field, targetId, scope);
    const fieldWriteId = await commit(rig, fieldCommand, hostId);
    const deleteIntent: EpicWriteCommandIntent = {
      kind: "delete-artifact",
      artifactId: rootId,
      ...(entryPoint === "confirmed"
        ? captureDeleteConfirmation({
            taskId: epoch,
            artifactId: rootId,
            artifacts: rig.handle.store.getState().artifacts,
          })
        : {}),
      ...(entryPoint === "selection" ? { fromSelection: true } : {}),
    };
    const deletion = await enqueueAndDispatch(rig, deleteIntent);
    const deleteOutcome = rig.handle.store
      .getState()
      .waitForWriteCommand(deletion.id);
    await settleDeleteOrder({
      rig,
      deletion,
      deleteOutcome,
      order,
      hostId,
      tombstones: deleteTombstones(field, scope),
    });

    const final = rig.handle.store.getState();
    expect(final.artifacts.byId[rootId]).toBeUndefined();
    expect(final.artifacts.byId[childId]).toBeUndefined();
    expect(rig.sends.map(({ intent }) => intent.kind)).toEqual([
      fieldCommand.kind,
      "delete-artifact",
    ]);
    const original = requiredReceipt(rig, fieldWriteId);
    expect(original.state).toBe(expectedReceipt);
    expect(presentEpicWriteCommand(original).statusLabel).toBe(
      expectedReceipt === "committed" ? "Applied by the host" : "Replaced",
    );
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(final.writeCommands),
      ),
    ).toBe(expectedReceipt === "committed" ? null : "superseded");
  } finally {
    rig.handle.dispose();
  }
}

function deleteTombstones(
  field: Field,
  scope: Scope,
): EpicDeletedArtifactRecord[] {
  const memberId = scope === "cascade" ? childId : rootId;
  let memberParent: string | null = null;
  if (scope === "cascade") memberParent = rootId;
  if (field === "move" && scope === "direct") memberParent = otherId;
  const tombstones = [ownTombstone(field, memberId, memberParent)];
  if (scope === "cascade")
    tombstones.push(deleted(olderArtifact(rootId, null, 3, {})));
  return tombstones;
}

async function settleDeleteOrder({
  rig,
  deletion,
  deleteOutcome,
  order,
  hostId,
  tombstones,
}: {
  readonly rig: Rig;
  readonly deletion: { readonly id: string; readonly answer: Sent["answer"] };
  readonly deleteOutcome: Promise<unknown>;
  readonly order: Order;
  readonly hostId: string;
  readonly tombstones: EpicDeletedArtifactRecord[];
}): Promise<void> {
  if (order === "frame-first") {
    await rig.delta(2, [], tombstones);
    expect(requiredReceipt(rig, deletion.id).state).toBe("pending");
    deletion.answer({ hostId, deleted: true });
    await rig.handle.flush();
  } else {
    deletion.answer({ hostId, deleted: true });
    await rig.handle.flush();
    await rig.delta(2, [], tombstones);
  }
  await expect(deleteOutcome).resolves.toMatchObject({
    commandId: deletion.id,
    state: "committed",
  });
}

const cases = [
  {
    name: "computer direct rename answer-first",
    hostId: host,
    scope: "direct",
    field: "rename",
    order: "answer-first",
  },
  {
    name: "computer direct status frame-first",
    hostId: host,
    scope: "direct",
    field: "status",
    order: "frame-first",
  },
  {
    name: "computer cascade move answer-first",
    hostId: host,
    scope: "cascade",
    field: "move",
    order: "answer-first",
  },
  {
    name: "computer cascade rename frame-first",
    hostId: host,
    scope: "cascade",
    field: "rename",
    order: "frame-first",
  },
  {
    name: "pool direct move frame-first",
    hostId: POOL_HOST_ID,
    scope: "direct",
    field: "move",
    order: "frame-first",
  },
  {
    name: "pool direct status answer-first",
    hostId: POOL_HOST_ID,
    scope: "direct",
    field: "status",
    order: "answer-first",
  },
  {
    name: "pool cascade status frame-first",
    hostId: POOL_HOST_ID,
    scope: "cascade",
    field: "status",
    order: "frame-first",
  },
  {
    name: "pool cascade rename answer-first",
    hostId: POOL_HOST_ID,
    scope: "cascade",
    field: "rename",
    order: "answer-first",
  },
] as const;

it.each(cases)(
  "preserves the committed receipt for $name",
  async ({ hostId, scope, field, order }) => {
    await runOwnDelete({
      hostId,
      scope,
      field,
      order,
      entryPoint: "confirmed",
      resumed: false,
      expectedReceipt: "committed",
    });
  },
);

it.each([
  { entryPoint: "row", scope: "direct", field: "rename" },
  { entryPoint: "selection", scope: "cascade", field: "rename" },
  { entryPoint: "row", scope: "direct", field: "move" },
  { entryPoint: "selection", scope: "cascade", field: "move" },
] as const)(
  "keeps a committed $field when an immediate $entryPoint Delete frame arrives first",
  async ({ entryPoint, scope, field }) => {
    await runOwnDelete({
      hostId: host,
      scope,
      field,
      order: "frame-first",
      entryPoint,
      resumed: false,
      expectedReceipt: "committed",
    });
  },
);

it.each([
  {
    entryPoint: "row",
    scope: "direct",
    field: "rename",
    expectedReceipt: "committed",
  },
  {
    entryPoint: "row",
    scope: "direct",
    field: "status",
    expectedReceipt: "committed",
  },
  {
    entryPoint: "row",
    scope: "direct",
    field: "move",
    expectedReceipt: "committed",
  },
  {
    entryPoint: "selection",
    scope: "cascade",
    field: "rename",
    expectedReceipt: "superseded",
  },
] as const)(
  "keeps a $scope $field receipt $expectedReceipt when Delete arrives first on a resumed list",
  async ({ entryPoint, scope, field, expectedReceipt }) => {
    await runOwnDelete({
      hostId: host,
      scope,
      field,
      order: "frame-first",
      entryPoint,
      resumed: true,
      expectedReceipt,
    });
  },
);

it("keeps the affirmative Delete bit from the real dispatcher in a pool receipt", async () => {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("pool fixture must build");
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => "own-delete-dispatch-request",
    handlers: {
      "epic.renameArtifact": () => ({ updated: true, committedSeq: null }),
      "epic.deleteArtifact": () => ({ deleted: true, committedSeq: null }),
    },
  });
  const queryClient = new QueryClient();
  const spine = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === POOL_HOST_ID ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "own-delete-test-token",
    }),
  );
  const requester = spine.createRequesterForHostId(POOL_HOST_ID);
  const rig = openRig(POOL_HOST_ID, (commandId, intent) =>
    dispatchEpicWriteCommand(
      {
        epicId: epoch,
        requester: () => requester,
        owner: AUTHENTICATED_USER_FIXTURE_ID,
      },
      commandId,
      intent,
    ),
  );
  try {
    await seed(rig, false, false, false);
    const renameId = await commit(
      rig,
      {
        kind: "rename-artifact",
        artifactId: rootId,
        title: savedTitle,
      },
      POOL_HOST_ID,
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    const deletionId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    if (deletionId === null) throw new Error("Delete was not admitted");
    const deleteOutcome = rig.handle.store
      .getState()
      .waitForWriteCommand(deletionId);
    await rig.handle.flush();
    await expect(deleteOutcome).resolves.toMatchObject({
      commandId: deletionId,
      state: "committed",
    });
    expect(
      messenger.calls.filter(({ method }) => method === "epic.deleteArtifact"),
    ).toHaveLength(1);
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: savedTitle }))],
    );
    expect(receipt(rig, renameId)?.state).toBe("committed");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Applied by the host");
  } finally {
    rig.handle.dispose();
    queryClient.clear();
  }
});

it("carries and sends the confirmed #4298 Delete after pool replacement", async () => {
  const taskId = "carried-delete-association";
  const userId = "carried-delete-user";
  const parent = "carried-delete-parent";
  const child = "carried-delete-child";
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Test user", email: "test@example.invalid" },
      { userId, username: "test-user" },
      [],
    );
  const sourceWrites: Array<{
    readonly id: string;
    readonly intent: EpicWriteCommandIntent;
  }> = [];
  const successorWrites: Array<{
    readonly id: string;
    readonly intent: EpicWriteCommandIntent;
  }> = [];
  const source = openPoolWriteAdoptionFixture({
    epoch: "carried-delete-source",
    epicId: taskId,
    userId,
    artifactIds: [parent, child],
    initialParents: { [child]: parent },
    write: (id, intent) => {
      sourceWrites.push({ id, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  });
  const successor = openPoolWriteAdoptionFixture({
    epoch: "carried-delete-successor",
    epicId: taskId,
    userId,
    artifactIds: [parent, child],
    initialParents: { [child]: parent },
    write: (id, intent) => {
      successorWrites.push({ id, intent });
      const affirmative: { readonly hostId: string; readonly deleted: true } = {
        hostId: POOL_HOST_ID,
        deleted: true,
      };
      return Promise.resolve(
        intent.kind === "delete-artifact"
          ? affirmative
          : { hostId: POOL_HOST_ID },
      );
    },
  });
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(taskId, () => source.handle);
  try {
    source.pause();
    const witness = captureDeleteConfirmation({
      taskId,
      artifactId: parent,
      artifacts: source.handle.store.getState().artifacts,
    });
    expect(
      witness.confirmedWitness?.descendants.map(({ artifact: row }) => row.id),
    ).toContain(child);
    const submittedDelete = await source.handle.store
      .getState()
      .submitWriteCommand({
        kind: "delete-artifact",
        artifactId: parent,
        ...witness,
      });
    if (submittedDelete === "busy") throw new Error("Delete was busy");
    const deleteId = submittedDelete;
    if (deleteId === null) throw new Error("Delete was not admitted");
    const deleteOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(deleteId);
    const deleteSettlement = deleteOutcome.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    source.fence();
    expect(
      source.handle.store.getState().poolReplacementWriteEvidence,
    ).toMatchObject([
      {
        command: { commandId: deleteId },
        dispatch: "not-sent",
        baseline: { kind: "delete-artifact" },
      },
    ]);
    expect(
      registry.replaceMounted(taskId, source.handle, successor.handle, {
        hostStamp: null,
        ownerIdentityKey: null,
        poolRecovery: true,
      }),
    ).toBe(true);
    await successor.handle.flush();
    const settledDelete = await deleteSettlement;
    if (settledDelete.status === "rejected") throw settledDelete.reason;
    expect(settledDelete).toMatchObject({
      status: "fulfilled",
      value: { commandId: deleteId, state: "committed" },
    });

    const transferred = successorWrites.find(({ id }) => id === deleteId);
    expect(sourceWrites).toEqual([]);
    expect(transferred?.intent).toMatchObject({
      kind: "delete-artifact",
      artifactId: parent,
      confirmedWitness: {
        artifact: { id: parent },
        descendants: [{ artifact: { id: child }, parentId: parent }],
      },
    });
    expect(
      successorWrites.filter(({ intent }) => intent.kind === "delete-artifact"),
    ).toHaveLength(1);
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
    registry.disposeAll();
    useAuthStore.getState().setSignedOut();
  }
});

it("drops a held Delete association on pool replacement and ignores its late answer", async () => {
  const taskId = "held-delete-replacement";
  const userId = "held-delete-user";
  const parent = "held-delete-parent";
  const child = "held-delete-child";
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Test user", email: "test@example.invalid" },
      { userId, username: "test-user" },
      [],
    );
  const heldDelete = deferred<{ readonly hostId: string }>();
  const deleteStarted = deferred<void>();
  const sourceWrites: Array<{
    readonly id: string;
    readonly intent: EpicWriteCommandIntent;
  }> = [];
  const successorWrites: Array<{
    readonly id: string;
    readonly intent: EpicWriteCommandIntent;
  }> = [];
  const source = openPoolWriteAdoptionFixture({
    epoch: "held-delete-source",
    epicId: taskId,
    userId,
    artifactIds: [parent, child],
    initialParents: { [child]: parent },
    write: (id, intent) => {
      sourceWrites.push({ id, intent });
      if (intent.kind === "delete-artifact") {
        deleteStarted.resolve(undefined);
        return heldDelete.promise;
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  });
  const successor = openPoolWriteAdoptionFixture({
    epoch: "held-delete-successor",
    epicId: taskId,
    userId,
    artifactIds: [parent, child],
    initialParents: { [child]: parent },
    write: (id, intent) => {
      successorWrites.push({ id, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  });
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(taskId, () => source.handle);
  try {
    const renameId = await source.handle.store.getState().submitWriteCommand({
      kind: "rename-artifact",
      artifactId: child,
      title: savedTitle,
    });
    if (renameId === "busy") throw new Error("rename was busy");
    if (renameId === null) throw new Error("rename was not admitted");
    await source.handle.flush();
    await expect(
      source.handle.store.getState().waitForWriteCommand(renameId),
    ).resolves.toMatchObject({ commandId: renameId, state: "committed" });

    const witness = captureDeleteConfirmation({
      taskId,
      artifactId: parent,
      artifacts: source.handle.store.getState().artifacts,
    });
    const deleteId = await source.handle.store.getState().submitWriteCommand({
      kind: "delete-artifact",
      artifactId: parent,
      ...witness,
    });
    if (deleteId === "busy") throw new Error("Delete was busy");
    if (deleteId === null) throw new Error("Delete was not admitted");
    const deleteOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(deleteId);
    const deleteSettlement = deleteOutcome.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    await deleteStarted.promise;
    expect(sourceWrites.map(({ intent }) => intent.kind)).toEqual([
      "rename-artifact",
      "delete-artifact",
    ]);

    source.fence();
    expect(
      registry.replaceMounted(taskId, source.handle, successor.handle, {
        hostStamp: null,
        ownerIdentityKey: null,
        poolRecovery: true,
      }),
    ).toBe(true);
    await successor.handle.flush();
    const abandonedOutgoing = await deleteSettlement;
    expect(abandonedOutgoing.status).toBe("rejected");
    if (abandonedOutgoing.status === "rejected") {
      expect(abandonedOutgoing.reason).toBeInstanceOf(
        ExpiredEpicWriteOutcomeError,
      );
    }
    const outgoingBeforeLateAnswer = source.handle.store
      .getState()
      .writeCommands.find(({ commandId }) => commandId === renameId);
    if (outgoingBeforeLateAnswer === undefined)
      throw new Error("outgoing receipt missing");
    expect(outgoingBeforeLateAnswer.state).toBe("committed");
    expect(presentEpicWriteCommand(outgoingBeforeLateAnswer).statusLabel).toBe(
      "Applied by the host",
    );
    expect(successorWrites).toEqual([]);
    expect(
      successor.handle.store
        .getState()
        .writeCommands.some(
          ({ commandId }) => commandId === renameId || commandId === deleteId,
        ),
    ).toBe(false);

    heldDelete.resolve({ hostId: POOL_HOST_ID });
    await source.handle.flush();
    const outgoingAfterLateAnswer = source.handle.store
      .getState()
      .writeCommands.find(({ commandId }) => commandId === renameId);
    if (outgoingAfterLateAnswer === undefined)
      throw new Error("outgoing receipt missing after answer");
    expect(outgoingAfterLateAnswer.state).toBe("committed");
    expect(presentEpicWriteCommand(outgoingAfterLateAnswer).statusLabel).toBe(
      "Applied by the host",
    );
    expect(
      successor.handle.store
        .getState()
        .writeCommands.some(({ commandId }) => commandId === renameId),
    ).toBe(false);
  } finally {
    heldDelete.resolve({ hostId: POOL_HOST_ID });
    source.handle.dispose();
    successor.handle.dispose();
    registry.disposeAll();
    useAuthStore.getState().setSignedOut();
  }
});

async function startRenameAndDelete(hostId: string, neighbor: boolean) {
  const rig = openRig(hostId, undefined);
  await seed(rig, false, false, neighbor);
  const renameId = await commit(
    rig,
    {
      kind: "rename-artifact",
      artifactId: rootId,
      title: savedTitle,
    },
    hostId,
  );
  const witness = captureDeleteConfirmation({
    taskId: epoch,
    artifactId: rootId,
    artifacts: rig.handle.store.getState().artifacts,
  });
  const deletion = await enqueueAndDispatch(rig, {
    kind: "delete-artifact",
    artifactId: rootId,
    ...witness,
  });
  return { rig, renameId, deletion };
}

function receipt(rig: Rig, id: string) {
  return rig.handle.store
    .getState()
    .writeCommands.find(({ commandId }) => commandId === id);
}

function requiredReceipt(rig: Rig, id: string) {
  const command = receipt(rig, id);
  if (command === undefined) throw new Error(`missing write receipt ${id}`);
  return command;
}

it("keeps a peer's contrary field value as Replaced even when a later Delete removes that root", async () => {
  const { rig, renameId, deletion } = await startRenameAndDelete(host, false);
  try {
    await rig.delta(
      2,
      [olderArtifact(rootId, null, 2, { title: "Peer title" })],
      [],
    );
    expect(receipt(rig, renameId)?.state).toBe("superseded");
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await rig.delta(
      3,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: "Peer title" }))],
    );
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, renameId)).toMatchObject({ state: "superseded" });
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBe("superseded");
  } finally {
    rig.handle.dispose();
  }
});

it("does not preserve a receipt when the tombstone itself carries a contrary field value", async () => {
  const { rig, renameId, deletion } = await startRenameAndDelete(host, false);
  try {
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: "Peer title" }))],
    );
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, renameId)).toMatchObject({ state: "superseded" });
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBe("superseded");
  } finally {
    rig.handle.dispose();
  }
});

it("keeps a peer removal Replaced when it arrives before local Delete dispatch", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, true);
    const renameId = await commit(
      rig,
      {
        kind: "rename-artifact",
        artifactId: rootId,
        title: savedTitle,
      },
      host,
    );
    const preceding = await enqueueAndDispatch(rig, {
      kind: "rename-artifact",
      artifactId: otherId,
      title: "Earlier queued change",
    });
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    const deleteId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    if (deleteId === null) throw new Error("Delete was not admitted");
    const deleteOutcome = rig.handle.store
      .getState()
      .waitForWriteCommand(deleteId);
    await rig.handle.flush();
    expect(rig.sends.some(({ id }) => id === deleteId)).toBe(false);

    // This peer removal settles before the queued local Delete reaches its sender.
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: savedTitle }))],
    );
    expect(requiredReceipt(rig, renameId).state).toBe("superseded");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
    expect(rig.sends.some(({ id }) => id === deleteId)).toBe(false);

    preceding.answer({ hostId: host });
    await rig.handle.flush();
    await expect(deleteOutcome).resolves.toMatchObject({
      commandId: deleteId,
      state: "superseded",
    });
    expect(rig.sends.some(({ id }) => id === deleteId)).toBe(false);
    expect(requiredReceipt(rig, renameId).state).toBe("superseded");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBe("superseded");
  } finally {
    rig.handle.dispose();
  }
});

it("does not attribute an out-of-confirmed-scope disappearance to a successful Delete", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, true);
    const neighborRename = await commit(
      rig,
      {
        kind: "rename-artifact",
        artifactId: otherId,
        title: savedTitle,
      },
      host,
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await rig.delta(
      2,
      [],
      [
        deleted(olderArtifact(rootId, null, 3, {})),
        deleted(olderArtifact(otherId, null, 3, { title: savedTitle })),
      ],
    );
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, neighborRename)?.state).toBe("superseded");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, neighborRename)).statusLabel,
    ).toBe("Replaced");
  } finally {
    rig.handle.dispose();
  }
});

it.each([
  ["false answer", { hostId: host, deleted: false }],
  ["response without affirmative Delete bit", { hostId: host }],
  [
    "refusal",
    {
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "refused",
        retryable: false,
      },
    },
  ],
  ["unknown answer", { kind: "unknown-outcome", reason: "answer lost" }],
] as const)("does not preserve a receipt after a %s", async (_name, answer) => {
  const { rig, renameId, deletion } = await startRenameAndDelete(host, false);
  try {
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: savedTitle }))],
    );
    deletion.answer(answer);
    await rig.handle.flush();
    const deleteReceipt = receipt(rig, deletion.id);
    if ("kind" in answer && answer.kind === "unknown-outcome") {
      // The matching tombstone can infer Delete's own outcome even though the
      // sender later reports uncertainty; it still cannot confirm attribution.
      expect(deleteReceipt).toMatchObject({
        state: "committed",
        delivery: "settled",
      });
    } else {
      await expect(
        rig.handle.store.getState().waitForWriteCommand(deletion.id),
      ).resolves.toMatchObject({ commandId: deletion.id });
    }
    expect(receipt(rig, renameId)?.state).toBe("superseded");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
  } finally {
    rig.handle.dispose();
  }
});

it("does not associate an epic-title receipt with artifact Delete", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, false);
    const titleId = await commit(
      rig,
      {
        kind: "update-epic-title",
        title: "New task title",
        updatedAt: 2000,
      },
      host,
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await rig.delta(2, [], [deleted(olderArtifact(rootId, null, 3, {}))]);
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, titleId)?.state).toBe("committed");
  } finally {
    rig.handle.dispose();
  }
});

it("does not revive a held receipt when its authority is disposed", async () => {
  const { rig, renameId } = await startRenameAndDelete(host, false);
  const deleteId = rig.handle.store.getState().writeCommands.at(-1)?.commandId;
  if (deleteId === undefined) throw new Error("missing pending Delete");
  const abandoned = rig.handle.store
    .getState()
    .waitForWriteCommand(deleteId)
    .then(
      () => "resolved",
      () => "rejected",
    );
  rig.handle.dispose();
  await expect(abandoned).resolves.toBe("rejected");
  expect(receipt(rig, renameId)?.state).toBe("committed");
  expect(
    presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
  ).toBe("Applied by the host");
});

function captureLandedExpiry(): {
  readonly fire: () => void;
  readonly restore: () => void;
} {
  const callbacks: Array<() => void> = [];
  const timers: Window = window;
  const realSetTimeout = timers.setTimeout.bind(timers);
  const spy = vi
    .spyOn(timers, "setTimeout")
    .mockImplementation((handler, timeout) => {
      if (timeout === 30_000 && typeof handler === "function") {
        callbacks.push(() => {
          Reflect.apply(handler, timers, []);
        });
        return -1;
      }
      return realSetTimeout(handler, timeout);
    });
  return {
    fire: () => {
      const callback = callbacks.shift();
      if (callback === undefined)
        throw new Error("landed TTL was not scheduled");
      callback();
    },
    restore: () => spy.mockRestore(),
  };
}

type CapturedExpiry = {
  readonly fire: () => void;
  readonly restore: () => void;
};

async function startSilentCascadeDelete(): Promise<{
  readonly rig: Rig;
  readonly expiry: CapturedExpiry;
  readonly renameId: string;
  readonly deletion: { readonly id: string; readonly answer: Sent["answer"] };
}> {
  vi.useFakeTimers({ toFake: ["Date"] });
  const expiry = captureLandedExpiry();
  const rig = openRig(host, undefined);
  try {
    await seed(rig, true, false, true);
    const renameId = await commit(
      rig,
      {
        kind: "rename-artifact",
        artifactId: childId,
        title: savedTitle,
      },
      host,
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    expect(
      witness.confirmedWitness?.descendants.map(({ artifact: row }) => row.id),
    ).toContain(childId);
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    return { rig, expiry, renameId, deletion };
  } catch (error: unknown) {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
    throw error;
  }
}

async function submitRename(
  rig: Rig,
  artifactId: string,
  title: string,
): Promise<string> {
  const commandId = await rig.handle.store.getState().submitWriteCommand({
    kind: "rename-artifact",
    artifactId,
    title,
  });
  if (commandId === "busy") throw new Error(`rename was busy: ${artifactId}`);
  if (commandId === null) throw new Error(`rename was refused: ${artifactId}`);
  await rig.handle.flush();
  return commandId;
}

async function settleRename(
  rig: Rig,
  commandId: string,
  evidence: {
    readonly artifactId: string;
    readonly parentId: string | null;
    readonly title: string;
    readonly seq: number;
  },
): Promise<void> {
  const sent = rig.sends.find(({ id }) => id === commandId);
  if (sent === undefined)
    throw new Error(`rename was not dispatched: ${evidence.artifactId}`);
  const outcome = rig.handle.store.getState().waitForWriteCommand(commandId);
  sent.answer({ hostId: host });
  await rig.handle.flush();
  await expect(outcome).resolves.toMatchObject({
    commandId,
    state: "committed",
  });
  await rig.delta(
    evidence.seq,
    [
      olderArtifact(evidence.artifactId, evidence.parentId, 3, {
        title: evidence.title,
      }),
    ],
    [],
  );
}

it("releases an affirmative cascade Delete hold at the landed expiry while records stay silent", async () => {
  const { rig, expiry, renameId, deletion } = await startSilentCascadeDelete();
  try {
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(requiredReceipt(rig, renameId).state).toBe("committed");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Applied by the host");
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(true);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(false);

    const siblingId = await submitRename(rig, otherId, "Sibling title");
    await settleRename(rig, siblingId, {
      artifactId: otherId,
      parentId: null,
      title: "Sibling title",
      seq: 2,
    });
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(true);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(false);

    vi.setSystemTime(Date.now() + 30_001);
    expiry.fire();
    await rig.handle.flush();
    expect(requiredReceipt(rig, renameId).state).toBe("committed");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Applied by the host");
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(false);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(false);

    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBeNull();
  } finally {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
  }
});

it("releases an already-due cascade hold when the affirmative Delete answer arrives", async () => {
  const { rig, expiry, renameId, deletion } = await startSilentCascadeDelete();
  try {
    vi.setSystemTime(Date.now() + 30_001);
    expiry.fire();
    await rig.handle.flush();
    expect(requiredReceipt(rig, renameId).state).toBe("committed");
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(true);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(false);

    const siblingId = await submitRename(rig, otherId, "Sibling title");
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(true);
    expect(rig.sends.some(({ id }) => id === siblingId)).toBe(false);

    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(requiredReceipt(rig, renameId).state).toBe("committed");
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Applied by the host");
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(false);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(true);

    await settleRename(rig, siblingId, {
      artifactId: otherId,
      parentId: null,
      title: "Sibling title",
      seq: 2,
    });
    expect(requiredReceipt(rig, renameId).state).toBe("committed");
    expect(requiredReceipt(rig, siblingId).state).toBe("committed");
    expect(readWriteFieldBusy(rig.handle, "rename", childId)).toBe(false);
    expect(readWriteFieldBusy(rig.handle, "rename", otherId)).toBe(false);
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBeNull();
  } finally {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
  }
});

it("defers a landed TTL that expires before either Delete event", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const expiry = captureLandedExpiry();
  const { rig, renameId, deletion } = await startRenameAndDelete(host, false);
  try {
    vi.setSystemTime(Date.now() + 30_001);
    expiry.fire();
    await rig.handle.flush();
    expect(receipt(rig, renameId)?.state).toBe("committed");
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: savedTitle }))],
    );
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, renameId)?.state).toBe("committed");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBeNull();
  } finally {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
  }
});

it("releases a timed-out cascade candidate as soon as a fresh frame proves the child survived", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const expiry = captureLandedExpiry();
  const rig = openRig(host, undefined);
  try {
    await seed(rig, true, false, true);
    const renameId = await commit(
      rig,
      {
        kind: "rename-artifact",
        artifactId: childId,
        title: savedTitle,
      },
      host,
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    expect(
      witness.confirmedWitness?.descendants.map(({ artifact: row }) => row.id),
    ).toContain(childId);
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    vi.setSystemTime(Date.now() + 30_001);
    expiry.fire();
    await rig.handle.flush();
    expect(receipt(rig, renameId)?.state).toBe("committed");

    // The records transaction proves survival before the delayed Delete answer.
    await rig.delta(
      2,
      [olderArtifact(childId, otherId, 2, {})],
      [deleted(olderArtifact(rootId, null, 3, {}))],
    );
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(rig.handle.store.getState().artifacts.byId[childId]?.parentId).toBe(
      otherId,
    );
    expect(receipt(rig, renameId)).toMatchObject({
      state: "superseded",
      resolution: { via: "landed-overlay-ttl" },
    });
    expect(
      presentEpicWriteCommand(requiredReceipt(rig, renameId)).statusLabel,
    ).toBe("Replaced");
    expect(
      deriveEpicWriteCommandAlert(
        summarizeEpicWriteCommands(rig.handle.store.getState().writeCommands),
      ),
    ).toBe("superseded");
  } finally {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
  }
});

it("defers a landed TTL that expires between affirmative answer and matching removal", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const expiry = captureLandedExpiry();
  const { rig, renameId, deletion } = await startRenameAndDelete(host, false);
  try {
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    vi.setSystemTime(Date.now() + 30_001);
    expiry.fire();
    await rig.handle.flush();
    expect(receipt(rig, renameId)?.state).toBe("committed");
    await rig.delta(
      2,
      [],
      [deleted(olderArtifact(rootId, null, 3, { title: savedTitle }))],
    );
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ commandId: deletion.id, state: "committed" });
    expect(receipt(rig, renameId)?.state).toBe("committed");
  } finally {
    rig.handle.dispose();
    expiry.restore();
    vi.useRealTimers();
  }
});

it("refuses a queued delete before its first send if the subtree gained a child", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, false);
    const blocker = await enqueueAndDispatch(rig, {
      kind: "update-epic-title",
      title: "A rename already sending",
      updatedAt: 2000,
    });
    const state = rig.handle.store.getState();
    const deletion = await state.enqueueWriteCommand({
      kind: "delete-artifact",
      artifactId: rootId,
      ...captureDeleteConfirmation({
        taskId: epoch,
        artifactId: rootId,
        artifacts: state.artifacts,
      }),
    });
    if (deletion === null) throw new Error("delete was not queued");
    const outcome = state
      .waitForWriteCommand(deletion)
      .catch((error: unknown) => error);
    expect(rig.handle.store.getState().artifacts.byId[rootId]?.id).toBe(rootId);
    await rig.delta(2, [olderArtifact(childId, rootId, 2, {})], []);

    blocker.answer({ hostId: host });
    await rig.handle.flush();

    expect(rig.sends.map(({ id }) => id)).toEqual([blocker.id]);
    expect(await outcome).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(rig.handle.store.getState().artifacts.byId[childId]?.parentId).toBe(
      rootId,
    );
  } finally {
    rig.handle.dispose();
  }
});

it("checks the subtree again after an attempt that did not run", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, false);
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...captureDeleteConfirmation({
        taskId: epoch,
        artifactId: rootId,
        artifacts: rig.handle.store.getState().artifacts,
      }),
    });
    const outcome = rig.handle.store
      .getState()
      .waitForWriteCommand(deletion.id)
      .catch((error: unknown) => error);
    deletion.answer({
      kind: "queued",
      reason: "Dial exhausted before sending",
      boundedRetry: false,
      retryAfterMs: null,
    });
    await rig.handle.flush();
    await rig.delta(2, [olderArtifact(childId, rootId, 2, {})], []);
    rig.handle.store.getState().retryWriteCommand(deletion.id);
    await rig.handle.flush();

    expect(rig.sends).toHaveLength(1);
    expect(await outcome).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(rig.handle.store.getState().artifacts.byId[rootId]?.id).toBe(rootId);
  } finally {
    rig.handle.dispose();
  }
});

it("preserves zero creation times in a delete confirmation", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, true, false, false);
    await rig.delta(
      2,
      [
        olderArtifact(rootId, null, 2, { createdAt: 0 }),
        olderArtifact(childId, rootId, 2, { createdAt: 0 }),
      ],
      [],
    );
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: rig.handle.store.getState().artifacts,
    });
    expect(witness.confirmedWitness).toMatchObject({
      artifact: { id: rootId, createdAt: 0 },
      descendants: [{ artifact: { id: childId, createdAt: 0 } }],
    });
    const deletion = await enqueueAndDispatch(rig, {
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    deletion.answer({ hostId: host, deleted: true });
    await rig.handle.flush();
    await expect(
      rig.handle.store.getState().waitForWriteCommand(deletion.id),
    ).resolves.toMatchObject({ state: "committed" });
  } finally {
    rig.handle.dispose();
  }
});

it("does not hide a child shown under the root by fresh records", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, true, false, true);
    await commit(
      rig,
      {
        kind: "reparent-artifact",
        artifactId: childId,
        parentId: otherId,
      },
      host,
    );
    const state = rig.handle.store.getState();
    expect(state.artifacts.byId[childId]?.parentId).toBe(otherId);
    const witness = captureDeleteConfirmation({
      taskId: epoch,
      artifactId: rootId,
      artifacts: state.artifacts,
    });
    expect(witness.confirmedWitness?.descendants).toEqual([]);

    await rig.delta(2, [olderArtifact(childId, rootId, 3, {})], []);
    const deletion = await state.enqueueWriteCommand({
      kind: "delete-artifact",
      artifactId: rootId,
      ...witness,
    });
    if (deletion === null) throw new Error("delete was not queued");
    const outcome = state
      .waitForWriteCommand(deletion)
      .catch((error: unknown) => error);
    await rig.handle.flush();

    expect(rig.sends.map(({ intent }) => intent.kind)).toEqual([
      "reparent-artifact",
    ]);
    expect(await outcome).toBeInstanceOf(PoolReplacementAbandonedWriteError);
  } finally {
    rig.handle.dispose();
  }
});

it.each(["expiry", "late tombstones"] as const)(
  "keeps a guarded delete visible while its answer is unknown, until %s",
  async (ending) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const expiry = captureLandedExpiry();
    const rig = openRig(host, undefined);
    try {
      await seed(rig, true, false, false);
      const deletion = await enqueueAndDispatch(rig, {
        kind: "delete-artifact",
        artifactId: rootId,
        ...captureDeleteConfirmation({
          taskId: epoch,
          artifactId: rootId,
          artifacts: rig.handle.store.getState().artifacts,
        }),
      });
      deletion.answer({ kind: "unknown-outcome", reason: "answer lost" });
      await rig.handle.flush();
      const visibleIds = () => rig.handle.store.getState().artifacts.allIds;
      expect(receipt(rig, deletion.id)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      });
      expect(visibleIds()).toEqual([rootId, childId]);

      if (ending === "expiry") {
        vi.setSystemTime(Date.now() + 30_001);
        expiry.fire();
        await rig.handle.flush();
        expect(visibleIds()).toEqual([rootId, childId]);
        expect(receipt(rig, deletion.id)?.state).toBe("superseded");
      } else {
        await rig.delta(
          2,
          [],
          [
            deleted(olderArtifact(rootId, null, 2, {})),
            deleted(olderArtifact(childId, rootId, 2, {})),
          ],
        );
        expect(visibleIds()).toEqual([]);
        expect(receipt(rig, deletion.id)?.state).toBe("committed");
      }
    } finally {
      rig.handle.dispose();
      expiry.restore();
      vi.useRealTimers();
    }
  },
);

it.each([host, POOL_HOST_ID])(
  "deletes a selected child with its parent through the %s write queue",
  async (serving) => {
    const rig = openRig(serving, undefined);
    try {
      await seed(rig, true, false, false);
      const store = () => rig.handle.store.getState();
      const parents = new Map(
        store().artifacts.allIds.map((id) => [
          id,
          store().artifacts.byId[id].parentId,
        ]),
      );
      const parentDispatched = Promise.withResolvers<Sent["answer"]>();
      const acknowledgeInheritedDelete = vi.fn();
      const result = deleteArtifactSelection({
        ids: [childId, rootId],
        parents,
        writeQueue: {
          isDeleted: (id) => wholeListArtifactAnswer(store(), id) === "deleted",
          acknowledgeInheritedDelete,
        },
        goesWith: (id, ancestor) => hasArtifactAncestor(parents, id, ancestor),
        send: async (artifactId) => {
          const { id, answer } = await enqueueAndDispatch(rig, {
            kind: "delete-artifact",
            artifactId,
          });
          parentDispatched.resolve(answer);
          await store().waitForWriteCommand(id);
          return { outcome: "deleted" };
        },
      });

      const answer = await parentDispatched.promise;
      expect(rig.sends.map(({ intent }) => intent)).toEqual([
        { kind: "delete-artifact", artifactId: rootId },
      ]);
      expect(store().artifacts.allIds).toEqual([rootId, childId]);

      answer({ hostId: serving, deleted: true });
      await rig.handle.flush();
      await expect(result).resolves.toEqual(
        new Map([
          [rootId, { outcome: "deleted" }],
          [childId, { outcome: "deleted" }],
        ]),
      );
      expect(rig.sends).toHaveLength(1);
      expect(acknowledgeInheritedDelete.mock.calls).toEqual([[childId]]);
      expect(store().artifacts.allIds).toEqual([]);
    } finally {
      rig.handle.dispose();
    }
  },
);

function deleteWholeListSelection(rig: Rig, ids: readonly string[]) {
  const store = () => rig.handle.store.getState();
  const { allIds, byId } = store().artifacts;
  const parents = new Map(allIds.map((id) => [id, byId[id].parentId]));
  return deleteArtifactSelection<string>({
    ids,
    parents,
    writeQueue: {
      isDeleted: (id) => wholeListArtifactAnswer(store(), id) === "deleted",
      acknowledgeInheritedDelete: () => undefined,
    },
    goesWith: (id, ancestor) => hasArtifactAncestor(parents, id, ancestor),
    send: async (artifactId) => {
      const commandId = await store().enqueueWriteCommand({
        kind: "delete-artifact",
        artifactId,
      });
      if (commandId === null)
        return { outcome: "refused", error: "not queued" };
      const command = await store().waitForWriteCommand(commandId);
      if (command.state === "committed") return { outcome: "deleted" };
      if (isUnconfirmedWriteExpiry(command.resolution))
        return { outcome: "unknown" };
      return { outcome: "refused", error: command.state };
    },
  });
}

it("queues every unrelated Delete at the press and counts a peer's removal while it waits", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, false, false, false);
    const extra = ["second-root", "third-root", "fourth-root"];
    const ids = [rootId, ...extra];
    await rig.delta(
      2,
      extra.map((id) => olderArtifact(id, null, 2, {})),
      [],
    );
    const result = deleteWholeListSelection(rig, ids);
    await rig.handle.flush();
    const pending = rig.handle.store.getState().writeCommands;
    expect(pending.map(({ intent }) => intent)).toEqual(
      ids.map((artifactId) => ({ kind: "delete-artifact", artifactId })),
    );

    await rig.delta(
      3,
      [],
      [deleted(olderArtifact("fourth-root", null, 3, {}))],
    );
    for (const [index, artifactId] of ids.entries()) {
      const sent = rig.sends.at(index);
      if (sent === undefined) {
        if (artifactId === "fourth-root") break;
        throw new Error(`Expected the queue to send ${artifactId}`);
      }
      expect(sent.intent).toEqual({ kind: "delete-artifact", artifactId });
      sent.answer({ hostId: host, deleted: artifactId !== "fourth-root" });
      await rig.handle.flush();
    }

    await expect(result).resolves.toEqual(
      new Map(ids.map((id) => [id, { outcome: "deleted" }])),
    );
  } finally {
    rig.handle.dispose();
  }
});

it("counts a parent and child that are already gone without claiming their Delete", async () => {
  const rig = openRig(host, undefined);
  try {
    await seed(rig, true, false, false);
    const parents = new Map([
      [rootId, null],
      [childId, rootId],
    ]);
    await rig.delta(
      2,
      [],
      [
        deleted(olderArtifact(rootId, null, 2, {})),
        deleted(olderArtifact(childId, rootId, 2, {})),
      ],
    );
    const acknowledgeInheritedDelete = vi.fn();
    const result = deleteArtifactSelection({
      ids: [rootId, childId],
      parents,
      writeQueue: {
        isDeleted: (id) =>
          wholeListArtifactAnswer(rig.handle.store.getState(), id) ===
          "deleted",
        acknowledgeInheritedDelete,
      },
      goesWith: (id, ancestor) => hasArtifactAncestor(parents, id, ancestor),
      send: () => {
        throw new Error("An already removed artifact must not send Delete");
      },
    });
    await expect(result).resolves.toEqual(
      new Map([
        [rootId, { outcome: "deleted" }],
        [childId, { outcome: "deleted" }],
      ]),
    );
    expect(acknowledgeInheritedDelete).not.toHaveBeenCalled();
  } finally {
    rig.handle.dispose();
  }
});

it.each(["expiry", "late tombstones"] as const)(
  "settles a selected child with its parent's lost Delete reply after %s",
  async (ending) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const expiry = captureLandedExpiry();
    const rig = openRig(host, undefined);
    try {
      await seed(rig, true, false, false);
      const result = deleteWholeListSelection(rig, [childId, rootId]);
      await rig.handle.flush();
      expect(rig.sends.map(({ intent }) => intent)).toEqual([
        { kind: "delete-artifact", artifactId: rootId },
      ]);
      rig.sends[0].answer({ kind: "unknown-outcome", reason: "answer lost" });
      await rig.handle.flush();
      const visible = () => rig.handle.store.getState().artifacts.allIds;
      expect(visible()).toEqual([rootId, childId]);

      if (ending === "expiry") {
        vi.setSystemTime(Date.now() + 30_001);
        expiry.fire();
        await rig.handle.flush();
      } else {
        await rig.delta(
          2,
          [],
          [
            deleted(olderArtifact(rootId, null, 2, {})),
            deleted(olderArtifact(childId, rootId, 2, {})),
          ],
        );
      }

      const outcome = ending === "expiry" ? "unknown" : "deleted";
      await expect(result).resolves.toEqual(
        new Map([
          [rootId, { outcome }],
          [childId, { outcome }],
        ]),
      );
      expect(rig.sends).toHaveLength(1);
      expect(visible()).toEqual(ending === "expiry" ? [rootId, childId] : []);
    } finally {
      rig.handle.dispose();
      expiry.restore();
      vi.useRealTimers();
    }
  },
);
