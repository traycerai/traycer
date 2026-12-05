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

it("places an offline edit into a same-GUID full seed with independent history and keeps custody until ACK", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "synthetic-independent-same-guid";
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
