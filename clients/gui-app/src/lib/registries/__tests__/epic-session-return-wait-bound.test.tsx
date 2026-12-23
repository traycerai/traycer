/**
 * A return that waits on a pool it cannot reach gives the pool up after 90 s,
 * whatever form the unreachable pool takes: a document's own connection that
 * keeps failing counts as much as the session. A connection coming back does
 * not start the time over; an answer does. The time is counted in ticks, and a
 * gap between ticks longer than the cap (a freeze: the window ran nothing)
 * counts only the cap; a window that is hidden but running counts in full.
 *
 * Fake timers advance with the real clock (`shouldAdvanceTime`), so each
 * boundary keeps a margin of 2 s. A freeze is a wall-clock jump
 * (`vi.setSystemTime`) during which no timer runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  expectTypedWordsOnce,
  openAllOnPool,
  setTaskLanes,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";
const POOL_SESSION = 1;
const MARGIN_MS = 2_000;

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/**
 * The wall clock moves on by `ms` and no timer runs meanwhile; then the
 * overdue tick runs.
 */
async function freezeFor(ms: number): Promise<void> {
  vi.setSystemTime(Date.now() + ms);
  await advance(5_000);
}

/** A document's own body lane, while the pool's session stays open. */
function setBodyLane(
  rig: WaitRig,
  artifactId: string,
  status: "reconnecting" | "open",
): void {
  const lane = rig.poolLaneOf(artifactId);
  act(() => {
    lane.callbacks.onConnectionStatus(status, null, null, null);
  });
}

describe("a return gives up a pool that does not answer, counting only time the window runs", () => {
  useWaitRigHooks();

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  /** A batch in flight in each of `documentCount` documents. */
  async function returningWithBatchesOwed(name: string, documentCount: number) {
    const rig = await openAllOnPool(name, documentCount);
    const ids = rig.documents.map((d) => d.artifactId);
    for (const id of ids) rig.insert(id, " w01");
    await rig.flush();
    return { rig, ids };
  }

  async function beginReturn(rig: WaitRig, ids: readonly string[]) {
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    for (const id of ids) await rig.computerSeeds(computer, id);
    return computer;
  }

  /** No move until just before `remainingMs`, then a move that carries every word once. */
  async function expectMoveAt(
    rig: WaitRig,
    computer: WaitRigComputer,
    ids: readonly string[],
    remainingMs: number,
  ): Promise<void> {
    await advance(remainingMs - MARGIN_MS);
    expect(rig.servingHostId(), "before the limit").toBe(POOL_HOST_ID);
    await advance(2 * MARGIN_MS);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await advance(5_000);
    for (const id of ids) {
      await rig.computerServes(computer, id);
      expectTypedWordsOnce(rig, id);
    }
  }

  it("moves at 90 s when the document's lane fails on every re-seed", async () => {
    const { rig, ids } = await returningWithBatchesOwed("lane-fails", 1);
    const [id] = ids;
    setBodyLane(rig, id, "reconnecting");
    const computer = await beginReturn(rig, ids);

    // The lane opens again and closes at once, as a re-seed that fails does.
    for (let elapsed = 0; elapsed < 70_000; elapsed += 10_000) {
      await advance(10_000);
      setBodyLane(rig, id, "open");
      setBodyLane(rig, id, "reconnecting");
      await rig.flush();
    }
    expect(rig.servingHostId(), "still waiting").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, ids, 20_000);
  });

  it("moves at 90 s when the lane cycles between live and failing every 5 s", async () => {
    const { rig, ids } = await returningWithBatchesOwed("lane-cycles", 1);
    const [id] = ids;
    setBodyLane(rig, id, "reconnecting");
    const computer = await beginReturn(rig, ids);

    // Failing at 0 s, 10 s, ... and live at 5 s, 15 s, ...: failing at 90 s.
    for (let elapsed = 0; elapsed < 80_000; elapsed += 5_000) {
      await advance(5_000);
      setBodyLane(
        rig,
        id,
        (elapsed / 5_000) % 2 === 0 ? "open" : "reconnecting",
      );
      await rig.flush();
    }
    expect(rig.servingHostId(), "still waiting").toBe(POOL_HOST_ID);
    setBodyLane(rig, id, "reconnecting");
    await expectMoveAt(rig, computer, ids, 10_000);
  });

  it("counts a 5-minute freeze as at most 70 s", async () => {
    const { rig, ids } = await returningWithBatchesOwed("frozen", 1);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    const computer = await beginReturn(rig, ids);

    await advance(10_000);
    // 10 s counted, then 5 min frozen: the tick after it counts 70 s, so the
    // last 10 s run after the thaw.
    await freezeFor(300_000);
    expect(rig.servingHostId(), "just thawed").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, ids, 10_000);
  });

  describe("a window that is hidden but still running", () => {
    let restoreVisibility: (() => void) | null = null;

    afterEach(() => {
      restoreVisibility?.();
      restoreVisibility = null;
    });

    function hideTheWindow(): void {
      const descriptor = Object.getOwnPropertyDescriptor(
        document,
        "visibilityState",
      );
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      restoreVisibility = () => {
        if (descriptor === undefined) {
          Reflect.deleteProperty(document, "visibilityState");
        } else {
          Object.defineProperty(document, "visibilityState", descriptor);
        }
      };
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }

    it("moves at 90 s when its ticks arrive once a minute", async () => {
      const { rig, ids } = await returningWithBatchesOwed("hidden", 1);
      setTaskLanes(rig, POOL_SESSION, "reconnecting");
      const computer = await beginReturn(rig, ids);
      hideTheWindow();

      // Throttled to one tick a minute: each gap is under the cap and counts.
      await freezeFor(55_000);
      expect(rig.servingHostId(), "60 s counted").toBe(POOL_HOST_ID);
      await freezeFor(25_000);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      for (const id of ids) {
        await rig.computerServes(computer, id);
        expectTypedWordsOnce(rig, id);
      }
    });
  });

  it("starts the time over when the pool answers a batch while it is still out of reach", async () => {
    // The second document's connection fails the whole time, so the pool is
    // never in reach: only the first document's answer can start the time over.
    const { rig, ids } = await returningWithBatchesOwed("progress", 2);
    const [answered, failing] = ids;
    setBodyLane(rig, failing, "reconnecting");
    const computer = await beginReturn(rig, ids);

    await advance(60_000);
    expect(rig.poolTakes(answered), "the batch it answers").toBe(1);
    await rig.poolAnswers(answered);
    await rig.flush();

    // The first count would have run out at 90 s; the answer started a new one.
    await advance(32_000);
    expect(rig.servingHostId(), "92 s after the start").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, ids, 58_000);
  });
});
