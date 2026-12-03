/**
 * The wait before a pool returns to a computer: what ends a try, what starts
 * the next one, and a move the person asks for. As in
 * `epic-session-controller.wait.test.tsx`, only the servers' frames are
 * scripted.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import {
  openWaitRig,
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyWords,
  openAllOnPool,
  sendFirstBatch,
  keyAll,
  expectNeverReadOnly,
  expectKeysOnce,
  expectEveryWordOnce,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";

const remoteReadiness = vi.hoisted(() => ({
  override: null as {
    ready: boolean;
    listeners: Set<() => void>;
  } | null,
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote")
      >();
    return {
      ...original,
      hasReadyRemoteSession: (hostId: string): boolean =>
        remoteReadiness.override === null
          ? original.hasReadyRemoteSession(hostId)
          : remoteReadiness.override.ready,
      subscribeRemoteSessionReadiness: (listener: () => void): (() => void) => {
        const override = remoteReadiness.override;
        if (override === null) {
          return original.subscribeRemoteSessionReadiness(listener);
        }
        override.listeners.add(listener);
        return () => {
          override.listeners.delete(listener);
        };
      },
    };
  },
);
describe("a return from a pool whose try ends, and a move the person asks for", () => {
  useWaitRigHooks();
  afterEach(() => {
    remoteReadiness.override = null;
  });

  describe("when the computer cannot take in the pool's save", () => {
    const failures: readonly [
      string,
      (rig: WaitRig, computer: WaitRigComputer) => void,
    ][] = [
      ["its runtime dies", (rig, computer) => rig.computerDies(computer)],
      [
        "it loses the cloud",
        (rig, computer) => rig.computerLosesCloud(computer),
      ],
      [
        "it refuses the task",
        (rig, computer) => rig.computerRefusesTask(computer),
      ],
    ];
    it.each(failures)(
      "%s: the window stays on the pool, sends again and saves, and a later try ends on the computer with every key once",
      async (name, fail) => {
        const rig = await openAllOnPool(
          `fails-${name.replaceAll(" ", "-")}`,
          1,
        );
        const { artifactId } = rig.documents[0];
        const word = keyWords();
        await sendFirstBatch(rig, word);
        const computer = await rig.beginReturn({
          sessionIndex: 2,
          explicit: false,
        });
        await rig.computerSeeds(computer, artifactId);
        keyAll(rig, word);
        expect(rig.servingHostId(), "waiting for the pool's answer").toBe(
          POOL_HOST_ID,
        );
        fail(rig, computer);
        await rig.flush();

        // The pool answers the batch in flight; the queued keys go to the pool
        // at once, and the pool saves them. The window never leaves.
        await rig.poolAnswers(artifactId);
        await waitFor(() =>
          expect(rig.poolLaneOf(artifactId).updates).toHaveLength(2),
        );
        expect(rig.poolTakes(artifactId)).toBe(1);
        await rig.poolAnswers(artifactId);
        await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
        expect(rig.servingHostId()).toBe(POOL_HOST_ID);
        expectNeverReadOnly(rig);

        // A later try begins from the start.
        rig.controller.retry(rig.epicId);
        const later = await rig.openCandidate(3);
        await rig.computerSeeds(later, artifactId);
        keyAll(rig, word);
        await rig.computerTakesPoolSave(later, artifactId);
        await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
        await rig.computerServes(later, artifactId);
        expectKeysOnce(rig, artifactId);
        expect(rig.hasUnsyncedEdits()).toBe(false);
      },
    );
  });

  describe("a document that held up one try and is then given up on", () => {
    const givenUp: readonly [
      string,
      (
        rig: WaitRig,
        computer: WaitRigComputer,
        artifactId: string,
      ) => Promise<void>,
    ][] = [
      [
        "refused for good",
        (rig, computer, id) =>
          rig.computerCannotServe(computer, id, "artifactNotFound"),
      ],
      ["closed", (rig, _computer, id) => rig.closeDocument(id)],
      [
        "read-only",
        (rig, computer, id) => rig.computerSeedsReadOnly(computer, id),
      ],
    ];
    it.each(givenUp)(
      "%s: typing in the other document without a pause still ends the wait, with every key once",
      async (name, giveUp) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const rig = await openAllOnPool(
          `given-up-${name.replaceAll(" ", "-")}`,
          2,
        );
        const [a, b] = rig.documents;
        const word = keyWords();
        // The computer's position of A stays below the one the pool confirmed.
        await sendFirstBatch(rig, word);
        const computer = await rig.beginReturn({
          sessionIndex: 2,
          explicit: false,
        });
        await rig.computerSeeds(computer, a.artifactId);
        await rig.computerSeeds(computer, b.artifactId);
        await rig.poolAnswers(a.artifactId);
        await rig.poolAnswers(b.artifactId);
        // The computer holds B and stays behind on A.
        await rig.computerTakesPoolSave(computer, b.artifactId);

        // The keyboard never goes idle: a key is typed before every answer, so
        // the next batch is already queued when the pool answers.
        const round = async (): Promise<void> => {
          rig.type(b.artifactId, word());
          await rig.flush();
          if (rig.poolTakes(b.artifactId) > 0) {
            // A word is waiting behind the batch the pool took.
            rig.type(b.artifactId, word());
            await rig.poolAnswers(b.artifactId);
          }
          if (rig.servingHostId() === POOL_HOST_ID) {
            await rig.computerTakesPoolSave(computer, b.artifactId);
          }
        };
        for (
          let elapsed = 0;
          elapsed < ESTABLISHING_DEADLINE_MS * 3;
          elapsed += 10_000
        ) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(10_000);
          });
          await round();
          expect(rig.servingHostId(), `${String(elapsed)} ms`).toBe(
            POOL_HOST_ID,
          );
        }
        await giveUp(rig, computer, a.artifactId);
        for (let index = 0; index < 4; index += 1) {
          if (rig.servingHostId() !== POOL_HOST_ID) break;
          await round();
        }
        await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
        await rig.computerServes(computer, b.artifactId);
        expectKeysOnce(rig, b.artifactId);
      },
    );
  });

  describe("a move the person asks for, while the pool serves", () => {
    it("is typeable from its first moment, saved by the pool, and ends with every key once", async () => {
      const rig = await openAllOnPool("explicit-typeable", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const seen = rig.presentations.length;
      const computer = await rig.triggerReturn({
        sessionIndex: 2,
        explicit: true,
      });
      // The computer's first task snapshot has not arrived.
      expect(rig.presentation().kind).toBe("ready");
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.shown(artifactId)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
      ]);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.presentations.slice(seen).join()).not.toMatch(
        /establishing|failed/,
      );

      await rig.openCandidate(computer.index);
      await rig.computerSeeds(computer, artifactId);
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      await rig.computerTakesPoolSave(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      expectKeysOnce(rig, artifactId);
      expect(rig.hasUnsyncedEdits()).toBe(false);
    });

    it("stays typeable on the pool, with no failure card, when the computer's session dies before its first snapshot", async () => {
      const rig = await openAllOnPool("explicit-dies-first", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const dying = await rig.triggerReturn({
        sessionIndex: 2,
        explicit: true,
      });
      rig.computerDies(dying);
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.presentation().kind).toBe("ready");
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
    });
  });

  describe("a move the person asks for to a computer that has no cloud", () => {
    it("waits for the pool's answer and for the computer's copy, then moves, and what was never sent is confirmed there once", async () => {
      const rig = await openAllOnPool("explicit-no-cloud", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: true,
      });
      rig.computerLosesCloud(computer);
      rig.computerAlreadyHolds(artifactId);
      await rig.computerSeeds(computer, artifactId);
      rig.type(artifactId, word());
      await rig.flush();
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );
      await rig.poolAnswers(artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      expectEveryWordOnce(rig, []);
    });

    it("moves, still without the cloud, when an open document is listed only as deleted, and sends nothing of it to the computer", async () => {
      const rig = await openWaitRig({
        name: "explicit-no-cloud-deleted",
        documentCount: 2,
        openDocumentCount: 2,
        newOnPoolCount: 0,
        deletedOnComputerCount: 1,
        withUnchangedParagraph: false,
        statesPositions: { pool: true, computer: true },
        withoutPositionCount: 0,
      });
      const [a, b] = rig.documents;
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: true,
      });
      rig.computerLosesCloud(computer);
      rig.computerAlreadyHolds(a.artifactId);
      await rig.computerSeeds(computer, a.artifactId);
      rig.type(a.artifactId, word());
      await rig.flush();
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );
      await rig.poolAnswers(a.artifactId);
      await rig.poolAnswers(b.artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, a.artifactId);
      expectKeysOnce(rig, a.artifactId);
      for (const lane of computer.session.bodyLanes) {
        if (lane.artifactId === b.artifactId) {
          expect(lane.updates, "sent to the computer").toHaveLength(0);
        }
      }
    });

    it("stays on the pool, typeable and saving, when the computer's copy lacks a confirmed word", async () => {
      const rig = await openAllOnPool("explicit-no-cloud-lacks", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      await rig.poolAnswers(artifactId);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: true,
      });
      rig.computerLosesCloud(computer);
      await rig.computerSeeds(computer, artifactId);
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.shown(artifactId)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
      ]);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
    });
  });

  describe("a computer whose session ends, tried again", () => {
    /** Advances the fake clock a second at a time, and says when a session was opened. */
    const advanceUntil = async (
      elapsedMs: number,
      onSecond: ((elapsedSecond: number) => Promise<void> | void) | null,
    ): Promise<void> => {
      for (let second = 1; second <= elapsedMs / 1000; second += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        await onSecond?.(second);
      }
    };

    /** Every session the controller opens from here on ends before its first snapshot. */
    const failingTries = (rig: WaitRig, start: number) => {
      const opened: number[] = [0];
      let known = 3;
      const tick = (): void => {
        while (rig.spy.sessions.length > known) {
          opened.push(Date.now() - start);
          rig.computerDies(rig.candidateAt(known));
          known += 1;
        }
      };
      return { opened, tick };
    };

    it("tries at once, then after 60 s, then after twice as long, while the pool is busy, and the window stays typeable on the pool; the try after 480 s loads and serves and ends on the computer with every key once", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = await openAllOnPool("tries", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      await rig.poolAnswers(artifactId);
      await rig.triggerReturn({ sessionIndex: 2, explicit: false });
      rig.computerDies(rig.candidateAt(2));
      let diedAt = Date.now();

      // The pool is busy in every wait: a key, its answer, a change of state.
      const poolIsBusy = async (): Promise<void> => {
        rig.type(artifactId, word());
        await rig.poolSettles(artifactId);
        await rig.poolTaskStateChanges(artifactId);
        expect(rig.servingHostId()).toBe(POOL_HOST_ID);
        expect(rig.presentation().kind).toBe("ready");
      };
      const advanceTo = async (atMs: number): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(Math.max(0, atMs - Date.now()));
        });
      };
      // Each try ends before its snapshot. The wait before the next one is
      // none, then 60 s, then twice as long; the last one is left alone. The pool works
      // right after the death, which takes the clock a while; the test then
      // only looks, just before the try and just after it.
      const waits = [0, 60, 120, 240, 480];
      for (const [index, wait] of waits.entries()) {
        const opened = rig.spy.sessions.length;
        if (wait > 0) {
          await poolIsBusy();
          await advanceTo(diedAt + wait * 1000 - 2000);
          expect(
            rig.spy.sessions,
            `no try in wait ${String(index + 1)}`,
          ).toHaveLength(opened);
        }
        await advanceTo(diedAt + wait * 1000 + 3000);
        await waitFor(() => expect(rig.spy.sessions).toHaveLength(opened + 1));
        await rig.flush();
        expect(
          rig.spy.sessions,
          `one try in wait ${String(index + 1)}`,
        ).toHaveLength(opened + 1);
        if (index < waits.length - 1) {
          rig.computerDies(rig.candidateAt(opened));
          diedAt = Date.now();
        }
      }

      // The last try is left alone: it loads and serves.
      const lastIndex = rig.spy.sessions.length - 1;
      const last = rig.candidateAt(lastIndex);
      await rig.openCandidate(lastIndex);
      await rig.computerSeeds(last, artifactId);
      await rig.poolSettles(artifactId);
      await rig.computerTakesPoolSave(last, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(last, artifactId);
      expectKeysOnce(rig, artifactId);
    });

    it("starts a new try at once when the computer's connection recovers", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const readiness = { ready: false, listeners: new Set<() => void>() };
      remoteReadiness.override = readiness;
      const rig = await openAllOnPool("recovers", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const start = Date.now();
      await rig.triggerReturn({ sessionIndex: 2, explicit: false });
      const { tick } = failingTries(rig, start);
      rig.computerDies(rig.candidateAt(2));
      // The tries back off: after some of them the next one is far away.
      await advanceUntil(200_000, tick);
      const before = rig.spy.sessions.length;
      await advanceUntil(30_000, tick);
      expect(rig.spy.sessions.length, "no try in the wait").toBe(before);

      readiness.ready = true;
      act(() => {
        for (const listener of [...readiness.listeners]) listener();
      });
      await waitFor(() =>
        expect(rig.spy.sessions.length).toBeGreaterThan(before),
      );
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.shown(artifactId)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
      ]);
    });

    it("starts a new try at once when the connection recovers after the 15 s deadline, with the next try 60 s away", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const readiness = { ready: false, listeners: new Set<() => void>() };
      remoteReadiness.override = readiness;
      const rig = await openAllOnPool("recovers-late", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const seen = rig.presentations.length;
      await rig.triggerReturn({ sessionIndex: 2, explicit: false });
      // The first try dies at once; the second follows at once, and stays
      // alive without a snapshot until well past 15 s.
      rig.computerDies(rig.candidateAt(2));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await waitFor(() => expect(rig.spy.sessions).toHaveLength(4));
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(rig.spy.sessions, "the second try is alive").toHaveLength(4);
      rig.computerDies(rig.candidateAt(3));
      // The next try is 60 s away.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(rig.spy.sessions, "no try yet").toHaveLength(4);

      readiness.ready = true;
      act(() => {
        for (const listener of [...readiness.listeners]) listener();
      });
      await waitFor(() => expect(rig.spy.sessions).toHaveLength(5));
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.shown(artifactId)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
      ]);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
      expect(rig.presentations.slice(seen).join()).not.toMatch(
        /^(establishing|failed):/m,
      );
    });

    it("a session that had loaded and then ends is tried again after 15 s", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = await openAllOnPool("loaded-then-ends", 1);
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      expect(rig.servingHostId(), "loaded and not served").toBe(POOL_HOST_ID);
      rig.computerDies(computer);
      const ended = Date.now();
      await advanceUntil(13_000, null);
      expect(rig.spy.sessions, "not yet").toHaveLength(3);
      await advanceUntil(4_000, null);
      await waitFor(() => expect(rig.spy.sessions).toHaveLength(4));
      expect(Date.now() - ended).toBeGreaterThanOrEqual(15_000);
    });
  });
});
