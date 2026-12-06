import { act, waitFor } from "@testing-library/react";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { expect, it, onTestFinished } from "vitest";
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
