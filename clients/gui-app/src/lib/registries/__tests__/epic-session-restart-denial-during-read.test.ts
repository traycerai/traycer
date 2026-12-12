import { act, waitFor } from "@testing-library/react";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

it("withdraws the old editor's writer as soon as a restart candidate denies access during the outgoing chat read", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-restart-denial";
  const epicId = "epic-" + name;
  const epoch = "synthetic-next-authority";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Synthetic paragraph"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(epicId);
  assertTestFixture(original, "expected the mounted source");
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  const displayedWriter = (handle: NonNullable<typeof original>) =>
    handle.store.getState().displayedWriterByArtifactId[rig.artifactId];
  expect(displayedWriter(original)).toBe("writable");

  const { sessions, workers } = rig.transportSpy;
  const outgoing = sessions.at(0);
  const outgoingWorker = workers.at(0);
  assertPoolTaskLanes(outgoing, "expected outgoing lanes");
  assertTestFixture(outgoingWorker, "expected outgoing worker");
  act(() => {
    beginPendingChatCreation(epicId, {
      chatId: "synthetic-chat",
      hostId: original.hostId,
      parentChatId: null,
      title: "",
      ownerUserId: "synthetic-user",
    });
  });
  await waitFor(() =>
    expect(original.store.getState().holdsPendingChatCreations).toBe(true),
  );

  act(() => outgoing.status.onSnapshot(poolStatusLaneSnapshot(epoch), true));
  await waitFor(() => expect(sessions).toHaveLength(2));
  const candidate = sessions.at(1);
  const candidateWorker = workers.at(1);
  assertPoolTaskLanes(candidate, "expected candidate lanes");
  assertTestFixture(candidateWorker, "expected candidate worker");

  let chatReadSent = false;
  const releaseRead = outgoingWorker.holdMainFramesFrom((data) => {
    if (
      !isMainToWorkerFrame(data) ||
      data.frame !== "call" ||
      data.call.kind !== "chat-creations/read"
    )
      return false;
    chatReadSent = true;
    return true;
  });
  onTestFinished(releaseRead);

  const target = candidateWorker.createWorker();
  let candidateProvedLoss = false;
  const recordLoss = ({ data }: BridgeMessageEventLike) => {
    if (
      isWorkerToMainFrame(data) &&
      data.frame === "event" &&
      data.event.kind === "projection" &&
      typeof data.event.value === "object" &&
      data.event.value !== null &&
      Reflect.get(data.event.value, "accessLost") === true
    )
      candidateProvedLoss = true;
  };
  target.addEventListener("message", recordLoss);
  onTestFinished(() => target.removeEventListener("message", recordLoss));
  act(() => {
    candidate.status.onConnectionStatus("open", null, null, null);
    candidate.state.onConnectionStatus("open", null, null, null);
    candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidate.state.onSnapshot(poolStateLaneSnapshot(epoch, "Synthetic task"));
  });
  await waitFor(() => expect(chatReadSent).toBe(true));
  expect(registry.peek(epicId)).toBe(original);
  act(() => {
    candidate.status.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code: "FORBIDDEN",
          reason: "Synthetic access loss",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  });
  await act(async () => candidateWorker.flush());
  expect(candidateProvedLoss).toBe(true);
  const denied = registry.peek(epicId);
  assertTestFixture(denied, "expected the denied candidate to be mounted");
  expect(denied).not.toBe(original);
  expect(denied.store.getState().accessLost).toBe(true);
  expect(displayedWriter(original)).toBe("lost");

  await act(async () => {
    releaseRead();
    await outgoingWorker.flush();
  });
  expect(registry.peek(epicId)).toBe(denied);
  expect(denied.store.getState().accessLost).toBe(true);
  expect(displayedWriter(original)).toBe("lost");
});

it("keeps the outgoing writer while a live pool winner loses proof during the chat read", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-live-pool-proof-loss-during-read";
  const epicId = "epic-" + name;
  const epoch = "synthetic-live-pool-successor";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Synthetic paragraph"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(epicId);
  assertTestFixture(original, "expected the mounted source");
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  const displayedWriter = () =>
    original.store.getState().displayedWriterByArtifactId[rig.artifactId];
  expect(displayedWriter()).toBe("writable");

  const { sessions, workers } = rig.transportSpy;
  const outgoing = sessions.at(0);
  const outgoingWorker = workers.at(0);
  assertPoolTaskLanes(outgoing, "expected outgoing lanes");
  assertTestFixture(outgoingWorker, "expected outgoing worker");
  act(() => {
    beginPendingChatCreation(epicId, {
      chatId: "synthetic-live-pending-chat",
      hostId: original.hostId,
      parentChatId: null,
      title: "",
      ownerUserId: "synthetic-user",
    });
  });
  await waitFor(() =>
    expect(original.store.getState().holdsPendingChatCreations).toBe(true),
  );
  let chatReadSent = false;
  const releaseRead = outgoingWorker.holdMainFramesFrom((data) => {
    if (
      !isMainToWorkerFrame(data) ||
      data.frame !== "call" ||
      data.call.kind !== "chat-creations/read"
    )
      return false;
    chatReadSent = true;
    return true;
  });
  onTestFinished(releaseRead);

  const writerProjectionSamples = [displayedWriter() ?? "missing"];
  const stopObservingWriterProjection = original.store.subscribe((state) => {
    writerProjectionSamples.push(
      state.displayedWriterByArtifactId[rig.artifactId] ?? "missing",
    );
  });
  onTestFinished(stopObservingWriterProjection);
  const outgoingCandidate = outgoing.bodyLanes.find(
    (lane) => lane.artifactId === rig.artifactId,
  );
  assertTestFixture(outgoingCandidate, "expected the outgoing body lane");
  const sourceSeed = rig.saveSourceSeed(0);
  const readOnlyDoc = new Y.Doc();
  onTestFinished(() => readOnlyDoc.destroy());
  Y.applyUpdate(readOnlyDoc, sourceSeed.update);
  const readOnlyFrame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: outgoingCandidate.authorityEpoch,
    artifactId: rig.artifactId,
    docGuid: sourceSeed.receipt.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(readOnlyDoc),
    readOnly: true,
  });
  if (readOnlyFrame.kind !== "doc")
    throw new Error("expected a read-only doc frame");
  const candidate = rig.retargetTo(POOL_HOST_ID);
  const candidateWorker = workers.at(-1);
  assertPoolTaskLanes(candidate, "expected candidate lanes");
  assertTestFixture(candidateWorker, "expected candidate worker");
  act(() => {
    candidate.status.onConnectionStatus("open", null, null, null);
    candidate.state.onConnectionStatus("open", null, null, null);
    candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidate.state.onSnapshot(poolStateLaneSnapshot(epoch, "Synthetic task"));
  });
  await waitFor(() => expect(chatReadSent).toBe(true));
  expect(registry.peek(epicId)).toBe(original);
  expect(candidate.statusClosed).toBe(false);
  const attemptsBeforeProofLoss = sessions.length;
  await act(async () => {
    outgoingCandidate.callbacks.onDoc(
      readOnlyFrame,
      Y.encodeStateAsUpdate(readOnlyDoc),
    );
    await outgoingWorker.flush();
  });
  const outgoingWasReadOnlyBeforeProofLoss =
    original.store.getState().artifactRooms.readOnlyByArtifactId?.[
      rig.artifactId
    ] === true;
  expect(displayedWriter()).toBe("writable");
  const retainedPermission = epicStatusSubscribeServerFrameSchemaV11.parse({
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 2,
    kind: "permissionChanged",
    permissionRole: "owner",
  });
  if (retainedPermission.kind !== "permissionChanged")
    throw new Error("expected a retained permission transition");
  await act(async () => {
    candidate.status.onTransition(retainedPermission, true);
    await candidateWorker.flush();
  });
  await waitFor(() =>
    expect(sessions.length).toBeGreaterThan(attemptsBeforeProofLoss),
  );
  const retryCandidate = sessions.at(-1);
  assertPoolTaskLanes(retryCandidate, "expected the recovery candidate");
  act(() => {
    retryCandidate.status.onConnectionStatus("open", null, null, null);
    retryCandidate.state.onConnectionStatus("open", null, null, null);
    retryCandidate.status.onSnapshot(
      poolStatusLaneSnapshot("synthetic-live-pool-retry"),
      true,
    );
    retryCandidate.state.onSnapshot(
      poolStateLaneSnapshot("synthetic-live-pool-retry", "Synthetic task"),
    );
  });
  await act(async () => {
    releaseRead();
    await outgoingWorker.flush();
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
  const installed = registry.peek(epicId);
  assertTestFixture(installed, "expected the recovery candidate to install");
  expect(installed.hostId).toBe(POOL_HOST_ID);
  expect(installed.store.getState().holdsPendingChatCreations).toBe(true);
  expect({
    outgoingWasReadOnlyBeforeProofLoss,
    writerStayedWritable: writerProjectionSamples.every(
      (projection) => projection === "writable",
    ),
  }).toEqual({
    outgoingWasReadOnlyBeforeProofLoss: true,
    writerStayedWritable: true,
  });
});

it("keeps the outgoing writer while a selected pool worker dies during the chat read; post-read crash recovery stays unchanged", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-dead-pool-winner-during-read";
  const epicId = "epic-" + name;
  const epoch = "synthetic-dead-pool-successor";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Synthetic paragraph"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(epicId);
  assertTestFixture(original, "expected the mounted source");
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  const displayedWriter = () =>
    original.store.getState().displayedWriterByArtifactId[rig.artifactId];
  expect(displayedWriter()).toBe("writable");

  const { sessions, workers } = rig.transportSpy;
  const outgoing = sessions.at(0);
  const outgoingWorker = workers.at(0);
  assertPoolTaskLanes(outgoing, "expected outgoing lanes");
  assertTestFixture(outgoingWorker, "expected outgoing worker");
  act(() => {
    beginPendingChatCreation(epicId, {
      chatId: "synthetic-dead-pending-chat",
      hostId: original.hostId,
      parentChatId: null,
      title: "",
      ownerUserId: "synthetic-user",
    });
  });
  await waitFor(() =>
    expect(original.store.getState().holdsPendingChatCreations).toBe(true),
  );

  const writerProjectionSamples = [displayedWriter() ?? "missing"];
  const stopObservingWriterProjection = original.store.subscribe((state) => {
    writerProjectionSamples.push(
      state.displayedWriterByArtifactId[rig.artifactId] ?? "missing",
    );
  });
  onTestFinished(stopObservingWriterProjection);
  const outgoingBody = outgoing.bodyLanes.find(
    (lane) => lane.artifactId === rig.artifactId,
  );
  assertTestFixture(outgoingBody, "expected the outgoing body lane");
  const sourceSeed = rig.saveSourceSeed(0);
  const readOnlyDoc = new Y.Doc();
  onTestFinished(() => readOnlyDoc.destroy());
  Y.applyUpdate(readOnlyDoc, sourceSeed.update);
  const readOnlyFrame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: outgoingBody.authorityEpoch,
    artifactId: rig.artifactId,
    docGuid: sourceSeed.receipt.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(readOnlyDoc),
    readOnly: true,
  });
  if (readOnlyFrame.kind !== "doc")
    throw new Error("expected a read-only doc frame");
  let chatReadSent = false;
  const releaseRead = outgoingWorker.holdMainFramesFrom((data) => {
    if (
      !isMainToWorkerFrame(data) ||
      data.frame !== "call" ||
      data.call.kind !== "chat-creations/read"
    )
      return false;
    chatReadSent = true;
    return true;
  });
  onTestFinished(releaseRead);

  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(constructWorker, "expected the worker factory");
  let killCandidate: (() => void) | null = null;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    const listeners = new Set<(event: BridgeMessageEventLike) => void>();
    killCandidate = (): void => {
      for (const listener of [...listeners]) {
        listener({
          data: {
            frame: "event",
            event: {
              kind: "fatal",
              message: "the runtime worker died",
              stack: null,
            },
          },
        });
      }
    };
    return {
      ...worker,
      postMessage: (...args: Parameters<typeof worker.postMessage>) =>
        worker.postMessage(...args),
      addEventListener: (
        type: "message",
        listener: (event: BridgeMessageEventLike) => void,
      ): void => {
        listeners.add(listener);
        worker.addEventListener(type, listener);
      },
      removeEventListener: (
        type: "message",
        listener: (event: BridgeMessageEventLike) => void,
      ): void => {
        listeners.delete(listener);
        worker.removeEventListener(type, listener);
      },
    };
  });
  const candidate = rig.retargetTo(POOL_HOST_ID);
  __setEpicRuntimeWorkerFactoryForTests(constructWorker);
  const candidateWorker = workers.at(-1);
  assertPoolTaskLanes(candidate, "expected candidate lanes");
  assertTestFixture(candidateWorker, "expected candidate worker");
  act(() => {
    candidate.status.onConnectionStatus("open", null, null, null);
    candidate.state.onConnectionStatus("open", null, null, null);
    candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidate.state.onSnapshot(poolStateLaneSnapshot(epoch, "Synthetic task"));
  });
  await waitFor(() => expect(chatReadSent).toBe(true));
  await act(async () => {
    outgoingBody.callbacks.onDoc(
      readOnlyFrame,
      Y.encodeStateAsUpdate(readOnlyDoc),
    );
    await outgoingWorker.flush();
  });
  const outgoingWasReadOnlyBeforeWorkerDeath =
    original.store.getState().artifactRooms.readOnlyByArtifactId?.[
      rig.artifactId
    ] === true;
  expect(outgoingWasReadOnlyBeforeWorkerDeath).toBe(true);
  expect(displayedWriter()).toBe("writable");
  expect(registry.peek(epicId)).toBe(original);
  expect(sessions).toHaveLength(2);
  expect(killCandidate).not.toBeNull();
  await act(async () => {
    killCandidate?.();
    await candidateWorker.flush();
  });
  expect(registry.peek(epicId)).toBe(original);
  expect(sessions).toHaveLength(2);
  expect(displayedWriter()).toBe("writable");
  expect(
    writerProjectionSamples.every((projection) => projection === "writable"),
  ).toBe(true);

  await act(async () => {
    releaseRead();
    await outgoingWorker.flush();
  });
  await waitFor(() => expect(sessions.length).toBeGreaterThan(2));
  const retryCandidate = sessions.at(-1);
  assertPoolTaskLanes(retryCandidate, "expected the recovery candidate");
  act(() => {
    retryCandidate.status.onConnectionStatus("open", null, null, null);
    retryCandidate.state.onConnectionStatus("open", null, null, null);
    retryCandidate.status.onSnapshot(
      poolStatusLaneSnapshot("synthetic-dead-pool-retry"),
      true,
    );
    retryCandidate.state.onSnapshot(
      poolStateLaneSnapshot("synthetic-dead-pool-retry", "Synthetic task"),
    );
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
  const installed = registry.peek(epicId);
  assertTestFixture(installed, "expected the recovery candidate to install");
  expect(installed.hostId).toBe(POOL_HOST_ID);
  expect(installed.store.getState().holdsPendingChatCreations).toBe(true);
});
