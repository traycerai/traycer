import { act, waitFor } from "@testing-library/react";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import type { CapturedPoolTaskSession } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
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
  const releaseRead = outgoingWorker.holdNextMainFrame((data) => {
    if (
      !isMainToWorkerFrame(data) ||
      data.frame !== "call" ||
      data.call.kind !== "chat-creations/read"
    )
      return false;
    chatReadSent = true;
    return true;
  });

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

it("keeps the mounted editor usable when a provisional pool successor loses proof during the outgoing read", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-pool-proof-loss-during-read";
  const epicId = "epic-" + name;
  const epoch = "synthetic-pool-successor";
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
      chatId: "synthetic-pending-chat",
      hostId: original.hostId,
      parentChatId: null,
      title: "",
      ownerUserId: "synthetic-user",
    });
  });
  await waitFor(() =>
    expect(original.store.getState().holdsPendingChatCreations).toBe(true),
  );

  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let candidate!: CapturedPoolTaskSession;
  act(() => {
    candidate = rig.retargetTo(POOL_HOST_ID);
  });
  const candidateWorker = workers.at(1);
  assertPoolTaskLanes(candidate, "expected candidate lanes");
  const candidateStatus = candidate.status;
  const candidateState = candidate.state;
  assertTestFixture(candidateStatus, "expected candidate status lane");
  assertTestFixture(candidateState, "expected candidate state lane");
  assertTestFixture(candidateWorker, "expected candidate worker");

  let chatReadSent = false;
  const releaseRead = outgoingWorker.holdNextMainFrame((data) => {
    if (
      !isMainToWorkerFrame(data) ||
      data.frame !== "call" ||
      data.call.kind !== "chat-creations/read"
    )
      return false;
    chatReadSent = true;
    return true;
  });

  act(() => {
    candidateStatus.onConnectionStatus("open", null, null, null);
    candidateState.onConnectionStatus("open", null, null, null);
    candidateStatus.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidateState.onSnapshot(poolStateLaneSnapshot(epoch, "Synthetic task"));
  });
  await waitFor(() => expect(chatReadSent).toBe(true));
  expect(registry.peek(epicId)).toBe(original);

  const outgoingBody = outgoing.bodyLanes.find(
    (lane) => lane.artifactId === rig.artifactId,
  );
  assertTestFixture(outgoingBody, "expected the outgoing computer body lane");
  const writerProjectionSamples = [displayedWriter(original) ?? "missing"];
  const stopObservingWriterProjection = original.store.subscribe((state) => {
    writerProjectionSamples.push(
      state.displayedWriterByArtifactId[rig.artifactId] ?? "missing",
    );
  });
  onTestFinished(stopObservingWriterProjection);
  const readOnlyDoc = new Y.Doc();
  onTestFinished(() => readOnlyDoc.destroy());
  const sourceSeed = rig.saveSourceSeed(0);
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
  await act(async () => {
    outgoingBody.callbacks.onDoc(
      readOnlyFrame,
      Y.encodeStateAsUpdate(readOnlyDoc),
    );
    await outgoingWorker.flush();
  });
  const outgoingWasReadOnlyAtProofLoss =
    original.store.getState().artifactRooms.readOnlyByArtifactId?.[
      rig.artifactId
    ] === true;

  // A higher security epoch with the same permission is an in-band proof
  // change. It must not be mistaken for a terminal loss, and the status socket
  // remains open while the controller resolves the successor.
  const retainedPermission = epicStatusSubscribeServerFrameSchemaV11.parse({
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 2,
    kind: "permissionChanged",
    permissionRole: "owner",
  });
  if (retainedPermission.kind !== "permissionChanged")
    throw new Error("expected a retained permission transition");
  expect(candidate.statusClosed).toBe(false);
  const attemptsBeforeProofLoss = sessions.length;
  await act(async () => {
    candidateStatus.onTransition(retainedPermission, true);
    await candidateWorker.flush();
  });
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  expect(displayedWriter(original)).toBe("writable");

  await waitFor(() =>
    expect(sessions.length).toBeGreaterThan(attemptsBeforeProofLoss),
  );
  expect(registry.peek(epicId)).toBe(original);
  const retryCandidate = sessions.at(-1);
  assertPoolTaskLanes(
    retryCandidate,
    "expected a recovery candidate after proof loss",
  );
  act(() => {
    retryCandidate.status.onConnectionStatus("open", null, null, null);
    retryCandidate.state.onConnectionStatus("open", null, null, null);
    retryCandidate.status.onSnapshot(
      poolStatusLaneSnapshot("synthetic-pool-retry"),
      true,
    );
    retryCandidate.state.onSnapshot(
      poolStateLaneSnapshot("synthetic-pool-retry", "Synthetic task"),
    );
  });

  await act(async () => {
    releaseRead();
    await outgoingWorker.flush();
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
  const installed = registry.peek(epicId);
  assertTestFixture(installed, "expected the retry candidate to install");
  expect(installed.hostId).toBe(POOL_HOST_ID);
  expect(installed.store.getState().holdsPendingChatCreations).toBe(true);
  expect({
    outgoingWasReadOnlyAtProofLoss,
    writerStayedWritable: writerProjectionSamples.every(
      (projection) => projection === "writable",
    ),
  }).toEqual({
    outgoingWasReadOnlyAtProofLoss: true,
    writerStayedWritable: true,
  });
});
