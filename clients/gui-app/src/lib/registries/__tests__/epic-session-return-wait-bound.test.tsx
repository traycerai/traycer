/**
 * A return that waits on a pool it cannot reach gives the pool up after 90 s of
 * awake time, whatever form the unreachable pool takes: a document's own
 * connection that keeps failing counts as much as the session. A connection
 * coming back does not start the time over; an answer does; time the window
 * spends frozen in the background does not count. Fake timers advance with the
 * real clock (`shouldAdvanceTime`), so each boundary keeps a margin of 2 s.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import type {
  SystemResumeEvent,
  SystemSuspendCause,
} from "@traycer-clients/shared/platform/runner-host";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  installEpicSessionControllerEnvironment,
  type EpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { createNetworkWait } from "@/lib/registries/test-support/epic-session-wait-rig-network";
import {
  expectTypedWordsOnce,
  openAllOnPool,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";
const POOL_SESSION = 1;
const MARGIN_MS = 2_000;

function createShell() {
  const suspended = new Set<(cause: SystemSuspendCause) => void>();
  const resumed = new Set<(event: SystemResumeEvent) => void>();
  return {
    runnerHost: {
      onSystemSuspended: (handler: (cause: SystemSuspendCause) => void) => {
        suspended.add(handler);
        return { dispose: () => suspended.delete(handler) };
      },
      onSystemResumed: (handler: (event: SystemResumeEvent) => void) => {
        resumed.add(handler);
        return { dispose: () => resumed.delete(handler) };
      },
    },
    suspend: (): void => {
      act(() => {
        for (const handler of [...suspended]) handler("background");
      });
    },
    resume: (): void => {
      act(() => {
        for (const handler of [...resumed])
          handler({ screenLocked: false, backgroundedForMs: null });
      });
    },
  };
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** The pool's task lanes: the session is open or reconnecting. */
function setTaskLanes(rig: WaitRig, status: "reconnecting" | "open"): void {
  const session = rig.spy.sessions[POOL_SESSION];
  act(() => {
    session.status?.onConnectionStatus(status, null, null, null);
    session.state?.onConnectionStatus(status, null, null, null);
  });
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

describe("a return gives up a pool that does not answer, counting awake time", () => {
  useWaitRigHooks();
  let shell = createShell();

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    shell = createShell();
    const environment: EpicSessionControllerEnvironment = {
      ...defaultTestEpicSessionEnvironment(),
      runnerHost: shell.runnerHost,
    };
    installEpicSessionControllerEnvironment(environment);
  });

  /** A batch in flight, the return begun and the computer serving. */
  async function returningWithABatchOwed(name: string) {
    const rig = await openAllOnPool(name, 1);
    const { artifactId } = rig.documents[0];
    rig.insert(artifactId, " w01");
    await rig.flush();
    return { rig, artifactId };
  }

  async function beginReturn(rig: WaitRig, artifactId: string) {
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    return computer;
  }

  /** No move until just before `remainingMs`, then a move that carries every word once. */
  async function expectMoveAt(
    rig: WaitRig,
    computer: WaitRigComputer,
    artifactId: string,
    remainingMs: number,
  ): Promise<void> {
    await advance(remainingMs - MARGIN_MS);
    expect(rig.servingHostId(), "before the limit").toBe(POOL_HOST_ID);
    await advance(2 * MARGIN_MS);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectTypedWordsOnce(rig, artifactId);
  }

  it("moves at 90 s when the document's lane fails on every re-seed", async () => {
    const { rig, artifactId } = await returningWithABatchOwed("lane-fails");
    setBodyLane(rig, artifactId, "reconnecting");
    const computer = await beginReturn(rig, artifactId);

    // The lane opens again and closes at once, as a re-seed that fails does.
    for (let elapsed = 0; elapsed < 70_000; elapsed += 10_000) {
      await advance(10_000);
      setBodyLane(rig, artifactId, "open");
      setBodyLane(rig, artifactId, "reconnecting");
      await rig.flush();
    }
    expect(rig.servingHostId(), "still waiting").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, artifactId, 20_000);
  });

  it("moves at 90 s when the lane cycles between live and failing every 5 s", async () => {
    const { rig, artifactId } = await returningWithABatchOwed("lane-cycles");
    setBodyLane(rig, artifactId, "reconnecting");
    const computer = await beginReturn(rig, artifactId);

    // Failing at 0 s, 10 s, ... and live at 5 s, 15 s, ...: failing at 90 s.
    for (let elapsed = 0; elapsed < 80_000; elapsed += 5_000) {
      await advance(5_000);
      setBodyLane(
        rig,
        artifactId,
        (elapsed / 5_000) % 2 === 0 ? "open" : "reconnecting",
      );
      await rig.flush();
    }
    expect(rig.servingHostId(), "still waiting").toBe(POOL_HOST_ID);
    setBodyLane(rig, artifactId, "reconnecting");
    await expectMoveAt(rig, computer, artifactId, 10_000);
  });

  it("does not count the time the window is suspended", async () => {
    const { rig, artifactId } = await returningWithABatchOwed("frozen");
    setTaskLanes(rig, "reconnecting");
    const computer = await beginReturn(rig, artifactId);

    await advance(60_000);
    shell.suspend();
    await rig.flush();
    await advance(300_000);
    expect(rig.servingHostId(), "frozen").toBe(POOL_HOST_ID);
    shell.resume();
    await rig.flush();
    expect(rig.servingHostId(), "just awake").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, artifactId, 30_000);
  });

  it("starts the time over when the pool answers a batch", async () => {
    const { rig, artifactId } = await returningWithABatchOwed("progress");
    const computer = await beginReturn(rig, artifactId);
    const network = createNetworkWait(rig, computer);
    network.breaks();
    await rig.flush();

    await advance(60_000);
    // The pool is back and has the word: its confirmed revision moves. A new
    // batch is sent, and the document's connection fails again before it
    // answers, with the pool's session open.
    await network.poolBack();
    rig.insert(artifactId, " w02");
    await rig.flush();
    setBodyLane(rig, artifactId, "reconnecting");
    await rig.flush();

    // The first clock would have run out at 90 s; the answer started a new one.
    await advance(32_000);
    expect(rig.servingHostId(), "92 s after the start").toBe(POOL_HOST_ID);
    await expectMoveAt(rig, computer, artifactId, 58_000);
  });
});
