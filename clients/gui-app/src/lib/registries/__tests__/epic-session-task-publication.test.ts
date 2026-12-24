import { act } from "@testing-library/react";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV20 } from "@traycer/protocol/host/epic/state-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { setTestArtifactIndexLane } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

it("keeps a mounted unacknowledged edit while publication selects the paged pair", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "task-publication";
  const epicId = "epic-" + name;
  const tabId = "tab-" + name;
  const publishedEpoch = name + "-published";
  const index = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  index.changeAuthorityEpoch(publishedEpoch);
  setTestArtifactIndexLane({
    serves: (_client, state) =>
      state?.artifactRecordMode?.pair === "state2Index1" ? true : null,
    streamClientFor: () => index,
  });
  onTestFinished(() => setTestArtifactIndexLane(null));
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Local document"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  index.upsert([entryOf(rig.artifactId, { title: "Local document" })]);
  const registry = __getOpenEpicRegistryForTests();
  const controller = getEpicSessionController();
  const current = () => controller.readTabSnapshot(epicId, tabId);
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected the unpublished task");
  const { sessions, workers } = rig.transportSpy;
  const original = sessions.at(0);
  const firstWorker = workers.at(0);
  assertPoolTaskLanes(original, "expected the unpublished task lanes");
  assertTestFixture(firstWorker, "expected the unpublished task worker");
  const before = await rig.transportSpy.waitForBodyLane(
    0,
    rig.artifactId,
    undefined,
  );

  await act(async () => {
    original.status.onPairSupport?.(true);
    original.state.onNegotiatedMajor?.(1);
    original.status.onSnapshot(
      {
        ...poolStatusLaneSnapshot(before.authorityEpoch),
        artifactPair: "state1",
      },
      true,
    );
    await firstWorker.flush();
  });
  expect(source.store.getState().artifactRecordMode).toMatchObject({
    pair: "state1",
    authorityEpoch: before.authorityEpoch,
  });
  expect(current().artifactIndexSession).toBeNull();
  expect(source.mountedBodyIds?.()).toContain(rig.artifactId);

  const hostSeed = rig.saveSourceSeed(1);
  const expectedText = ["Local document pending"];
  rig.typeWithoutSending(edits.append(0, "pending"));
  await rig.send();
  expect(before.updates).toHaveLength(1);
  expect(rig.saveSourceSeed(1)).toEqual(hostSeed);
  expect(rig.snapshot()).toMatchObject({
    shown: expectedText,
    unsynced: true,
  });

  const bodyDuringPublication: Array<string | null> = [];
  const readMountedBody = () => {
    const shown =
      registry.heldArtifactBody(epicId, rig.artifactId)?.source ??
      registry.peek(epicId);
    bodyDuringPublication.push(
      shown?.store.getState().getArtifactFragment(rig.artifactId)?.toJSON() ??
        null,
    );
  };
  const stopObserving = registry.subscribe(readMountedBody);
  onTestFinished(stopObserving);

  await act(async () => {
    original.status.onSnapshot(
      {
        ...poolStatusLaneSnapshot(publishedEpoch),
        artifactPair: "state2Index1",
      },
      true,
    );
    await firstWorker.flush();
  });
  const successor = await rig.transportSpy.waitForSession(1);
  const secondWorker = workers.at(1);
  assertPoolTaskLanes(successor, "expected the published task lanes");
  assertTestFixture(secondWorker, "expected the published task worker");

  const v2 = epicStateSubscribeServerFrameSchemaV20.parse(
    poolStateLaneSnapshot(publishedEpoch, "Published task"),
  );
  const indexReady = Promise.withResolvers<void>();
  const stopWaitingForIndex = controller.subscribe(() => {
    if (current().artifactIndexSession !== null) indexReady.resolve();
  });
  onTestFinished(stopWaitingForIndex);
  await act(async () => {
    successor.status.onConnectionStatus("open", null, null, null);
    successor.status.onPairSupport?.(true);
    successor.status.onSnapshot(
      {
        ...poolStatusLaneSnapshot(publishedEpoch),
        artifactPair: "state2Index1",
      },
      true,
    );
    successor.state.onNegotiatedMajor?.(2);
    successor.state.onConnectionStatus("open", null, null, null);
    successor.state.onV2Frame?.(v2);
    await secondWorker.flush();
  });
  await indexReady.promise;
  stopWaitingForIndex();
  expect(index.sessions).toHaveLength(1);
  expect(current().handle?.store.getState().artifactRecordMode).toMatchObject({
    pair: "state2Index1",
    authorityEpoch: publishedEpoch,
  });
  expect(registry.heldArtifactBody(epicId, rig.artifactId)?.source).toBe(
    source,
  );
  expect(rig.snapshot().shown).toEqual(expectedText);

  const next = await rig.transportSpy.waitForBodyLane(
    1,
    rig.artifactId,
    undefined,
  );
  const seed = new Y.Doc();
  onTestFinished(() => seed.destroy());
  Y.applyUpdate(seed, hostSeed.update);
  const doc = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: publishedEpoch,
    artifactId: rig.artifactId,
    docGuid: hostSeed.receipt.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(seed),
  });
  if (doc.kind !== "doc") throw new Error("expected body seed");
  await act(async () => {
    next.callbacks.onConnectionStatus("open", null, null, null);
    next.callbacks.onDoc(doc, hostSeed.update);
    await secondWorker.flush();
  });

  expect(rig.snapshot()).toMatchObject({ shown: expectedText, unsynced: true });
  expect(next.updates).toHaveLength(1);
  expect(registry.heldArtifactBody(epicId, rig.artifactId)).toBeNull();
  const expectedBody = `<paragraph>${expectedText[0]}</paragraph>`;
  expect(new Set(bodyDuringPublication)).toEqual(new Set([expectedBody]));
  stopObserving();

  Y.applyUpdate(seed, next.updates[0].update);
  expect(
    seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)).toJSON(),
  ).toBe(expectedBody);
  const ack = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch: publishedEpoch,
    artifactId: rig.artifactId,
    docGuid: hostSeed.receipt.docGuid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(seed),
  });
  if (ack.kind !== "docAck") throw new Error("expected body acknowledgement");
  await act(async () => {
    next.callbacks.onDocAck(ack);
    await secondWorker.flush();
  });
  expect(rig.snapshot()).toMatchObject({
    shown: expectedText,
    unsynced: false,
  });
});
