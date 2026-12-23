import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { BodyTarget } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { InProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RendererBodyCutRef } from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertTestFixture,
  type CapturedPoolBodyLane,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  vi.restoreAllMocks();
});

function insertAndRemovePeerItem(seed: Uint8Array, artifactId: string) {
  const peer = new Y.Doc();
  peer.clientID = 44001;
  Y.applyUpdate(peer, seed);
  const vector = Y.encodeStateVector(peer);
  const paragraph = peer
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .get(1);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("missing paragraph");
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("missing text");
  peer.transact(() => {
    text.insert(0, "x");
    text.delete(0, 1);
  });
  return { peer, vector };
}

it("delivers mixed source cuts from the real worker after regrant", async () => {
  const name = "worker-unattributed-order";
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base first", "second", "third"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
    recordMountedEditor: false,
  });
  const { artifactId } = rig;
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected outgoing computer");
  const target = source.getDisplayedBodyTarget?.(artifactId);
  assertTestFixture(target, "expected current body target");
  const seed = rig.saveSourceSeed(91);
  const session = rig.transportSpy.sessions[0];
  const worker = rig.transportSpy.workers[0];
  const lane = session.bodyLanes.find(
    (candidate) => candidate.artifactId === artifactId && !candidate.closed,
  );
  assertTestFixture(lane, "expected source body lane");
  assertTestFixture(worker, "expected source worker");

  const heldA = vi.fn();
  const releaseA = worker.holdMainFramesFrom((frame) => {
    if (typeof frame !== "object" || frame === null || !("call" in frame))
      return false;
    const call = frame.call;
    if (
      typeof call !== "object" ||
      call === null ||
      !("kind" in call) ||
      call.kind !== "body/update"
    )
      return false;
    heldA();
    return true;
  });
  rig.typeWithoutSending(edits.remove(0, "first"));
  expect(heldA).toHaveBeenCalledOnce();
  expect(lane.updates).toHaveLength(0);
  const { peer, vector } = insertAndRemovePeerItem(seed.update, artifactId);
  await act(async () => {
    lane.callbacks.onDocUpdate(
      {
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId,
        docGuid: target.docGuid,
      },
      Y.encodeStateAsUpdate(peer, vector),
    );
    await worker.flush();
  });

  act(() => {
    lane.callbacks.onDoc(
      {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId,
        docGuid: target.docGuid,
        stateVectorBase64: encodeBase64(
          Y.encodeStateVectorFromUpdate(seed.update),
        ),
        publishedSeq: 91,
      },
      seed.update,
    );
    rig.typeWithoutSending(edits.append(1, "translated"));
    releaseA();
  });
  peer.destroy();
  await rig.send();
  const installed = source.getDisplayedBodyTarget?.(artifactId);
  assertTestFixture(installed, "expected the replacement body target");
  expect(installed.docGuid).toBe(target.docGuid);
  expect(installed.attachment).not.toBe(target.attachment);
  const handoff = registerRecordingBodyEditorHandoff(
    source,
    artifactId,
    () => true,
  );
  await rig.type(edits.append(2, "native"));
  const cuts = source.readOwedBodyCuts?.(artifactId);
  assertTestFixture(cuts, "expected retained cuts");
  expect(cuts.map((cut) => cut.sequence)).toEqual([1, 2, 4]);
  expect(cuts.map((cut) => cut.attachment)).toEqual([
    target.attachment,
    target.attachment,
    installed.attachment,
  ]);
  expect(cuts.every((cut) => cut.isOwed())).toBe(true);
  rig.sameComputerAway();
  const successor = await rig.openPoolFromComputer(seed);
  expect(source.store.getState().writeSessionEnded).toBe(true);
  await successor.deliverSeed();
  await rig.send();
  await waitFor(() => expect(successor.writes()).toBeGreaterThan(0));
  expect(successor.writes()).toBe(1);
  expect(cuts.every((cut) => cut.isOwed())).toBe(true);
  await successor.acknowledgeWrites();
  await rig.send();
  await waitFor(() => expect(cuts.every((cut) => !cut.isOwed())).toBe(true));
  expect(successor.saved()).toEqual([
    "base",
    "second translated",
    "third native",
  ]);
  await successor.readerUpdates(edits.append(2, "peer"), 92);
  await rig.send();
  expect(successor.writes()).toBe(1);
  expect(successor.saved()).toEqual([
    "base",
    "second translated",
    "third native peer",
  ]);
  expect(registry.bodyCarrySources(epicId)).not.toContain(source);
  const sourceFramesAfterAck = lane.updates.length;
  await rig.send();
  expect(lane.updates).toHaveLength(sourceFramesAfterAck);
  expect(successor.writes()).toBe(1);
  handoff.unregister();
});

interface DuplicateDeletionFixture {
  readonly artifactId: string;
  readonly epicId: string;
  readonly registry: OpenEpicSessionRegistry;
  readonly rig: ReleaseRig;
  readonly source: OpenEpicStoreHandle;
  readonly target: BodyTarget;
  readonly seed: {
    readonly position: number;
    readonly update: Uint8Array;
    readonly receipt: ArtifactSeedCoverage;
  };
  readonly worker: InProcessEpicRuntimeWorker;
  readonly lane: CapturedPoolBodyLane;
}

async function openDuplicateDeletionSource(
  name: string,
): Promise<DuplicateDeletionFixture> {
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["hello old", "anchor"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
    recordMountedEditor: false,
  });
  const { artifactId } = rig;
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected outgoing computer");
  const target = source.getDisplayedBodyTarget?.(artifactId);
  assertTestFixture(target, "expected current body target");
  const seed = rig.saveSourceSeed(91);
  const session = rig.transportSpy.sessions[0];
  const worker = rig.transportSpy.workers[0];
  const lane = session.bodyLanes.find(
    (candidate) => candidate.artifactId === artifactId && !candidate.closed,
  );
  assertTestFixture(lane, "expected source body lane");
  assertTestFixture(worker, "expected source worker");
  return {
    artifactId,
    epicId,
    registry,
    rig,
    source,
    target,
    seed,
    worker,
    lane,
  };
}

async function addInvisiblePeerHistory(
  fixture: DuplicateDeletionFixture,
): Promise<void> {
  const { artifactId, target, seed, worker, lane } = fixture;
  const { peer, vector } = insertAndRemovePeerItem(seed.update, artifactId);
  try {
    await act(async () => {
      lane.callbacks.onDocUpdate(
        {
          kind: "docUpdate",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId,
          docGuid: target.docGuid,
        },
        Y.encodeStateAsUpdate(peer, vector),
      );
      await worker.flush();
    });
  } finally {
    peer.destroy();
  }
}

async function publishFork(
  fixture: DuplicateDeletionFixture,
  useFork: boolean,
): Promise<DuplicateDeletionFixture["seed"]> {
  const { artifactId, rig, target, seed, worker, lane } = fixture;
  const fork = new Y.Doc();
  fork.clientID = 44002;
  Y.applyUpdate(fork, seed.update);
  const body = fork.getXmlFragment(artifactBodyFragmentName(artifactId));
  edits.append(0, "peer")(body);
  // A line break only the peer has keeps the two versions of the paragraph
  // apart, so the person still sees the word and deletes it again.
  const first = body.get(0);
  if (!(first instanceof Y.XmlElement)) throw new Error("expected paragraph");
  first.insert(first.length, [new Y.XmlElement("hardBreak")]);
  const forkUpdate = Y.encodeStateAsUpdate(fork);
  const forkSeed = {
    position: 91,
    update: useFork ? forkUpdate : seed.update,
    receipt: useFork
      ? {
          docGuid: target.docGuid,
          snapshotBase64: encodeBase64(Y.encodeSnapshot(Y.snapshot(fork))),
        }
      : seed.receipt,
  };
  try {
    await act(async () => {
      lane.callbacks.onDoc(
        {
          kind: "doc",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId,
          docGuid: target.docGuid,
          stateVectorBase64: encodeBase64(Y.encodeStateVector(fork)),
          publishedSeq: 91,
        },
        forkUpdate,
      );
      await worker.flush();
    });
  } finally {
    fork.destroy();
  }
  await rig.send();
  return forkSeed;
}

function assertDuplicateDeletionCuts(input: {
  readonly source: OpenEpicStoreHandle;
  readonly artifactId: string;
  readonly target: BodyTarget;
  readonly regranted: BodyTarget;
  readonly prior: RendererBodyCutRef;
  readonly intervening: boolean;
}): readonly RendererBodyCutRef[] {
  const { source, artifactId, target, regranted, prior, intervening } = input;
  const cuts = source.readOwedBodyCuts?.(artifactId);
  assertTestFixture(cuts, "expected retained cuts");
  expect(cuts.map((cut) => [cut.sequence, cut.attachment])).toEqual(
    intervening
      ? [
          [1, target.attachment],
          [3, regranted.attachment],
          [4, regranted.attachment],
        ]
      : [
          [1, target.attachment],
          [3, regranted.attachment],
        ],
  );
  expect(cuts.every((cut) => cut.isOwed())).toBe(true);
  expect(cuts).toHaveLength(intervening ? 3 : 2);
  const again = cuts.at(-1);
  assertTestFixture(again, "expected deletion on forked visible peer");
  expect(again.capture()?.rawUpdate).toEqual(prior.capture()?.rawUpdate);
  if (intervening)
    expect(cuts[1]?.capture()?.rawUpdate).not.toEqual(
      prior.capture()?.rawUpdate,
    );
  return cuts;
}

async function typeInterveningMiddle(
  rig: ReleaseRig,
  intervening: boolean,
): Promise<void> {
  if (!intervening) return;
  await rig.type(edits.append(2, "middle"));
  expect(rig.snapshot().shown).toEqual([
    "hello old peer",
    "hello",
    "anchor middle",
  ]);
}

function expectedDeletionResult(
  useFork: boolean,
  intervening: boolean,
): string[] {
  const anchor = intervening ? "anchor middle" : "anchor";
  return useFork ? ["hello peer", "hello", anchor] : ["hello", anchor];
}

function expectedOutgoingDeletionDisplay(intervening: boolean): string[] {
  return ["hello peer", "hello", intervening ? "anchor middle" : "anchor"];
}

async function deliverDuplicateDeletionSuccessor(
  fixture: DuplicateDeletionFixture,
  forkSeed: DuplicateDeletionFixture["seed"],
  cuts: readonly RendererBodyCutRef[],
  expected: readonly string[],
): Promise<void> {
  const { epicId, registry, rig, source, lane } = fixture;
  rig.sameComputerAway();
  const successor = await rig.openPoolFromComputer(forkSeed);
  await successor.deliverSeed();
  await rig.send();
  expect(source.store.getState().writeSessionEnded).toBe(true);
  await waitFor(() => expect(successor.writes()).toBeGreaterThan(0));
  expect(successor.writes()).toBe(1);
  expect(cuts.every((cut) => cut.isOwed())).toBe(true);
  await successor.acknowledgeWrites();
  await rig.send();
  await waitFor(() => expect(cuts.every((cut) => !cut.isOwed())).toBe(true));
  expect(successor.saved()).toEqual(expected);
  expect(registry.bodyCarrySources(epicId)).not.toContain(source);
  const sourceFramesAfterAck = lane.updates.length;
  await rig.send();
  expect(lane.updates).toHaveLength(sourceFramesAfterAck);
  expect(successor.writes()).toBe(1);
}

it.each([
  { fork: false, intervening: false },
  { fork: false, intervening: true },
  { fork: true, intervening: false },
  { fork: true, intervening: true },
])(
  "delivers duplicate deletion from fork=%s with intervening edit",
  async ({ fork: useFork, intervening }) => {
    const name = `worker-double-attributed-deletion-${String(intervening)}`;
    const fixture = await openDuplicateDeletionSource(name);
    const { artifactId, rig, source, target, lane } = fixture;

    await addInvisiblePeerHistory(fixture);
    await rig.type(edits.remove(0, "old"));
    const prior = source.readOwedBodyCuts?.(artifactId).at(0);
    assertTestFixture(prior, "expected ordinary unacked deletion");
    expect(prior.state()).toBe("worker-owned");
    expect(lane.updates).toHaveLength(1);

    const forkSeed = await publishFork(fixture, useFork);
    expect(source.getDisplayedBodyTarget?.(artifactId)?.attachment).not.toBe(
      target.attachment,
    );
    expect(rig.snapshot().shown).toEqual(["hello old peer", "hello", "anchor"]);

    const regranted = source.getDisplayedBodyTarget?.(artifactId);
    assertTestFixture(regranted, "expected the regranted target");
    const handoff = registerRecordingBodyEditorHandoff(
      source,
      artifactId,
      () => true,
    );
    await typeInterveningMiddle(rig, intervening);
    await rig.type(edits.remove(0, "old"));
    expect(rig.snapshot().shown).toEqual(
      expectedOutgoingDeletionDisplay(intervening),
    );
    const cuts = assertDuplicateDeletionCuts({
      source,
      artifactId,
      target,
      regranted,
      prior,
      intervening,
    });
    await deliverDuplicateDeletionSuccessor(
      fixture,
      forkSeed,
      cuts,
      expectedDeletionResult(useFork, intervening),
    );
    handoff.unregister();
  },
);
