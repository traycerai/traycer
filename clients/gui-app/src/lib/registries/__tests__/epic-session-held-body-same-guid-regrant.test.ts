import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

async function openHeldRig(name: string) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["synthetic base"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("synthetic peer");
  await rig.type(edits.append(0, "synthetic acknowledged"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "synthetic local"));
  return rig;
}

it.each([false, true])(
  "checks the resident after its accepted carry overlaps a same-GUID regrant (terminal %s)",
  async (terminal) => {
    const name = terminal
      ? "review-same-guid-terminal"
      : "review-same-guid-retrying";
    const rig = await openHeldRig(name);
    const spawn = getEpicRuntimeWorkerFactoryOverride();
    assertTestFixture(spawn, "expected worker factory");
    let deliverCommit: (() => void) | undefined;
    let notifyCommit = () => {};
    const commitPosted = new Promise<void>((resolve) => {
      notifyCommit = resolve;
    });
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const worker = spawn();
      return {
        ...worker,
        postMessage(message, transfer) {
          if (
            deliverCommit === undefined &&
            isMainToWorkerFrame(message) &&
            message.frame === "call" &&
            message.call.kind === "body/accept-carry" &&
            message.call.request.admission === "commit"
          ) {
            deliverCommit = () => worker.postMessage(message, transfer);
            notifyCommit();
            return;
          }
          worker.postMessage(message, transfer);
        },
      };
    });
    const seeding = rig.computerSeeds({
      paragraphs: [],
      makeBody: makeBodyFromUpdate(rig.poolSavedUpdate()),
      position: 72,
    });
    await commitPosted;
    await seeding;
    const registry = __getOpenEpicRegistryForTests();
    const id = "epic-" + name;
    const target = registry.peek(id);
    assertTestFixture(target, "expected active successor");
    const readTarget = () => target.getDisplayedBodyTarget?.(rig.artifactId);
    const readFragment = () =>
      target.store.getState().getArtifactFragment(rig.artifactId);
    const first = readTarget();
    assertTestFixture(first, "expected accepted target");
    const resident = readFragment();
    assertTestFixture(resident?.doc, "expected installed resident");
    expect(registry.heldArtifactBody(id, rig.artifactId)).toBeNull();
    expect(rig.snapshot().shown?.[0]).toContain("synthetic local");
    expect(rig.computerSaved()[0]).not.toContain("synthetic local");
    const live = rig
      .computerBodyLanes()
      .findLast((lane) => lane.artifactId === rig.artifactId && !lane.closed);
    assertTestFixture(live, "expected current body subscription");
    const refusal = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "unavailable",
      hasBinaryPayload: false,
      authorityEpoch: live.authorityEpoch,
      artifactId: rig.artifactId,
      code: "bodyUnavailable",
      reason: "synthetic temporary unavailability",
      terminal,
    });
    if (refusal.kind !== "unavailable") throw new Error("expected unavailable");
    live.callbacks.onUnavailable(refusal);
    await rig.flushComputerWorker();
    expect(readFragment()).toBe(resident);
    assertTestFixture(deliverCommit, "expected commit to be parked");
    deliverCommit();
    await rig.flushComputerWorker();
    if (terminal) {
      await rig.reconnectComputerControl();
      await vi.waitFor(() =>
        expect(
          rig
            .computerBodyLanes()
            .some(
              (lane) =>
                lane.artifactId === rig.artifactId &&
                !lane.closed &&
                lane !== live,
            ),
        ).toBe(true),
      );
    }
    expect(readFragment()).toBe(resident);
    await rig.computerComesBack(72, true);
    await vi.waitFor(() => {
      const next = readTarget();
      expect(next?.docGuid).toBe(first.docGuid);
      expect(next?.attachment).not.toBe(first.attachment);
    });
    expect(readFragment()).toBe(resident);
    expect(resident.doc.isDestroyed).toBe(false);
    expect(rig.snapshot().shown?.[0]).toContain("synthetic local");
    expect(rig.computerSaved()[0].match(/synthetic local/g)).toHaveLength(1);
  },
);
