/**
 * A window whose own network breaks during a return to a computer. All of the
 * pool's lanes reconnect, not only the document's, and the computer is ready
 * before the pool is back. Servers are scripted
 * (`test-support/epic-session-wait-rig.ts`).
 */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  openTaskLanes,
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  expectNeverReadOnly,
  expectTypedWordsOnce,
  openAllOnPool,
  setTaskLanes,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";
const POOL_SESSION = 1;

/**
 * Hands the pool's worker a word over the window's own pipe, without an edit
 * in the window: the worker sends it, and the window has no record of its own.
 */
async function workerAloneOffers(
  rig: WaitRig,
  artifactId: string,
  word: string,
): Promise<void> {
  const worker = rig.spy.workers.at(POOL_SESSION);
  const target = rig.poolHandle.getBodyTarget?.(artifactId);
  const binding = rig.poolHandle.getBodyWriteBinding?.();
  const document = rig.doc(artifactId);
  const copy = new Y.Doc();
  onTestFinished(() => copy.destroy());
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(document.poolDoc));
  const before = Y.encodeStateVector(copy);
  const [text] = copy
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .createTreeWalker((node) => node instanceof Y.XmlText);
  assertTestFixture(worker, "expected the pool's worker");
  assertTestFixture(target, "expected the pool's document");
  assertTestFixture(binding, "expected the pool's write binding");
  if (!(text instanceof Y.XmlText)) throw new Error("expected the line's text");
  text.insert(text.length, word);
  document.typed += word;
  worker.createWorker().postMessage(
    {
      frame: "call",
      callId: 9_870_001,
      call: {
        kind: "body/update",
        request: {
          docKey: artifactId,
          docGuid: target.docGuid,
          attachment: target.attachment,
          binding,
          localSequence: 31_001,
          update: Y.encodeStateAsUpdate(copy, before),
        },
      },
    },
    [],
  );
  await rig.flush();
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

  it("waits for the answer to a batch that only the pool's worker holds", async () => {
    const rig = await openAllOnPool("network-worker-only", 1);
    const { artifactId } = rig.documents[0];
    await workerAloneOffers(rig, artifactId, " w01");
    expect(rig.poolHandle.readBodyDelivery?.(artifactId)).toMatchObject({
      owed: false,
      inFlight: true,
    });
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    expect(rig.servingHostId(), "unanswered").toBe(POOL_HOST_ID);

    setTaskLanes(rig, POOL_SESSION, "open");
    await rig.poolSettles(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectTypedWordsOnce(rig, artifactId);
  });

  it("moves at once when it has written nothing", async () => {
    const rig = await openAllOnPool("network-clean", 1);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    await rig.beginReturn({ sessionIndex: 2, explicit: false });
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
  });

  it.each([
    { title: "", interrupt: null, leftAfterInterrupt: 88_000 },
    {
      title: ", counted from when the computer is back in reach",
      interrupt: { sessionIndex: 2, away: "reconnecting", back: "open" },
      leftAfterInterrupt: 88_000,
    },
    {
      title:
        ", still counted when the pool comes back for a moment and answers nothing",
      interrupt: {
        sessionIndex: POOL_SESSION,
        away: "open",
        back: "reconnecting",
      },
      leftAfterInterrupt: 28_000,
    },
  ] as const)(
    "gives up a pool that stays out of reach for 90 s$title",
    async ({ interrupt, leftAfterInterrupt }) => {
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
        if (interrupt.sessionIndex === computer.index) await advance(15_000);
        setTaskLanes(rig, interrupt.sessionIndex, interrupt.back);
        await rig.flush();
        if (interrupt.sessionIndex === computer.index) {
          assertPoolTaskLanes(computer.session, "expected the computer lanes");
          act(() => {
            computer.session.status?.onSnapshot(
              poolStatusLaneSnapshot(computer.epoch),
              true,
            );
          });
          await rig.flush();
          await advance(10_000);
          expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
          openTaskLanes(computer.session, computer.epoch, [artifactId], []);
          await rig.flush();
        }
      }
      await advance(leftAfterInterrupt);
      expect(rig.servingHostId(), "before the 90 s").toBe(POOL_HOST_ID);
      expect(rig.presentation().kind, "typeable").toBe("ready");
      await advance(4_000);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    },
  );
});
