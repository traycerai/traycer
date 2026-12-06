import { act, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

async function openIncumbent(name: string) {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const rig = await openReleaseRig({
    name,
    paragraphs: ["Alpha"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const { artifactId, transportSpy } = rig;
  const handle = __getOpenEpicRegistryForTests().peek("epic-" + name);
  assertTestFixture(handle, "expected original handle");
  const target = handle.getBodyTarget?.(artifactId);
  assertTestFixture(target, "expected original body target");
  const originalFragment = handle.store
    .getState()
    .getArtifactFragment(artifactId);
  assertTestFixture(originalFragment, "expected original body fragment");
  const sourceDoc = originalFragment.doc;
  assertTestFixture(sourceDoc, "expected a mounted source document");
  const originalBlock = originalFragment.get(0);
  const originalId = Y.createRelativePositionFromTypeIndex(
    originalBlock,
    0,
    -1,
  ).type;
  assertTestFixture(originalId, "expected original paragraph identity");
  const original = transportSpy.sessions[0];
  const worker = transportSpy.workers[0];
  assertPoolTaskLanes(original, "expected original computer");
  assertTestFixture(worker, "expected original worker");
  const lane = original.bodyLanes.find(
    (candidate) => candidate.artifactId === artifactId && !candidate.closed,
  );
  assertTestFixture(lane, "expected original lane");
  return {
    artifactId,
    rig,
    handle,
    target,
    sourceDoc,
    originalId,
    worker,
    lane,
  };
}

it("places an offline edit into a same-GUID full seed with independent history and keeps custody until ACK", async () => {
  const { artifactId, rig, handle, target, originalId, worker, lane } =
    await openIncumbent("synthetic-independent-same-guid");
  rig.sameComputerAway();
  await rig.type(edits.append(0, "local"));
  const owed = handle.readOwedBodyCuts?.(artifactId).at(0);
  assertTestFixture(owed, "expected owed offline edit");
  expect(owed.isOwed()).toBe(true);

  const server = paragraphBodyDoc(artifactId, ["Alpha peer"], 93919);
  onTestFinished(() => server.destroy());
  const body = server.getXmlFragment(artifactBodyFragmentName(artifactId));
  const seed = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: lane.authorityEpoch,
    artifactId,
    docGuid: target.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (seed.kind !== "doc") throw new Error("Expected doc");
  act(() => {
    lane.callbacks.onConnectionStatus("open", null, null, null);
    lane.callbacks.onDoc(seed, Y.encodeStateAsUpdate(server));
  });
  await act(async () => worker.flush());

  await waitFor(() => expect(lane.updates.length).toBeGreaterThan(0));
  expect(lane.updates).toHaveLength(1);
  expect(owed.isOwed()).toBe(true);
  expect(rig.snapshot().shown).toEqual(["Alpha peer", "Alpha local"]);
  const outgoing = lane.updates[0].update;
  const decoded = Y.decodeUpdate(outgoing);
  expect(
    decoded.structs.every(({ id }) => id.client !== originalId.client),
  ).toBe(true);
  expect(decoded.ds.clients.has(originalId.client)).toBe(false);

  Y.applyUpdate(server, outgoing);
  expect(paragraphTexts(body)).toEqual(["Alpha peer", "Alpha local"]);
  expect(Y.snapshot(server).sv.get(originalId.client)).toBeUndefined();

  const ack = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    artifactId,
    docGuid: target.docGuid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (ack.kind !== "docAck") throw new Error("Expected ack");
  act(() => lane.callbacks.onDocAck(ack));
  await act(async () => worker.flush());
  await waitFor(() => expect(owed.isOwed()).toBe(false));
  expect(lane.updates).toHaveLength(1);
  expect(rig.snapshot().shown).toEqual(["Alpha peer", "Alpha local"]);
  expect(paragraphTexts(body)).toEqual(["Alpha peer", "Alpha local"]);
});

it("places a tail on same-GUID rollback when its intervening peer dependency is absent", async () => {
  const {
    artifactId,
    rig,
    handle,
    target,
    sourceDoc,
    originalId,
    worker,
    lane,
  } = await openIncumbent("synthetic-later-edit-basis");
  const base = Y.encodeStateAsUpdate(sourceDoc);
  const peer = new Y.Doc();
  peer.clientID = 93919;
  onTestFinished(() => peer.destroy());
  Y.applyUpdate(peer, base);
  const peerVector = Y.encodeStateVector(peer);
  const peerBody = peer.getXmlFragment(artifactBodyFragmentName(artifactId));
  edits.insertParagraph(1, "Notes from peer")(peerBody);
  edits.insertParagraph(2, "Peer-only paragraph")(peerBody);

  await rig.type(edits.append(0, "earlier"));
  await waitFor(() => expect(lane.updates).toHaveLength(1));
  const first = lane.updates[0].update.slice();
  const peerFrame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docUpdate",
    hasBinaryPayload: true,
    authorityEpoch: lane.authorityEpoch,
    artifactId,
    docGuid: target.docGuid,
  });
  if (peerFrame.kind !== "docUpdate") throw new Error("expected peer update");
  await act(async () => {
    lane.callbacks.onDocUpdate(
      peerFrame,
      Y.encodeStateAsUpdate(peer, peerVector),
    );
    await worker.flush();
  });
  await waitFor(() =>
    expect(rig.snapshot().shown).toEqual([
      "Alpha earlier",
      "Notes from peer",
      "Peer-only paragraph",
    ]),
  );
  await rig.type(edits.append(1, "mine"));
  await rig.sameComputerAnswers();
  const owed = handle.readOwedBodyCuts?.(artifactId).at(-1);
  assertTestFixture(owed, "expected the tail cut");
  expect(owed.isOwed()).toBe(true);

  rig.sameComputerAway();
  const server = new Y.Doc();
  server.clientID = 93920;
  onTestFinished(() => server.destroy());
  Y.applyUpdate(server, base);
  Y.applyUpdate(server, first);
  expect(Y.snapshot(server).sv.get(originalId.client)).toBeDefined();
  expect(Y.snapshot(server).sv.get(peer.clientID)).toBeUndefined();
  const body = server.getXmlFragment(artifactBodyFragmentName(artifactId));
  edits.append(0, "successor")(body);
  const writesBeforeReturn = lane.updates.length;
  const seed = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: lane.authorityEpoch,
    artifactId,
    docGuid: target.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (seed.kind !== "doc") throw new Error("expected return seed");
  await act(async () => {
    lane.callbacks.onConnectionStatus("open", null, null, null);
    lane.callbacks.onDoc(seed, Y.encodeStateAsUpdate(server));
    await worker.flush();
  });
  await waitFor(() =>
    expect(lane.updates.length).toBeGreaterThan(writesBeforeReturn),
  );
  const outgoing = lane.updates[writesBeforeReturn].update;
  Y.applyUpdate(server, outgoing);
  expect(paragraphTexts(body)).toEqual([
    "Alpha earlier successor",
    "Notes from peer mine",
  ]);
  expect(Y.snapshot(server).sv.get(peer.clientID)).toBeUndefined();
  expect(owed.isOwed()).toBe(true);
  const ack = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    artifactId,
    docGuid: target.docGuid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (ack.kind !== "docAck") throw new Error("expected acknowledgement");
  await act(async () => {
    lane.callbacks.onDocAck(ack);
    await worker.flush();
  });
  await waitFor(() => expect(owed.isOwed()).toBe(false));
  expect(rig.snapshot().shown).toEqual(paragraphTexts(body));
  expect(lane.updates).toHaveLength(writesBeforeReturn + 1);
});
