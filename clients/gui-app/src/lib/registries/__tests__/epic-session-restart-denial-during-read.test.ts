import { act, waitFor } from "@testing-library/react";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { expect, it, onTestFinished, vi } from "vitest";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { deliverTestLegacyEpicSnapshot } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { CapturedPoolTaskSession } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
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
  const sessionsBeforeProofLoss = sessions.length;
  expect(candidate.statusClosed).toBe(false);
  act(() => candidateStatus.onTransition(retainedPermission, true));
  expect(registry.peek(epicId)).toBe(original);
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  expect(displayedWriter(original)).toBe("writable");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1);
  });
  await waitFor(() =>
    expect(sessions.length).toBeGreaterThan(sessionsBeforeProofLoss),
  );
  expect(registry.peek(epicId)).toBe(original);
  const retryCandidate = sessions.at(-1);
  assertPoolTaskLanes(
    retryCandidate,
    "expected a post-deadline recovery candidate",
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
});

it("keeps the mounted editor and Retry path when a same-computer restart falls back to legacy", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-legacy-restart-with-mounted-editor";
  const epicId = "epic-" + name;
  const tabId = "tab-" + name;
  const epoch = "synthetic-legacy-candidate";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Synthetic paragraph"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(epicId);
  assertTestFixture(original, "expected the mounted source");
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  const displayedWriter = () =>
    original.store.getState().displayedWriterByArtifactId[rig.artifactId];
  expect(displayedWriter()).toBe("writable");

  const { sessions, workers, legacyStreams } = rig.transportSpy;
  const outgoing = sessions.at(0);
  const outgoingWorker = workers.at(0);
  assertPoolTaskLanes(outgoing, "expected outgoing lanes");
  assertTestFixture(outgoingWorker, "expected outgoing worker");
  act(() => {
    beginPendingChatCreation(epicId, {
      chatId: "synthetic-legacy-pending-chat",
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  act(() => outgoing.status.onSnapshot(poolStatusLaneSnapshot(epoch), true));
  await waitFor(() => expect(sessions).toHaveLength(2));
  const candidate = sessions.at(1);
  const candidateWorker = workers.at(1);
  assertPoolTaskLanes(candidate, "expected same-computer candidate lanes");
  assertTestFixture(candidateWorker, "expected candidate worker");
  let installedLegacyArm = false;
  const target = candidateWorker.createWorker();
  target.addEventListener("message", ({ data }: BridgeMessageEventLike) => {
    if (
      isWorkerToMainFrame(data) &&
      data.frame === "event" &&
      data.event.kind === "projection" &&
      typeof data.event.value === "object" &&
      data.event.value !== null &&
      Reflect.get(data.event.value, "installedArm") === "legacy"
    )
      installedLegacyArm = true;
  });
  act(() => {
    candidate.status.onConnectionStatus("open", null, null, null);
    candidate.state.onConnectionStatus("open", null, null, null);
    candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidate.state.onSnapshot(poolStateLaneSnapshot(epoch, "Synthetic task"));
  });
  await waitFor(() => expect(chatReadSent).toBe(true));
  candidate.state.onConnectionStatus(
    "closed",
    {
      kind: "fatalError",
      details: {
        code: "INCOMPATIBLE",
        reason: "Host does not implement epic.state.subscribe",
        incompatibleMethods: [
          {
            method: "epic.state.subscribe",
            clientCanonical: { major: 1, minor: 1 },
            hostCanonical: null,
            blocking: "host-missing-method",
          },
        ],
        upgradeGuidance: null,
        retryable: false,
      },
      signInVerdict: null,
    },
    null,
    null,
  );
  await waitFor(() => expect(legacyStreams).toHaveLength(1));
  const legacyStream = legacyStreams.at(0);
  assertTestFixture(legacyStream, "expected legacy fallback stream");
  deliverTestLegacyEpicSnapshot(legacyStream, "legacy-restart-room");
  await act(async () => candidateWorker.flush());
  await waitFor(() => expect(installedLegacyArm).toBe(true));
  expect(registry.peek(epicId)).toBe(original);
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  expect(displayedWriter()).toBe("writable");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1);
  });
  expect(controller.readTabSnapshot(epicId, tabId).presentation).toMatchObject({
    kind: "failed",
    successorPending: true,
  });
  expect(registry.peek(epicId)).toBe(original);
  expect(displayedWriter()).toBe("writable");
  act(() => controller.retry(epicId));
  expect(sessions.length).toBeGreaterThan(2);
  expect(registry.peek(epicId)).toBe(original);
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  releaseRead();
});
