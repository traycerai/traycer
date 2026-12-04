/**
 * A planned return from the pool to the computer, on the chain, and the
 * document's own connection to the pool breaks for a moment with a word sent.
 * It comes back with a whole copy that has the word and states a position
 * above the one the window waited for. The window waits for that position,
 * moves, has the word once and reads synced. A whole copy from a computer, and
 * an update to a connected window, settle nothing by position. Servers are
 * scripted (`test-support/epic-session-wait-rig.ts`).
 */
import { describe, expect, it } from "vitest";
import { act, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  documentParagraphs,
  openWaitRig,
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { expectTypedWordsOnce } from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";

describe("a whole copy from the pool, and what it settles", () => {
  useWaitRigHooks();

  const open = (name: string): Promise<WaitRig> =>
    openWaitRig({
      name,
      documentCount: 1,
      openDocumentCount: 1,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 0,
      statesPositions: { pool: true, computer: true },
    });

  /** The pool answered the first word; the pool stands at 11, the computer at 5. */
  const answeredFirstWord = async (rig: WaitRig, artifactId: string) => {
    rig.insert(artifactId, " w01");
    await rig.flush();
    expect(rig.poolTakes(artifactId), "w01, sent").toBe(1);
    await rig.poolAnswers(artifactId);
  };

  /**
   * The return has begun, the computer holds the pool's text at 11 and has not
   * served it yet, and a word is sent.
   */
  const wordSent = async (name: string) => {
    const rig = await open(name);
    const { artifactId } = rig.documents[0];
    await answeredFirstWord(rig, artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    rig.computerAlreadyHolds(artifactId);
    rig.insert(artifactId, " w02");
    await rig.flush();
    return { rig, artifactId, computer };
  };

  /** The pool's copy is at 13; the computer, served at 11, is behind it. */
  const expectMovesOnceTheComputerReaches13 = async (
    rig: WaitRig,
    artifactId: string,
    computer: WaitRigComputer,
    seeded: boolean,
  ) => {
    if (!seeded) await rig.computerSeeds(computer, artifactId);
    expect(rig.servingHostId(), "the computer is at 11, the pool at 13").toBe(
      POOL_HOST_ID,
    );
    await rig.computerTakesPoolSaveAt(computer, artifactId, 13);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectTypedWordsOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
  };

  it.each(["breaks", "closes"] as const)(
    "a connection to the pool that %s with a word sent and comes back with a copy that has it at 13: the window waits for the computer to reach 13, moves, has the word once and reads synced",
    async (how) => {
      const { rig, artifactId, computer } = await wordSent(`pool-copy-${how}`);
      await rig.poolConnectionReturnsAt(artifactId, {
        how,
        position: 13,
        beforeReturn: null,
        afterEach: null,
      });
      await expectMovesOnceTheComputerReaches13(
        rig,
        artifactId,
        computer,
        false,
      );
    },
  );

  it("the worker's messages about the copy, released one at a time with the computer already serving 11, never move the window to the computer behind 13", async () => {
    const { rig, artifactId, computer } = await wordSent("pool-copy-singly");
    let steps = 0;
    await rig.poolConnectionReturnsAt(artifactId, {
      how: "breaks",
      position: 13,
      beforeReturn: () => rig.computerSeeds(computer, artifactId),
      afterEach: () => {
        steps += 1;
        expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      },
    });
    expect(steps).toBeGreaterThan(0);
    await expectMovesOnceTheComputerReaches13(rig, artifactId, computer, true);
  });

  it("guard: a whole copy from a computer, with a word it took and did not answer, reads synced and gives the word no position", async () => {
    const rig = await open("computer-copy");
    const { artifactId } = rig.documents[0];
    await answeredFirstWord(rig, artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);

    // w02 reaches the computer, which saves it; its answer is lost, and its
    // connection returns with a whole copy that has it.
    rig.insert(artifactId, " w02");
    await rig.flush();
    const lane = await rig.computerLane(computer, artifactId);
    const d = rig.doc(artifactId);
    for (const { update } of lane.updates) Y.applyUpdate(d.computerDoc, update);
    act(() =>
      lane.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    await rig.flush();
    act(() => lane.callbacks.onConnectionStatus("open", null, null, null));
    await rig.computerSeeds(computer, artifactId);

    expectTypedWordsOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
    // The word was sent to the computer and is confirmed in the archive, and
    // the confirmation states no position.
    expect(
      lane.updates.some(({ update }) =>
        new TextDecoder().decode(update).includes("w02"),
      ),
      "w02 was sent to the computer",
    ).toBe(true);
    const archived =
      rig.registry.peek(rig.epicId)?.readAcknowledgedBodyCarry?.(artifactId) ??
      [];
    expect(archived.length, "w02 is confirmed in the archive").toBeGreaterThan(
      0,
    );
    expect(archived.map((entry) => entry.publishedSeq)).toEqual(
      archived.map(() => null),
    );
  });

  it("guard: an update that states a position confirms nothing: with the computer at that position the window still waits for the pool's answer to its word, then moves with every word once", async () => {
    const rig = await open("update-confirms-nothing");
    const { artifactId } = rig.documents[0];
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    rig.computerAlreadyHolds(artifactId);
    rig.insert(artifactId, " w02");
    await rig.flush();

    // Another person's line reaches the window at 13; the pool has not taken w02.
    await rig.otherPersonTypesOnPoolAt(artifactId, "someone else's line", 13);
    await rig.computerSeeds(computer, artifactId);
    await rig.computerTakesPoolSaveAt(computer, artifactId, 13);
    expect(rig.servingHostId(), "w02 is not answered").toBe(POOL_HOST_ID);
    expect(rig.hasUnsyncedEdits(), "w02 is not answered").toBe(true);

    expect(rig.poolTakes(artifactId), "w02, sent").toBe(1);
    await rig.poolAnswers(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);

    const everything = [`${WAIT_RIG_BASE_TEXT} w02`, "someone else's line"];
    expect(rig.shown(artifactId), "the window").toEqual(everything);
    expect(
      documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
      "the computer",
    ).toEqual(everything);
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
  });
});
