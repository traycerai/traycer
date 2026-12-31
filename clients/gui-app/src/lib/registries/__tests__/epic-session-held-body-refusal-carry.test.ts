import { act } from "@testing-library/react";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  refuseBodyLane,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
});

function reopenHeldEditor(source: OpenEpicStoreHandle, artifactId: string) {
  const release = source.store.getState().acquireArtifactBodyLease(artifactId);
  const unmount = source.observeMountedBody?.(artifactId, "spec");
  const editor = registerRecordingBodyEditorHandoff(
    source,
    artifactId,
    () => true,
  );
  onTestFinished(() => {
    editor.unregister();
    unmount?.();
    release();
  });
  return editor;
}

it.each(["close-before", "close-after", "reopen"] as const)(
  "carries an acknowledged unpublished edit through a detached terminal refusal (%s)",
  async (order) => {
    const name = `held-body-refusal-${order}`;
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
    const source = registry.peek(epicId);
    assertTestFixture(source, "expected the installed computer");
    const seed = rig.saveSourceSeed(91);
    await rig.type(edits.append(0, "unpublished"));
    await rig.sameComputerAnswers();
    const archive = source.readAcknowledgedBodyCarry?.(artifactId);
    expect(archive).toMatchObject([{ publishedSeq: null }]);
    expect(source.readBodyDelivery?.(artifactId)).toMatchObject({
      owed: false,
      inFlight: false,
    });

    const lane = rig.transportSpy.sessions[0]?.bodyLanes.find(
      (item) => item.artifactId === artifactId && !item.closed,
    );
    const worker = rig.transportSpy.workers[0];
    assertTestFixture(lane, "expected the source lane");
    assertTestFixture(worker, "expected the source worker");
    // Keep the refusal queued until the pool has taken over and the computer
    // is detached. The test controls when the tile closes relative to publication.
    worker.setDelivery("queued");
    refuseBodyLane(lane);
    const pool = await rig.openPoolFromComputer(seed);
    const held = registry.heldArtifactBody(epicId, artifactId);
    expect(held?.source).toBe(source);
    expect(source.store.getState().writeSessionEnded).toBe(true);
    const fragment = source.store.getState().getArtifactFragment(artifactId);
    const target = source.getDisplayedBodyTarget?.(artifactId);
    assertTestFixture(fragment, "expected the detached source display");
    assertTestFixture(target, "expected the detached source target");

    if (order !== "close-after") rig.closeTile();
    await act(async () => worker.flush());
    expect(
      source.store.getState().artifactRooms.stateByArtifactId[artifactId],
    ).toBe("unavailable");
    if (order === "close-after") rig.closeTile();

    expect(source.getDisplayedBodyTarget?.(artifactId)).toBe(target);
    expect(source.store.getState().getArtifactFragment(artifactId)).toBe(
      fragment,
    );
    expect(source.readAcknowledgedBodyCarry?.(artifactId)).toEqual(archive);

    const reopened =
      order === "reopen" ? reopenHeldEditor(source, artifactId) : null;
    await pool.deliverSeed();
    await rig.send();

    expect(pool.writes()).toBe(1);
    expect(pool.saved()).toEqual(["base"]);
    expect(registry.bodyCarrySources(epicId)).toContain(source);
    expect(registry.hasUnsyncedEdits(epicId)).toBe(true);

    await pool.acknowledgeWrites();
    await rig.send();

    expect(pool.saved()).toEqual(["base unpublished"]);
    expect(pool.writes()).toBe(1);
    if (reopened !== null) {
      expect(reopened.outgoing.fragment).toBe(fragment);
      const installed = reopened.installed();
      assertTestFixture(
        installed,
        "expected the reopened editor to follow the pool",
      );
      const winner = registry.peek(epicId);
      assertTestFixture(winner, "expected the pool winner");
      expect(installed.fragment).toBe(
        winner.store.getState().getArtifactFragment(artifactId),
      );
    }
    expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    expect(registry.bodyProgressForTests(epicId, artifactId)).toBeNull();
    expect(registry.bodyCarrySources(epicId)).toEqual([]);
    expect(registry.retainedCountForTests(epicId)).toBe(0);
    expect(registry.hasUnsyncedEdits(epicId)).toBe(false);
    expect(registry.unsyncableWork()).toEqual([]);
  },
);

it.each(["queued", "after-detach", "after-commit"] as const)(
  "applies a permission revocation only from the live source lane (%s)",
  async (order) => {
    const name = `held-body-access-${order}`;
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
    const source = registry.peek(epicId);
    const session = rig.transportSpy.sessions[0];
    const worker = rig.transportSpy.workers[0];
    assertTestFixture(source, "expected the outgoing computer");
    assertPoolTaskLanes(session, "expected live source task lanes");
    assertTestFixture(worker, "expected the outgoing worker");
    const body = session.bodyLanes.find(
      (lane) => lane.artifactId === artifactId && !lane.closed,
    );
    assertTestFixture(body, "expected the outgoing body lane");
    const revoke = () =>
      act(() => {
        session.status.onTransition(
          {
            kind: "permissionChanged",
            hasBinaryPayload: false,
            authorityEpoch: body.authorityEpoch,
            securityEpoch: 2,
            permissionRole: null,
          },
          true,
        );
      });

    const seed = rig.saveSourceSeed(91);
    await rig.type(edits.append(0, "edit"));
    await rig.sameComputerAnswers();
    expect(source.readAcknowledgedBodyCarry?.(artifactId)).toMatchObject([
      { publishedSeq: null },
    ]);

    if (order === "queued") {
      worker.setDelivery("queued");
      revoke();
    }
    const pool = await rig.openPoolFromComputer(seed);
    const winner = registry.peek(epicId);
    assertTestFixture(winner, "expected the installed pool");
    expect(winner).not.toBe(source);
    expect(source.store.getState().writeSessionEnded).toBe(true);
    const held = registry.heldArtifactBody(epicId, artifactId);
    assertTestFixture(held, "expected outgoing custody before the pool seed");
    expect(held.ownsBinding()).toBe(true);

    if (order === "after-detach") revoke();
    await act(async () => worker.flush());
    expect(source.store.getState().accessLost).toBe(order === "queued");
    if (order === "queued") {
      expect(held.ownsBinding()).toBe(false);
      expect(source.readAcknowledgedBodyCarry?.(artifactId)).toEqual([]);
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
      await rig.send();
      // Retiring the held demand closes its seed lane. Answer the lane opened
      // by the viewer that now follows the pool under its own demand.
      const lane = rig.transportSpy.sessions[1]?.bodyLanes.findLast(
        (candidate) => candidate.artifactId === artifactId && !candidate.closed,
      );
      assertTestFixture(lane, "expected the winner's current body lane");
      const doc = new Y.Doc();
      Y.applyUpdate(doc, seed.update);
      onTestFinished(() => doc.destroy());
      act(() =>
        lane.callbacks.onDoc(
          {
            kind: "doc",
            hasBinaryPayload: true,
            artifactId,
            authorityEpoch: lane.authorityEpoch,
            docGuid: "winner-seed-after-fence",
            stateVectorBase64: encodeDocStateVectorBase64(doc),
            publishedSeq: seed.position,
            seedCoverage: seed.receipt,
          },
          seed.update,
        ),
      );
      await rig.send();
      expect(lane.updates).toEqual([]);
    } else {
      await pool.deliverSeed();
      await rig.send();
      expect(pool.writes()).toBe(1);
      await pool.acknowledgeWrites();
      await rig.send();
    }
    expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    if (order === "after-commit") {
      revoke();
      await rig.send();
    }

    const expected = order === "queued" ? ["base"] : ["base edit"];
    expect(registry.peek(epicId)).toBe(winner);
    expect(winner.store.getState().accessLost).toBe(false);
    expect(pool.saved()).toEqual(expected);
    expect(rig.snapshot().shown).toEqual(expected);
    expect(pool.writes()).toBe(order === "queued" ? 0 : 1);
    expect(registry.bodyProgressForTests(epicId, artifactId)).toBeNull();
    expect(registry.bodyCarrySources(epicId)).toEqual([]);
  },
);
