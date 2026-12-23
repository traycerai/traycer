import { act } from "@testing-library/react";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ArtifactBodyTakeoverSeed } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { ArtifactBodyUnavailableError } from "@/lib/epic-replica-reads";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  refuseBodyLane,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import * as runtimeModule from "@/stores/epics/open-epic/runtime/epic-replica-runtime";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

interface SeedReply {
  readonly cursor: number | null | "release";
  value: ArtifactBodyTakeoverSeed | null | undefined;
}

function observeSeedReads() {
  const createRuntime = runtimeModule.createEpicReplicaRuntime;
  const reads = new Map<runtimeModule.EpicReplicaRuntime, SeedReply[]>();
  vi.spyOn(runtimeModule, "createEpicReplicaRuntime").mockImplementation(
    (options) => {
      const runtime = createRuntime(options);
      const read = runtime.readArtifactBodyTakeoverSeed.bind(runtime);
      const replies: SeedReply[] = [];
      reads.set(runtime, replies);
      vi.spyOn(runtime, "readArtifactBodyTakeoverSeed").mockImplementation(
        (request) => {
          const result = read(request);
          const reply: SeedReply = { cursor: request.cursor, value: undefined };
          replies.push(reply);
          void result.then((seed) => {
            reply.value = seed;
          });
          return result;
        },
      );
      return runtime;
    },
  );
  return reads;
}

async function openHeldSeedSuccessor(name: string) {
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
  });
  const { artifactId } = rig;
  const seed = rig.saveSourceSeed(91);
  rig.sameComputerAway();
  rig.typeWithoutSending(edits.append(0, "held"));
  await rig.send();
  const pool = await rig.openPoolFromComputer(seed);
  expect(registry.heldArtifactBody(epicId, artifactId)).not.toBeNull();
  const winner = registry.peek(epicId);
  assertTestFixture(winner, "expected the installed successor");
  const session = rig.transportSpy.sessions[1];
  assertTestFixture(session, "expected the successor session");
  const lanes = () =>
    session.bodyLanes.filter((lane) => lane.artifactId === artifactId);
  return { rig, pool, winner, lanes, artifactId, seed };
}

it("settles successor seed reads at each terminal refusal and after the retry closes", async () => {
  const reads = observeSeedReads();
  const { rig, pool, lanes, artifactId } = await openHeldSeedSuccessor(
    "terminal-successor-seed-read",
  );
  const worker = rig.transportSpy.workers[1]?.composedRuntime();
  assertTestFixture(worker, "expected the successor worker");
  const replies = reads.get(worker);
  assertTestFixture(replies, "expected the worker's seed reads");
  const first = lanes().at(0);
  assertTestFixture(first, "expected the initial body lane");
  expect(replies).toEqual([{ cursor: null, value: undefined }]);

  refuseBodyLane(first);
  await rig.send();
  expect(lanes()).toHaveLength(2);
  expect(first.closed).toBe(true);
  const retryLane = lanes().at(1);
  assertTestFixture(retryLane, "expected the retry body lane");
  expect(retryLane.closed).toBe(false);
  expect(replies).toEqual([{ cursor: null, value: null }]);

  // The initial read came through the real registry and bridge. Ask the same
  // worker for one more seed while its retry lane is awaiting a seed.
  void worker.readArtifactBodyTakeoverSeed({ artifactId, cursor: null });
  await rig.send();
  expect(replies).toEqual([
    { cursor: null, value: null },
    { cursor: null, value: undefined },
  ]);

  refuseBodyLane(retryLane);
  await rig.send();
  expect(retryLane.closed).toBe(true);
  expect(replies).toEqual([
    { cursor: null, value: null },
    { cursor: null, value: null },
  ]);

  void worker.readArtifactBodyTakeoverSeed({ artifactId, cursor: null });
  await rig.send();
  expect(replies).toEqual([
    { cursor: null, value: null },
    { cursor: null, value: null },
    { cursor: null, value: null },
  ]);
  expect(lanes()).toHaveLength(2);
  expect(pool.writes()).toBe(0);
});

it("rejects a resident lease when both seed lanes end before providing a body", async () => {
  const { rig, winner, lanes, artifactId } = await openHeldSeedSuccessor(
    "terminal-successor-residency",
  );
  const lease = winner.store
    .getState()
    .acquireResidentArtifactBodyLease(artifactId, "immediate");
  onTestFinished(() => lease.release());
  const settlements: unknown[] = [];
  void lease.resident.then(
    () => settlements.push("resident"),
    (cause: unknown) => settlements.push(cause),
  );
  await rig.send();
  expect(settlements).toEqual([]);

  const first = lanes().at(0);
  assertTestFixture(first, "expected the initial body lane");
  refuseBodyLane(first);
  await rig.send();
  const retry = lanes().at(1);
  assertTestFixture(retry, "expected the body retry while demand is held");
  expect(retry.closed).toBe(false);

  refuseBodyLane(retry);
  await rig.send();

  expect(settlements).toEqual([expect.any(ArtifactBodyUnavailableError)]);
  await expect(lease.resident).rejects.toMatchObject({ artifactId });
  expect(lanes()).toHaveLength(2);
  expect(retry.closed).toBe(true);
});

it("lets a fresh resident reader obtain the seed from a live retry lane", async () => {
  const { rig, winner, lanes, artifactId, seed } = await openHeldSeedSuccessor(
    "retry-successor-residency",
  );
  const first = lanes().at(0);
  assertTestFixture(first, "expected the initial body lane");
  refuseBodyLane(first);
  await rig.send();
  const retry = lanes().at(1);
  assertTestFixture(retry, "expected the live retry lane");
  expect(retry.closed).toBe(false);

  const lease = winner.store
    .getState()
    .acquireResidentArtifactBodyLease(artifactId, "immediate");
  onTestFinished(() => lease.release());
  const settlements: unknown[] = [];
  void lease.resident.then(
    () => settlements.push("resident"),
    (cause: unknown) => settlements.push(cause),
  );
  await rig.send();
  expect(settlements).toEqual([]);

  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  Y.applyUpdate(doc, seed.update);
  act(() =>
    retry.callbacks.onDoc(
      {
        kind: "doc",
        hasBinaryPayload: true,
        artifactId,
        authorityEpoch: retry.authorityEpoch,
        docGuid: "retry-seed",
        stateVectorBase64: encodeDocStateVectorBase64(doc),
        publishedSeq: seed.position,
        seedCoverage: seed.receipt,
      },
      seed.update,
    ),
  );
  await rig.send();
  expect(settlements).toEqual(["resident"]);
  expect(
    winner.store.getState().getArtifactFragment(artifactId),
  ).not.toBeNull();
  expect(lanes()).toHaveLength(2);
});
