import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import * as stageModule from "@/stores/epics/open-epic/runtime/worker/stage-body-carries";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

const peerRoot = "external-body-metadata";

async function archiveTwoDeletions(name: string) {
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["already removed", "base"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
  });
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected the installed computer");
  const original = rig.saveSourceSeed(91);
  await rig.type(edits.removeParagraph(0));
  await rig.sameComputerAnswers();
  const first = source.readAcknowledgedBodyCarry?.(rig.artifactId).at(0);
  assertTestFixture(first, "expected first ACK archive");
  expect(first.publishedSeq).toBeNull();

  const current = rig.saveSourceSeed(91);
  const peer = new Y.Doc();
  onTestFinished(() => peer.destroy());
  peer.clientID = 44001;
  Y.applyUpdate(peer, current.update);
  const vector = Y.encodeStateVector(peer);
  // This reader frame adds history outside the body and canvas roots.
  // The body can still render, but replay into a different lineage cannot
  // translate an archive whose authored basis includes that root.
  peer.getMap(peerRoot).set("reader", true);
  const lane = rig.transportSpy.sessions[0]?.bodyLanes.find(
    (item) => item.artifactId === rig.artifactId && !item.closed,
  );
  const worker = rig.transportSpy.workers[0];
  assertTestFixture(lane, "expected source lane");
  assertTestFixture(worker, "expected source runtime worker");
  await act(async () => {
    lane.callbacks.onDocUpdate(
      {
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId: rig.artifactId,
        docGuid: first.source.sourceDocGuid,
      },
      Y.encodeStateAsUpdate(peer, vector),
    );
    await worker.flush();
  });
  await rig.type((fragment) => fragment.delete(0, fragment.length));
  await rig.sameComputerAnswers();
  const archive = source.readAcknowledgedBodyCarry?.(rig.artifactId);
  expect(archive).toHaveLength(2);
  expect(archive?.map((cut) => cut.publishedSeq)).toEqual([null, null]);
  const last = archive?.at(1);
  assertTestFixture(last, "expected second ACK archive");
  const authoredBasis = new Y.Doc();
  onTestFinished(() => authoredBasis.destroy());
  Y.applyUpdate(authoredBasis, first.source.localUpdate);
  expect(authoredBasis.share.has(peerRoot)).toBe(false);
  Y.applyUpdate(authoredBasis, last.source.baseUpdate);
  expect(authoredBasis.getMap(peerRoot).get("reader")).toBe(true);
  expect(source.readOwedBodyCuts?.(rig.artifactId)).toEqual([]);
  expect(source.readBodyDelivery?.(rig.artifactId)).toMatchObject({
    owed: false,
    inFlight: false,
  });

  const successor = paragraphBodyDoc(rig.artifactId, ["base"], 44002);
  const seed = { ...original, update: Y.encodeStateAsUpdate(successor) };
  onTestFinished(() => successor.destroy());
  return { rig, registry, epicId, source, seed, first, last };
}

it("retries an unplaced worker archive after partial coverage writes nothing", async () => {
  const { rig, registry, epicId, source, seed, first, last } =
    await archiveTwoDeletions("partial-worker-archive");
  rig.closeTile();
  rig.sameComputerAway();
  const stage = vi.spyOn(stageModule, "stageBodyCarries");
  const pool = await rig.openPoolFromComputer(seed);
  expect(registry.heldArtifactBody(epicId, rig.artifactId)).toBeNull();
  const destination = rig.transportSpy.workers[1]?.composedRuntime();
  assertTestFixture(destination, "expected destination worker");
  const accept = vi.spyOn(destination, "acceptArtifactBodyCarry");

  // The initial seed is the last destination frame. Drain only local work
  // after it so a reader update or ACK cannot wake another placement.
  await pool.deliverSeed();
  await rig.send();

  expect(accept).toHaveBeenCalledTimes(1);
  expect(accept.mock.calls[0]?.[0]).toMatchObject({ update: null });
  await expect(accept.mock.results[0]?.value).resolves.toBe(true);
  expect(pool.writes()).toBe(0);
  expect(pool.saved()).toEqual(["base"]);
  expect(registry.bodyCarrySources(epicId)).toContain(source);

  expect(stage.mock.results[0]?.value).toMatchObject({
    update: null,
    placedCarries: [{ acknowledged: { cutId: first.cutId } }],
    unplacedCarries: [{ acknowledged: { cutId: last.cutId } }],
  });
  expect(stage).toHaveBeenCalledTimes(2);
  expect(stage.mock.results[1]?.value).toMatchObject({
    update: null,
    placedCarries: [],
    unplacedCarries: [{ acknowledged: { cutId: last.cutId } }],
  });
  expect(registry.bodyProgressForTests(epicId, rig.artifactId)).toMatchObject({
    awaiting: "unplaced",
    placing: false,
  });
});

it("keeps a mounted carry unplaced when its archive cannot be placed", async () => {
  const { rig, registry, epicId, source, seed, first, last } =
    await archiveTwoDeletions("held-worker-archive-unplaced");
  const { artifactId } = rig;
  const stage = vi.spyOn(stageModule, "stageBodyCarries");
  const pool = await rig.openPoolFromComputer(seed);
  const held = registry.heldArtifactBody(epicId, artifactId);
  expect(held?.source).toBe(source);
  const worker = rig.transportSpy.workers[1]?.composedRuntime();
  assertTestFixture(worker, "expected the successor worker");
  const accept = vi.spyOn(worker, "acceptArtifactBodyCarry");

  await pool.deliverSeed();
  await rig.send();

  expect(stage).toHaveBeenCalledTimes(1);
  expect(stage.mock.results[0]?.value).toMatchObject({
    update: null,
    placedCarries: [{ acknowledged: { cutId: first.cutId } }],
    unplacedCarries: [{ acknowledged: { cutId: last.cutId } }],
  });
  expect(accept).not.toHaveBeenCalled();
  expect(pool.writes()).toBe(0);
  expect(pool.saved()).toEqual(["base"]);
  expect(rig.snapshot().shown).toEqual([]);
  expect(registry.heldArtifactBody(epicId, artifactId)).toBe(held);
  expect(registry.bodyCarrySources(epicId)).toContain(source);
  expect(registry.bodyProgressForTests(epicId, artifactId)).toMatchObject({
    awaiting: "unplaced",
    placing: false,
  });
});
