import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { RuntimeWorkerCallRequest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import type { EpicReplicaRuntime } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

function observeCarryWrites(runtime: EpicReplicaRuntime) {
  const writes: {
    readonly request: RuntimeWorkerCallRequest<"body/accept-carry">;
    result: boolean | undefined;
  }[] = [];
  const accept = runtime.acceptArtifactBodyCarry.bind(runtime);
  vi.spyOn(runtime, "acceptArtifactBodyCarry").mockImplementation(
    (request, current) => {
      const result = accept(request, current);
      if (
        request.update !== null &&
        (request.admission === "commit" ||
          request.admission === "coverage" ||
          request.admission === undefined)
      ) {
        const write: (typeof writes)[number] = { request, result: undefined };
        writes.push(write);
        void result.then((covered) => {
          write.result = covered;
        });
      }
      return result;
    },
  );
  return writes;
}

function expectWorkerRetainsOffer(
  runtime: EpicReplicaRuntime,
  artifactId: string,
  update: Uint8Array,
): void {
  const retained = new Y.Doc();
  onTestFinished(() => retained.destroy());
  const replica = runtime.encodeArtifactBodyColdState(artifactId);
  assertTestFixture(
    replica,
    "expected the successor worker's retained replica",
  );
  expect(replica.workerOwesBodyWork).toBe(true);
  Y.applyUpdate(retained, replica.update);
  expect(Y.snapshotContainsUpdate(Y.snapshot(retained), update)).toBe(true);
}

it.each([true, false])(
  "ends the parked carry on a new same-GUID generation (read-only=%s)",
  async (readOnly) => {
    const name = readOnly
      ? "carry-commit-read-only-reseed"
      : "carry-commit-writable-reseed";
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
    const worker = rig.transportSpy.workers.at(1);
    const runtime = worker?.composedRuntime();
    const lane = rig.transportSpy.sessions[1]?.bodyLanes.find(
      (entry) => entry.artifactId === artifactId && !entry.closed,
    );
    const winner = registry.peek(epicId);
    assertTestFixture(worker, "expected the pool worker");
    assertTestFixture(runtime, "expected the pool runtime");
    assertTestFixture(lane, "expected the pool body lane");
    assertTestFixture(winner, "expected the pool winner");
    const carryWrites = observeCarryWrites(runtime);

    await pool.deliverSeed();
    await rig.send();

    expect(lane.updates).toHaveLength(1);
    const offered = lane.updates[0];
    expect(carryWrites).toHaveLength(1);
    const initial = carryWrites[0];
    const readRooms = () => winner.store.getState().artifactRooms;
    const oldGeneration = readRooms().bodyGenerationByArtifactId?.[artifactId];
    assertTestFixture(oldGeneration, "expected the first pool generation");
    expect(initial.request).toMatchObject({
      admission: "commit",
      docGuid: offered.docGuid,
      generation: oldGeneration,
    });
    assertTestFixture(initial.request.update, "expected committed carry bytes");
    expect([...initial.request.update]).toEqual([...offered.update]);
    expect(pool.saved()).toEqual(["base"]);
    expect(rig.snapshot().unsynced).toBe(true);

    const stateVectorBase64 = encodeBase64(
      Y.encodeStateVectorFromUpdate(seed.update),
    );
    const deliverReseed = async (readOnly: boolean) => {
      await act(async () => {
        lane.callbacks.onDoc(
          {
            kind: "doc",
            hasBinaryPayload: true,
            authorityEpoch: lane.authorityEpoch,
            artifactId,
            docGuid: offered.docGuid,
            stateVectorBase64,
            publishedSeq: seed.position,
            ...(readOnly ? { readOnly: true } : {}),
          },
          seed.update,
        );
        await worker.flush();
      });
      await rig.send();
    };

    expect(initial.result).toBeUndefined();
    await deliverReseed(readOnly);

    expect(readRooms().docGuidByArtifactId?.[artifactId]).toBe(offered.docGuid);
    expect(
      readRooms().bodyGenerationByArtifactId?.[artifactId],
    ).toBeGreaterThan(oldGeneration);
    expect(readRooms().readOnlyByArtifactId?.[artifactId]).toBe(
      readOnly ? true : undefined,
    );
    expect(initial.result).toBe(false);
    expectWorkerRetainsOffer(runtime, artifactId, offered.update);

    if (readOnly) {
      expect(carryWrites).toHaveLength(1);
      expect(lane.updates).toHaveLength(1);
      expect(rig.snapshot().unsynced).toBe(true);
      await deliverReseed(false);
      expectWorkerRetainsOffer(runtime, artifactId, offered.update);
    }
    const generation = readRooms().bodyGenerationByArtifactId?.[artifactId];
    assertTestFixture(generation, "expected the writable generation");
    expect(carryWrites).toHaveLength(2);
    const retry = carryWrites[1];
    expect(retry.request).toMatchObject({
      docGuid: offered.docGuid,
      generation,
    });
    expect(retry.result).toBeUndefined();
    expect(lane.updates).toHaveLength(1);

    await pool.acknowledgeWrites();
    await rig.send();

    expect(initial.result).toBe(false);
    expect(retry.result).toBe(true);
    expect(pool.saved()).toEqual(["base held"]);
    expect(registry.bodyProgressForTests(epicId, artifactId)).toBeNull();
    expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    expect(registry.bodyCarrySources(epicId)).toEqual([]);
    expect(rig.snapshot().unsynced).toBe(true);

    expect(lane.updates).toHaveLength(2);
    const reconciliation = lane.updates[1];
    expect(reconciliation.docGuid).toBe(offered.docGuid);
    expect(Y.parseUpdateMeta(reconciliation.update)).toEqual(
      Y.parseUpdateMeta(offered.update),
    );
    const authority = new Y.Doc();
    onTestFinished(() => authority.destroy());
    Y.applyUpdate(authority, seed.update);
    Y.applyUpdate(authority, offered.update);
    const afterOffer = Y.snapshot(authority);
    Y.applyUpdate(authority, reconciliation.update);
    expect(Y.equalSnapshots(Y.snapshot(authority), afterOffer)).toBe(true);
    await pool.acknowledgeWrites();
    await rig.send();

    expect(lane.updates).toHaveLength(2);
    expect(readRooms().bodyGenerationByArtifactId?.[artifactId]).toBe(
      generation,
    );
    expect(pool.saved()).toEqual(["base held"]);
    expect(rig.snapshot()).toMatchObject({
      shown: ["base held"],
      unsynced: false,
    });
  },
);
