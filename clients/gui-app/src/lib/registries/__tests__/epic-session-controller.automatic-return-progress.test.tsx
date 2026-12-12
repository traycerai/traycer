/** Pool-side flaps cannot extend a stalled target's progress budget. */
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  openAllOnPoolWithLocalHostClient,
  setTaskLanes,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { appLogger } from "@/lib/logger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

const POOL_SESSION = 1;

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function setPoolDocumentStatus(
  rig: WaitRig,
  artifactId: string,
  status: "reconnecting" | "open",
): void {
  const lane = rig.poolLaneOf(artifactId);
  act(() => {
    lane.callbacks.onConnectionStatus(status, null, null, null);
  });
}

describe("automatic return progress deadlines", () => {
  useWaitRigHooks();

  it("keeps the target's 90 second deadline across repeated pool reconnects", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-pool-flaps-keep-target-deadline",
      2,
    );
    const [progressed, behind] = rig.documents.map(
      (document) => document.artifactId,
    );
    for (const artifactId of [progressed, behind]) {
      rig.insert(artifactId, " w01");
      await rig.waitForPoolUpdates(artifactId, 1);
      expect(rig.poolTakes(artifactId)).toBe(1);
    }

    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    for (const artifactId of [progressed, behind])
      await rig.computerSeedsAndWait(candidate, artifactId);
    for (const artifactId of [progressed, behind])
      await rig.poolAnswersAndWait(artifactId);
    await rig.computerTakesPoolSaveAndWait(candidate, progressed);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "target-position",
      }),
    );

    await advance(85_000);
    info.mockClear();
    setPoolDocumentStatus(rig, behind, "reconnecting");
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    await advance(0);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({ epic: rig.epicId, blocker: "pool-away" }),
    );
    await advance(2_000);
    info.mockClear();
    await rig.poolDocumentComesBack(behind);
    setTaskLanes(rig, POOL_SESSION, "open");
    await advance(0);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "target-position",
      }),
    );
    await advance(1_000);
    info.mockClear();
    setPoolDocumentStatus(rig, behind, "reconnecting");
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    await advance(0);
    await advance(1_000);
    info.mockClear();
    await rig.poolDocumentComesBack(behind);
    setTaskLanes(rig, POOL_SESSION, "open");
    await advance(0);

    await advance(999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    await advance(0);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("counts two advances toward a moving document requirement while another document stalls", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-position-progress-twice",
      2,
    );
    const [progressing, stalled] = rig.documents.map((doc) => doc.artifactId);
    for (const artifactId of [progressing, stalled]) {
      rig.insert(artifactId, " w01");
      await rig.waitForPoolUpdates(artifactId, 1);
      expect(rig.poolTakes(artifactId)).toBe(1);
    }
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    for (const artifactId of [progressing, stalled])
      await rig.computerSeedsAndWait(candidate, artifactId);
    for (const artifactId of [progressing, stalled])
      await rig.poolAnswersAndWait(artifactId);

    await advance(60_000);
    rig.insert(progressing, " w02");
    await rig.waitForPoolUpdates(progressing, 2);
    expect(rig.poolTakes(progressing)).toBe(1);
    await rig.poolAnswersAndWait(progressing);
    await rig.computerTakesPoolSaveAndWait(candidate, progressing);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await advance(60_000);
    rig.insert(progressing, " w03");
    await rig.waitForPoolUpdates(progressing, 3);
    expect(rig.poolTakes(progressing)).toBe(1);
    await rig.poolAnswersAndWait(progressing);
    await rig.computerTakesPoolSaveAndWait(candidate, progressing);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await advance(89_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("retries on time when another editor advances an already caught-up document", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-caught-up-position-does-not-extend-budget",
      2,
    );
    const [caughtUp, stalled] = rig.documents.map(
      (document) => document.artifactId,
    );
    for (const artifactId of [caughtUp, stalled]) {
      rig.insert(artifactId, " w01");
      await rig.waitForPoolUpdates(artifactId, 1);
      expect(rig.poolTakes(artifactId)).toBe(1);
    }

    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    for (const artifactId of [caughtUp, stalled])
      await rig.computerSeedsAndWait(candidate, artifactId);
    for (const artifactId of [caughtUp, stalled])
      await rig.poolAnswersAndWait(artifactId);
    await rig.computerTakesPoolSaveAndWait(candidate, caughtUp);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await advance(60_000);
    await rig.computerTakesPoolSaveAtAndWait(candidate, caughtUp, 12);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await advance(29_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    await advance(0);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("does not recount the same snapshot when a return resumes after a selection flap", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-resumed-snapshot-is-not-progress",
      1,
    );
    const first = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: false,
    });
    rig.candidatePublishesRecords(first);
    await advance(80_000);
    expect(rig.spy.sessions).toHaveLength(3);

    rig.computerGoesAway();
    rig.republishSelection();
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    rig.computerComesBack();
    expect(rig.spy.sessions).toHaveLength(4);
    const resumed = rig.candidateAt(3);
    rig.candidatePublishesRecords(resumed);

    await advance(9_999);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    await advance(0);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });
});
