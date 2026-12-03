/**
 * A window whose own network breaks during a return to a computer. All of the
 * pool's lanes reconnect, not only the document's, and the computer is ready
 * before the pool is back. Servers are scripted
 * (`test-support/epic-session-wait-rig.ts`).
 */
import { describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  expectNeverReadOnly,
  expectTypedWordsOnce,
  openAllOnPool,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";
const POOL_SESSION = 1;

/** The task lanes of one session: the pool's, or the computer's. */
function setTaskLanes(
  rig: WaitRig,
  sessionIndex: number,
  status: "reconnecting" | "open",
): void {
  const session = rig.spy.sessions[sessionIndex];
  act(() => {
    session.status?.onConnectionStatus(status, null, null, null);
    session.state?.onConnectionStatus(status, null, null, null);
  });
}

describe("a window whose connection to the pool is away when the computer is ready", () => {
  useWaitRigHooks();

  it.each([false, true])(
    "stays typeable on the pool with a word unanswered, and ends on the computer with every word once (asked for by the person: %s)",
    async (explicit) => {
      const rig = await openAllOnPool(`network-${String(explicit)}`, 1);
      const { artifactId } = rig.documents[0];
      rig.insert(artifactId, " w01");
      await rig.flush();
      setTaskLanes(rig, POOL_SESSION, "reconnecting");
      let steps = 0;
      await rig.poolConnectionReturnsAt(artifactId, {
        how: "breaks",
        position: 13,
        beforeReturn: async () => {
          rig.insert(artifactId, " w02");
          const computer = await rig.beginReturn({ sessionIndex: 2, explicit });
          expect(rig.servingHostId(), "its task is up").toBe(POOL_HOST_ID);
          await rig.computerSeeds(computer, artifactId);
          expect(rig.servingHostId(), "it serves").toBe(POOL_HOST_ID);
          setTaskLanes(rig, POOL_SESSION, "open");
        },
        afterEach: () => {
          steps += 1;
          expect(rig.servingHostId(), "the computer is behind").toBe(
            POOL_HOST_ID,
          );
        },
      });
      expect(steps).toBeGreaterThan(0);

      await rig.poolSettles(artifactId);
      const computer = rig.candidateAt(2);
      await rig.computerTakesPoolSave(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      expectTypedWordsOnce(rig, artifactId);
      expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
      expectNeverReadOnly(rig);
    },
  );

  it("waits for the computer to reach a word the pool confirmed, and then moves without the pool", async () => {
    const rig = await openAllOnPool("network-confirmed", 1);
    const { artifactId } = rig.documents[0];
    rig.insert(artifactId, " w01");
    await rig.flush();
    rig.poolTakes(artifactId);
    await rig.poolAnswers(artifactId);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    expect(rig.servingHostId(), "the computer is behind").toBe(POOL_HOST_ID);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    expectTypedWordsOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
  });

  it("moves at once when it has written nothing", async () => {
    const rig = await openAllOnPool("network-clean", 1);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    await rig.beginReturn({ sessionIndex: 2, explicit: false });
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
  });

  it.each([
    { title: "", interrupt: null },
    {
      title: ", counted from when the computer is back in reach",
      interrupt: { sessionIndex: 2, away: "reconnecting", back: "open" },
    },
    {
      title: ", counted from when the pool broke again",
      interrupt: {
        sessionIndex: POOL_SESSION,
        away: "open",
        back: "reconnecting",
      },
    },
  ] as const)(
    "gives up a pool that stays out of reach for 90 s$title",
    async ({ interrupt }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = await openAllOnPool("network-pool-down", 1);
      const { artifactId } = rig.documents[0];
      const advance = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      rig.insert(artifactId, " w01");
      await rig.flush();
      setTaskLanes(rig, POOL_SESSION, "reconnecting");
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, artifactId);
      if (interrupt !== null) {
        await advance(60_000);
        setTaskLanes(rig, interrupt.sessionIndex, interrupt.away);
        await rig.flush();
        setTaskLanes(rig, interrupt.sessionIndex, interrupt.back);
        await rig.flush();
      }
      await advance(88_000);
      expect(rig.servingHostId(), "before the 90 s").toBe(POOL_HOST_ID);
      expect(rig.presentation().kind, "typeable").toBe("ready");
      await advance(4_000);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    },
  );
});
