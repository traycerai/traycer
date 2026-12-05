import { act } from "@testing-library/react";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { expect, it, onTestFinished } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStateLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

it("keeps the mounted canvas available through a same-authority records reseed", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-same-authority-reseed";
  const epicId = "epic-" + name;
  const epoch = name + "-first-epoch";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Synthetic document"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(epicId);
  assertTestFixture(original, "expected the mounted source");
  const state = () => original.store.getState();
  expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
  expect(state().snapshotLoaded).toBe(true);
  expect(state().artifacts.byId[rig.artifactId]).toBeDefined();
  const body = state().getArtifactFragment(rig.artifactId);
  assertTestFixture(body?.doc, "expected the live body");

  const { sessions, workers } = rig.transportSpy;
  const transport = sessions.at(0);
  const worker = workers.at(0);
  assertPoolTaskLanes(transport, "expected the first transport");
  assertTestFixture(worker, "expected the first worker");
  const reseed = epicStateSubscribeServerFrameSchemaV11.parse({
    ...poolStateLaneSnapshot(epoch, "Synthetic task"),
    basis: "resumeTooOld",
    position: 1,
    artifactRecords: [
      {
        kind: "spec",
        id: rig.artifactId,
        folderName: rig.artifactId + "-folder",
        title: "Synthetic artifact",
        createdAt: 1000,
        updatedAt: 1000,
        createdManually: true,
        parentId: null,
        revision: 1,
      },
    ],
  });
  if (reseed.kind !== "snapshot") throw new Error("expected snapshot");
  const observed: Array<{ loaded: boolean; row: boolean }> = [];
  const unsubscribe = original.store.subscribe((next, previous) => {
    const row = Object.hasOwn(next.artifacts.byId, rig.artifactId);
    if (
      next.snapshotLoaded !== previous.snapshotLoaded ||
      row !== Object.hasOwn(previous.artifacts.byId, rig.artifactId)
    )
      observed.push({ loaded: next.snapshotLoaded, row });
  });
  onTestFinished(unsubscribe);
  act(() => {
    transport.state.onConnectionStatus("reconnecting", null, null, null);
    transport.state.onConnectionStatus("open", null, null, null);
    transport.state.onSnapshot(reseed);
  });
  await act(async () => worker.flush());

  expect(registry.peek(epicId)).toBe(original);
  expect(registry.heldArtifactBody(epicId, rig.artifactId)).toBeNull();
  expect(state().getArtifactFragment(rig.artifactId)).toBe(body);
  expect(state().snapshotLoaded).toBe(true);
  expect(state().artifacts.byId[rig.artifactId]).toBeDefined();
  expect(observed).not.toContainEqual({ loaded: false, row: false });
});
