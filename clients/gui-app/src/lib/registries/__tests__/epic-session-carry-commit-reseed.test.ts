import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { RuntimeWorkerCallRequest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import type { EpicReplicaRuntime } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

function observeCommits(runtime: EpicReplicaRuntime) {
  const commits: {
    readonly request: RuntimeWorkerCallRequest<"body/accept-carry">;
    readonly settlements: boolean[];
  }[] = [];
  const accept = runtime.acceptArtifactBodyCarry.bind(runtime);
  vi.spyOn(runtime, "acceptArtifactBodyCarry").mockImplementation(
    (request, current) => {
      const result = accept(request, current);
      if (request.admission === "commit") {
        const settlements: boolean[] = [];
        commits.push({ request, settlements });
        void result.then((covered) => settlements.push(covered));
      }
      return result;
    },
  );
  return commits;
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
    const commits = observeCommits(runtime);

    await pool.deliverSeed();
    await rig.send();

    expect(lane.updates).toHaveLength(1);
    const offered = lane.updates[0];
    expect(commits).toHaveLength(1);
    const { request, settlements } = commits[0];
    const readRooms = () => winner.store.getState().artifactRooms;
    const oldGeneration = readRooms().bodyGenerationByArtifactId?.[artifactId];
    assertTestFixture(oldGeneration, "expected the first pool generation");
    expect(request).toMatchObject({
      docGuid: offered.docGuid,
      generation: oldGeneration,
    });
    assertTestFixture(request.update, "expected committed carry bytes");
    expect([...request.update]).toEqual([...offered.update]);
    expect(pool.saved()).toEqual(["base"]);
    expect(rig.snapshot().unsynced).toBe(true);

    const authority = new Y.Doc();
    onTestFinished(() => authority.destroy());
    Y.applyUpdate(authority, seed.update);
    const deliverReseed = async (readOnly: boolean) => {
      await act(async () => {
        lane.callbacks.onDoc(
          {
            kind: "doc",
            hasBinaryPayload: true,
            authorityEpoch: lane.authorityEpoch,
            artifactId,
            docGuid: offered.docGuid,
            stateVectorBase64: encodeDocStateVectorBase64(authority),
            publishedSeq: seed.position,
            ...(readOnly ? { readOnly: true } : {}),
          },
          seed.update,
        );
        await worker.flush();
      });
      await rig.send();
    };

    await rig.send();
    expect(settlements).toEqual([]);
    await deliverReseed(readOnly);

    expect(readRooms().docGuidByArtifactId?.[artifactId]).toBe(offered.docGuid);
    expect(
      readRooms().bodyGenerationByArtifactId?.[artifactId],
    ).toBeGreaterThan(oldGeneration);
    expect(readRooms().readOnlyByArtifactId?.[artifactId]).toBe(
      readOnly ? true : undefined,
    );
    expect(settlements).toEqual([false]);
    expectWorkerRetainsOffer(runtime, artifactId, offered.update);

    if (readOnly) {
      expect(lane.updates).toHaveLength(1);
      expect(rig.snapshot().unsynced).toBe(true);
      await deliverReseed(false);
      expectWorkerRetainsOffer(runtime, artifactId, offered.update);
    }
    const generation = readRooms().bodyGenerationByArtifactId?.[artifactId];
    const binding = winner.getBodyWriteBinding?.();
    const target = winner.getBodyTarget?.(artifactId);
    assertTestFixture(generation, "expected the writable generation");
    assertTestFixture(binding, "expected the winner's binding");
    assertTestFixture(target, "expected the renewed writable target");

    // The server can still acknowledge the earlier offer on this same lane.
    // A new waiter for those bytes belongs to the current generation.
    const current = runtime.acceptArtifactBodyCarry(
      {
        artifactId,
        docGuid: offered.docGuid,
        generation,
        binding,
        target,
        update: offered.update,
        seedSnapshot: Y.encodeSnapshot(Y.snapshot(authority)),
      },
      () => winner.getBodyTarget?.(artifactId) === target,
    );
    void current.then((covered) => settlements.push(covered));
    await rig.send();
    expect(settlements).toEqual([false]);
    Y.applyUpdate(authority, offered.update);
    expect(
      Y.snapshotContainsUpdate(Y.snapshot(authority), offered.update),
    ).toBe(true);
    expect(
      paragraphTexts(
        authority.getXmlFragment(artifactBodyFragmentName(artifactId)),
      ),
    ).toEqual(["base held"]);

    act(() =>
      lane.callbacks.onDocAck({
        kind: "docAck",
        hasBinaryPayload: false,
        artifactId,
        authorityEpoch: lane.authorityEpoch,
        docGuid: offered.docGuid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(authority),
      }),
    );
    await rig.send();
    expect(settlements).toEqual([false, true]);
    expect(readRooms().bodyGenerationByArtifactId?.[artifactId]).toBe(
      generation,
    );
    const covered = runtime.encodeArtifactBodyColdState(artifactId);
    assertTestFixture(
      covered?.authoritySnapshot,
      "expected worker authority coverage",
    );
    expect(
      Y.snapshotContainsUpdate(
        Y.decodeSnapshot(covered.authoritySnapshot),
        offered.update,
      ),
    ).toBe(true);
    expect(rig.snapshot().shown).toEqual(["base held"]);
  },
);
