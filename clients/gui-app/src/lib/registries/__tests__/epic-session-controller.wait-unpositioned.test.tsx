/**
 * The wait before a pool returns to a computer, for documents the pool's copy
 * states no position for. The wait looks only at documents whose pool copy
 * states a position. The others are not waited for, not opened in advance for
 * the proof, and never block or delay the move: they move as they did before
 * the wait, with a batch in flight carried to the computer. The registry, the
 * session controller, the stores and the runtime workers are the app's own;
 * only the servers' frames are scripted
 * (`test-support/epic-session-wait-rig.ts`).
 */
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  documentParagraphs,
  openWaitRig,
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  computerHoldsItsOwnHistory,
  expectTypedWordsOnce,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";

describe("documents the pool's copy states no position for", () => {
  useWaitRigHooks();

  const expectNeverReadOnly = (rig: WaitRig): void => {
    expect(rig.presentations.length).toBeGreaterThan(0);
    for (const seen of rig.presentations) {
      expect(seen).not.toMatch(/^(establishing|failed):/);
    }
  };

  it("a room document with a batch the pool has not answered, and a computer that is ready on the copy from before it with a history of its own: the batch is carried once and the window reads synced", async () => {
    const rig = await openWaitRig({
      name: "room-batch-unanswered",
      documentCount: 1,
      openDocumentCount: 1,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 0,
      statesPositions: { pool: false, computer: false },
    });
    const { artifactId } = rig.documents[0];
    computerHoldsItsOwnHistory(rig, artifactId, 9500);

    // X is sent to the pool, which holds its answer.
    rig.insert(artifactId, " w01");
    await rig.flush();
    expect(rig.poolTakes(artifactId), "X, sent and unanswered").toBe(1);

    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerSeeds(computer, artifactId);
    await rig.computerServes(computer, artifactId);

    expect(rig.shown(artifactId), "the window").toEqual([
      `${WAIT_RIG_BASE_TEXT} w01`,
    ]);
    expect(
      documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
      "the computer",
    ).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
    expectNeverReadOnly(rig);
  });

  it.each([
    {
      title: "no server states a position",
      statesPositions: { pool: false, computer: false },
    },
    {
      title: "only the computer states a position",
      statesPositions: { pool: false, computer: true },
    },
  ])(
    "a task whose documents have no position on the pool ($title): the window moves with no wait for the pool's answers, the computer's documents or its cloud, and every batch is carried once",
    async ({ statesPositions }) => {
      const rig = await openWaitRig({
        name: `only-unpositioned-${String(statesPositions.computer)}`,
        documentCount: 2,
        openDocumentCount: 2,
        newOnPoolCount: 0,
        deletedOnComputerCount: 0,
        withUnchangedParagraph: false,
        withoutPositionCount: 0,
        statesPositions,
      });
      for (const d of rig.documents) {
        rig.insert(d.artifactId, " w01");
        await rig.flush();
        expect(rig.poolTakes(d.artifactId), "a batch, unanswered").toBe(1);
        rig.type(d.artifactId, " w02");
      }

      // The pool answers nothing, the computer serves nothing, and its cloud
      // is lost.
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      rig.computerLosesCloud(computer);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));

      for (const d of rig.documents) {
        await rig.computerSeeds(computer, d.artifactId);
        await rig.computerServes(computer, d.artifactId);
      }
      for (const d of rig.documents) {
        expectTypedWordsOnce(rig, d.artifactId);
      }
      expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
      expectNeverReadOnly(rig);
    },
  );

  describe("a move the person asks for, in a task whose documents have no position", () => {
    const openExplicit = (name: string) =>
      openWaitRig({
        name,
        documentCount: 1,
        openDocumentCount: 1,
        newOnPoolCount: 0,
        deletedOnComputerCount: 0,
        withUnchangedParagraph: false,
        withoutPositionCount: 0,
        statesPositions: { pool: false, computer: false },
      });

    it("is typeable on the pool from its first moment, saved there, and ends on the computer with every key once", async () => {
      const rig = await openExplicit("explicit-room-typeable");
      const { artifactId } = rig.documents[0];
      rig.insert(artifactId, " w01");
      await rig.flush();
      expect(rig.poolTakes(artifactId), "a batch").toBe(1);
      await rig.poolAnswers(artifactId);
      const seen = rig.presentations.length;

      const computer = await rig.triggerReturn({
        sessionIndex: 2,
        explicit: true,
      });
      // The computer's first task snapshot has not arrived.
      expect(rig.presentation().kind).toBe("ready");
      rig.type(artifactId, " w02");
      await rig.poolSettles(artifactId);
      expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01 w02`]);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.presentations.slice(seen).join()).not.toMatch(
        /establishing|failed/,
      );

      await rig.openCandidate(computer.index);
      await rig.computerSeeds(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerTakesPoolSave(computer, artifactId);
      await rig.computerServes(computer, artifactId);
      expectTypedWordsOnce(rig, artifactId);
      expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
    });

    it("stays on the working pool, typeable and saved, with no failure card, when the computer's session dies", async () => {
      const rig = await openExplicit("explicit-room-refused");
      const { artifactId } = rig.documents[0];
      rig.insert(artifactId, " w01");
      await rig.flush();
      expect(rig.poolTakes(artifactId), "a batch").toBe(1);
      await rig.poolAnswers(artifactId);
      const seen = rig.presentations.length;

      const computer = await rig.triggerReturn({
        sessionIndex: 2,
        explicit: true,
      });
      rig.computerDies(computer);
      rig.type(artifactId, " w02");
      await rig.poolSettles(artifactId);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expect(rig.presentation().kind).toBe("ready");
      expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01 w02`]);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
      expect(rig.presentations.slice(seen).join()).not.toMatch(
        /establishing|failed/,
      );
    });
  });

  it("a task with one document that has a position and one that has none: the first is waited for, and the second never delays the move, whether its batch is unanswered or the computer does not serve it", async () => {
    const rig = await openWaitRig({
      name: "mixed",
      documentCount: 2,
      openDocumentCount: 2,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 1,
      statesPositions: { pool: true, computer: true },
    });
    const [positioned, unpositioned] = rig.documents.map((d) => d.artifactId);
    for (const d of rig.documents) {
      rig.insert(d.artifactId, " w01");
      await rig.flush();
      expect(rig.poolTakes(d.artifactId), "a batch, unanswered").toBe(1);
    }

    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });

    // The pool answers the positioned document and the computer is behind it.
    // The other document's batch stays unanswered and the computer never
    // serves it before the move.
    await rig.computerSeeds(computer, positioned);
    await rig.poolAnswers(positioned);
    rig.type(positioned, " w02");
    await rig.flush();
    expect(rig.servingHostId(), "the computer is behind the pool").toBe(
      POOL_HOST_ID,
    );

    await rig.computerTakesPoolSave(computer, positioned);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));

    await rig.computerServes(computer, positioned);
    await rig.computerSeeds(computer, unpositioned);
    await rig.computerServes(computer, unpositioned);
    for (const artifactId of [positioned, unpositioned]) {
      expectTypedWordsOnce(rig, artifactId);
    }
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
    expectNeverReadOnly(rig);
  });

  it("a task with one document that has a position and one that has none: while the first is paused, what is typed in the second still reaches the pool, and the first ends with every key once", async () => {
    const rig = await openWaitRig({
      name: "mixed-sending",
      documentCount: 2,
      openDocumentCount: 2,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 1,
      statesPositions: { pool: true, computer: true },
    });
    const [positioned, unpositioned] = rig.documents.map((d) => d.artifactId);
    for (const d of rig.documents) {
      rig.insert(d.artifactId, " w01");
      await rig.flush();
      expect(rig.poolTakes(d.artifactId), "a batch, unanswered").toBe(1);
    }
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });

    // The positioned document is paused: the computer serves it behind the
    // pool, and what is typed in it is queued.
    await rig.computerSeeds(computer, positioned);
    await rig.poolAnswers(positioned);
    rig.type(positioned, " w02");
    await rig.flush();
    expect(rig.poolTakes(positioned), "the paused document sends nothing").toBe(
      0,
    );

    // The other document goes on sending: its answer lets the next key out.
    await rig.poolAnswers(unpositioned);
    rig.type(unpositioned, " w02");
    await rig.flush();
    expect(rig.servingHostId(), "still waiting for the first").toBe(
      POOL_HOST_ID,
    );
    expect(
      rig.poolTakes(unpositioned),
      "typed during the pause, it reaches the pool",
    ).toBe(1);

    await rig.computerTakesPoolSave(computer, positioned);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, positioned);
    expectTypedWordsOnce(rig, positioned);
    expectNeverReadOnly(rig);
  });

  it("a pool answer that states no position, and the next one that does: the window waits for the computer to reach that position, then moves with every word once and synced", async () => {
    const rig = await openWaitRig({
      name: "answer-without-position",
      documentCount: 1,
      openDocumentCount: 1,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 0,
      statesPositions: { pool: true, computer: true },
    });
    const { artifactId } = rig.documents[0];
    const words = [" w01", " w02", " w03"];

    // Batch 1 is taken by the pool and not answered; a second key waits behind it.
    rig.insert(artifactId, words[0]);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "batch 1").toBe(1);
    rig.type(artifactId, words[1]);

    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });

    // The pool answers batch 1 with no position, which lets batch 2 out.
    await rig.poolAnswersWithoutPosition(artifactId);
    expect(
      rig.poolLaneOf(artifactId).updates,
      "batch 2 is sent to the pool",
    ).toHaveLength(2);

    // The computer serves from below the pool, and takes the save of batch 1
    // at position 11.
    await rig.computerSeeds(computer, artifactId);
    rig.type(artifactId, words[2]);
    await rig.flush();
    expect(rig.servingHostId(), "batch 2 is unanswered").toBe(POOL_HOST_ID);
    await rig.computerTakesPoolSaveAt(computer, artifactId, 11);
    expect(rig.servingHostId(), "batch 2 is still unanswered").toBe(
      POOL_HOST_ID,
    );

    // The pool answers batch 2 at position 12. That position covers batch 1,
    // so the computer at 11 is still behind.
    expect(rig.poolTakes(artifactId), "batch 2").toBe(1);
    await rig.poolAnswers(artifactId);
    await rig.flush();
    expect(rig.servingHostId(), "the computer is at 11, below 12").toBe(
      POOL_HOST_ID,
    );
    expect(rig.shown(artifactId), "typeable on the pool").toEqual([
      `${WAIT_RIG_BASE_TEXT}${words.join("")}`,
    ]);
    expect(rig.hasUnsyncedEdits()).toBe(true);

    // The computer reaches 12: the window moves.
    await rig.computerTakesPoolSaveAt(computer, artifactId, 12);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);

    expectTypedWordsOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
    expectNeverReadOnly(rig);
  });
});
