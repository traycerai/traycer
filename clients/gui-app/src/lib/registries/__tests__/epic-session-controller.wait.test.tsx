/**
 * The wait before a pool returns to a computer: the window finishes with the
 * pool, then moves, and every word has one owner. The registry, the session
 * controller, the stores and the runtime workers are the app's own; only the
 * servers' frames are scripted (`test-support/epic-session-wait-rig.ts`).
 *
 * The pool answers late, and the computer takes in the pool's save later
 * still. A person types without a pause through all of it.
 */
import { describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import {
  documentParagraphs,
  openWaitRig,
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
  WAIT_RIG_UNCHANGED_TEXT,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyWords,
  openPositionedWait,
  openAllOnPool,
  sendFirstBatch,
  keyAll,
  expectNeverReadOnly,
  expectKeysOnce,
  expectEveryWordOnce,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";

describe("the wait before a pool returns to a computer", () => {
  useWaitRigHooks();

  it.each([1, 3])(
    "typing without a pause through the return ends with every key once, in %i document(s)",
    async (documentCount) => {
      const rig = await openAllOnPool(
        `typing-${String(documentCount)}`,
        documentCount,
      );
      const word = keyWords();
      await sendFirstBatch(rig, word);
      keyAll(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      keyAll(rig, word);
      for (const d of rig.documents) {
        await rig.computerSeeds(computer, d.artifactId);
        keyAll(rig, word);
      }
      // The pool answers late, and the computer takes in its save later still.
      for (const d of rig.documents) {
        await rig.poolAnswers(d.artifactId);
        keyAll(rig, word);
      }
      for (const d of rig.documents) {
        await rig.computerTakesPoolSave(computer, d.artifactId);
        keyAll(rig, word);
      }
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      for (const d of rig.documents) {
        await rig.computerServes(computer, d.artifactId);
      }
      expectEveryWordOnce(rig, []);
      expectNeverReadOnly(rig);
    },
  );

  it("another person's words, on the pool and then in the computer's copy, count once beside the person's own", async () => {
    const rig = await openAllOnPool("other-person", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    keyAll(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.otherPersonTypesOnPool(artifactId, "someone else's line");
    keyAll(rig, word);
    await rig.poolAnswers(artifactId);
    keyAll(rig, word);
    await rig.computerTakesPoolSave(computer, artifactId);
    keyAll(rig, word);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectEveryWordOnce(rig, ["someone else's line"]);
  });

  it("opens every open document on the computer before moving, and stops sending to the pool once it serves them", async () => {
    const rig = await openAllOnPool("pause", 3);
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    for (const d of rig.documents) {
      await rig.computerLane(computer, d.artifactId);
    }
    expect(rig.servingHostId(), "still the pool").toBe(POOL_HOST_ID);
    for (const d of rig.documents) {
      await rig.computerSeeds(computer, d.artifactId);
    }
    expect(rig.servingHostId(), "the computer is behind").toBe(POOL_HOST_ID);

    // The pool answers the batch in flight. The computer is behind, so the
    // keys typed now are queued, not sent: the typing is never refused.
    for (const d of rig.documents) await rig.poolAnswers(d.artifactId);
    keyAll(rig, word);
    await rig.flush();
    for (const d of rig.documents) {
      expect(rig.poolTakes(d.artifactId), "sent to the pool").toBe(0);
      expect(rig.shown(d.artifactId), "typed").toEqual([
        `${WAIT_RIG_BASE_TEXT}${d.typed}`,
      ]);
    }
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.hasUnsyncedEdits()).toBe(true);
    expectNeverReadOnly(rig);
  });

  it("moves only when the pool has answered and the computer holds what it confirmed", async () => {
    const rig = await openAllOnPool("gates", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    // The computer holds the saved text before the pool has said it did.
    await rig.computerTakesPoolSave(computer, artifactId);
    keyAll(rig, word);
    await rig.flush();
    expect(rig.servingHostId(), "the pool has not answered").toBe(POOL_HOST_ID);
    await rig.poolAnswers(artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectEveryWordOnce(rig, []);
  });

  it("waits the same for a move the person asked for", async () => {
    const rig = await openAllOnPool("explicit", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({ sessionIndex: 2, explicit: true });
    await rig.computerSeeds(computer, artifactId);
    keyAll(rig, word);
    expect(rig.servingHostId(), "the pool serves and has not answered").toBe(
      POOL_HOST_ID,
    );
    await rig.poolAnswers(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectEveryWordOnce(rig, []);
  });

  it("a slow computer is waited for: the time limit never moves the window or changes a word, and typing without a pause still ends the wait", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openAllOnPool("slow", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    await rig.poolAnswers(artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);

    // The computer serves the document and never takes in the pool's save,
    // for far longer than the deadline. A key every ten seconds, and the pool
    // answers whatever it is sent.
    for (
      let elapsed = 0;
      elapsed < ESTABLISHING_DEADLINE_MS * 6;
      elapsed += 10_000
    ) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      rig.type(artifactId, word());
      await rig.flush();
      if (rig.poolTakes(artifactId) > 0) await rig.poolAnswers(artifactId);
      expect(rig.servingHostId(), `${String(elapsed)} ms`).toBe(POOL_HOST_ID);
    }
    expect(rig.shown(artifactId)).toEqual([
      `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
    ]);
    expectNeverReadOnly(rig);

    // The computer comes round, while the person is still typing. A time
    // limit may have started a new try: the computer then serves that one.
    const latest =
      rig.spy.sessions.length > 3
        ? await rig.openCandidate(rig.spy.sessions.length - 1)
        : computer;
    if (latest !== computer) await rig.computerSeeds(latest, artifactId);
    rig.type(artifactId, word());
    await rig.poolSettles(artifactId);
    await rig.computerTakesPoolSave(latest, artifactId);
    rig.type(artifactId, word());
    await rig.poolSettles(artifactId);
    // Each answer lets the next batch out, so the computer takes in the pool's
    // save once more after the last one.
    await rig.computerTakesPoolSave(latest, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(latest, artifactId);
    expectKeysOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  it("each pause of sending lasts 30 s: the second and the third pause of one return, with the same computer, are no longer than the first, and sending goes on after each", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openAllOnPool("pauses", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    // A batch is in flight, and the pool does not answer it until a pause is on.
    await sendFirstBatch(rig, word);
    const sent = () => rig.poolLaneOf(artifactId).updates.length;
    const moveClock = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    for (const [index, pause] of ["first", "second", "third"].entries()) {
      if (index === 0) {
        // The computer serves the document: the pause starts.
        await rig.computerSeeds(computer, artifactId);
      } else {
        // The pool answers the batch the last pause let out, and the person
        // goes on typing, so there is a batch in flight again. The computer's
        // copy then takes in the pool's save: the next pause starts, with the
        // same computer.
        rig.poolTakes(artifactId);
        await rig.poolAnswers(artifactId);
        rig.type(artifactId, word());
        await rig.flush();
        await rig.computerTakesPoolSave(computer, artifactId);
      }
      // A key typed now waits behind the batch in flight.
      rig.type(artifactId, word());
      await rig.flush();
      const before = sent();
      // The pool takes the batch in flight and answers it at 29 s: the pause
      // still holds the key back.
      rig.poolTakes(artifactId);
      await moveClock(29_000);
      await rig.poolAnswers(artifactId);
      await rig.flush();
      expect(sent(), `the ${pause} pause holds the key at 29 s`).toBe(before);
      await moveClock(2_000);
      await rig.flush();
      expect(sent(), `sending goes on after the ${pause} pause`).toBe(
        before + 1,
      );
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expectNeverReadOnly(rig);
    }
    expect(rig.spy.sessions, "one return, one computer session").toHaveLength(
      3,
    );
  });

  it("a document made on the pool a moment ago keeps the window on the pool until the computer's records have it and it serves it", async () => {
    const rig = await openPositionedWait("new-on-pool", 2, 1);
    const [a, b] = rig.documents;
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, a.artifactId);
    await rig.computerRefusesUnknown(computer, b.artifactId);
    await rig.poolAnswers(a.artifactId);
    await rig.poolAnswers(b.artifactId);
    await rig.computerTakesPoolSave(computer, a.artifactId);
    expect(
      rig.servingHostId(),
      "the computer cannot show the new document",
    ).toBe(POOL_HOST_ID);

    // The window stays typeable and saving on the pool.
    rig.type(b.artifactId, word());
    await rig.poolSettles(b.artifactId);
    expect(rig.shown(b.artifactId)).toEqual([
      `${WAIT_RIG_BASE_TEXT}${b.typed}`,
    ]);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expectNeverReadOnly(rig);

    // A little later the computer's records have it, and it serves it.
    await rig.computerLearnsRecord(computer, b.artifactId);
    await rig.computerSeeds(computer, b.artifactId);
    await rig.poolSettles(b.artifactId);
    expect(rig.servingHostId(), "the computer is behind on it").toBe(
      POOL_HOST_ID,
    );
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    for (const d of rig.documents) {
      await rig.computerServes(computer, d.artifactId);
      expectKeysOnce(rig, d.artifactId);
    }
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  // Row 43, the part that is wait's: the pool keeps serving its own copy, with
  // the answered word in it. Only the computer's copy lacks the word, and never
  // gets it.
  it("a computer that never holds a word the pool answered: the window does not move, shows the word once, and goes on sending and saving on the pool", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openAllOnPool("computer-lacks-word", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    await rig.poolAnswers(artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);

    // Past every time limit, a key every ten seconds; the computer never gets
    // the word, and the pool takes and answers every batch it is sent.
    for (
      let elapsed = 0;
      elapsed < ESTABLISHING_DEADLINE_MS * 6;
      elapsed += 10_000
    ) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.servingHostId(), `${String(elapsed)} ms`).toBe(POOL_HOST_ID);
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS * 4);
    });
    await rig.poolSettles(artifactId);

    const d = rig.doc(artifactId);
    expect(rig.servingHostId(), "the computer never holds the word").toBe(
      POOL_HOST_ID,
    );
    const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`];
    expect(rig.shown(artifactId), "the word, once").toEqual(everything);
    expect(documentParagraphs(artifactId, d.poolDoc), "the pool").toEqual(
      everything,
    );
    expect(rig.hasUnsyncedEdits(), "the pool has everything").toBe(false);
    expectNeverReadOnly(rig);
  });

  it("a document opened during the wait is one more to wait for", async () => {
    const rig = await openWaitRig({
      name: "opened-during",
      documentCount: 2,
      openDocumentCount: 1,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      statesPositions: { pool: true, computer: true },
      withoutPositionCount: 0,
    });
    const [a, b] = rig.documents;
    const word = keyWords();
    rig.insert(a.artifactId, word());
    await rig.flush();
    expect(rig.poolTakes(a.artifactId)).toBe(1);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, a.artifactId);
    expect(rig.servingHostId(), "the pool has not answered").toBe(POOL_HOST_ID);

    await rig.openDocument(b.artifactId);
    rig.insert(b.artifactId, word());
    await rig.flush();
    expect(rig.poolTakes(b.artifactId)).toBe(1);
    await rig.poolAnswers(a.artifactId);
    await rig.computerTakesPoolSave(computer, a.artifactId);
    // The first document is served and proved. The second is not.
    expect(rig.servingHostId(), "the new document is owed").toBe(POOL_HOST_ID);
    await rig.poolAnswers(b.artifactId);
    await rig.computerSeeds(computer, b.artifactId);
    expect(rig.servingHostId(), "the computer is behind on it").toBe(
      POOL_HOST_ID,
    );
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    for (const d of rig.documents) {
      await rig.computerServes(computer, d.artifactId);
      expectKeysOnce(rig, d.artifactId);
    }
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  it("a document closed during the wait still has its batch answered before the pool is dropped", async () => {
    const rig = await openAllOnPool("closed-during", 2);
    const [a, b] = rig.documents;
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, a.artifactId);
    await rig.closeDocument(b.artifactId);
    await rig.poolAnswers(a.artifactId);
    await rig.computerTakesPoolSave(computer, a.artifactId);
    expect(
      rig.servingHostId(),
      "the closed document's batch is unanswered",
    ).toBe(POOL_HOST_ID);
    await rig.poolAnswers(b.artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, a.artifactId);
    expectKeysOnce(rig, a.artifactId);
    expect(documentParagraphs(b.artifactId, b.poolDoc)).toEqual([
      `${WAIT_RIG_BASE_TEXT}${b.typed}`,
    ]);
    await rig.computerSeeds(computer, b.artifactId);
    await rig.computerTakesPoolSave(computer, b.artifactId);
    expect(documentParagraphs(b.artifactId, b.computerDoc)).toEqual([
      `${WAIT_RIG_BASE_TEXT}${b.typed}`,
    ]);
    expect(rig.hasUnsyncedEdits()).toBe(false);

    expect(
      computer.session.bodyLanes
        .filter((lane) => lane.artifactId === b.artifactId)
        .flatMap((lane) => lane.updates),
    ).toHaveLength(0);
    expect(documentParagraphs(b.artifactId, b.computerDoc)).toEqual([
      `${WAIT_RIG_BASE_TEXT}${b.typed}`,
    ]);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
  });

  describe("a document the computer will not serve does not keep the task from moving", () => {
    const refusals: readonly [
      string,
      (
        rig: WaitRig,
        computer: WaitRigComputer,
        artifactId: string,
      ) => Promise<void>,
    ][] = [
      [
        "deleted",
        async (rig, computer, id) => {
          await rig.computerRecordsDeleted(computer, id);
          await rig.computerRefusesUnknown(computer, id);
        },
      ],
      [
        "no access",
        (rig, computer, id) =>
          rig.computerCannotServe(computer, id, "bodyUnavailable"),
      ],
      [
        "read-only role",
        (rig, computer, id) => rig.computerSeedsReadOnly(computer, id),
      ],
    ];
    it.each(refusals)("%s", async (name, refuse) => {
      const rig = await openAllOnPool(
        `refused-${name.replaceAll(" ", "-")}`,
        2,
      );
      const [a, b] = rig.documents;
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, a.artifactId);
      await refuse(rig, computer, b.artifactId);
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );
      await rig.poolAnswers(a.artifactId);
      await rig.poolAnswers(b.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, a.artifactId);
      expectKeysOnce(rig, a.artifactId);
      expect(documentParagraphs(b.artifactId, b.poolDoc)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${b.typed}`,
      ]);
    });
  });

  describe("a computer that loses its cloud holding the pool's word", () => {
    it.each([
      ["", false],
      [", while the chat the person created is being read", true],
    ])(
      "the window stays on the pool, typeable and saving, until the cloud is back%s",
      async (_title, parked) => {
        const rig = await openAllOnPool(`cloud-loss-${String(parked)}`, 1);
        const { artifactId } = rig.documents[0];
        const word = keyWords();
        await sendFirstBatch(rig, word);
        if (parked) {
          await rig.poolAnswers(artifactId);
          await rig.holdChatCreation();
        }
        const computer = await rig.beginReturn({
          sessionIndex: 2,
          explicit: false,
        });
        await rig.computerSeeds(computer, artifactId);
        if (parked) {
          // The move starts on the computer's save, and reads the chat from the
          // pool; the read waits.
          rig.parkPoolReads();
          await rig.computerTakesPoolSave(computer, artifactId);
          rig.computerLosesCloud(computer);
          await rig.releasePoolReads();
        } else {
          await rig.computerTakesPoolSave(computer, artifactId);
          expect(rig.servingHostId(), "the pool has not answered").toBe(
            POOL_HOST_ID,
          );
          rig.computerLosesCloud(computer);
          await rig.flush();
          await rig.poolAnswers(artifactId);
        }
        expect(rig.servingHostId(), "the computer has no cloud").toBe(
          POOL_HOST_ID,
        );

        rig.type(artifactId, word());
        await rig.poolSettles(artifactId);
        expect(rig.servingHostId()).toBe(POOL_HOST_ID);
        expect(rig.shown(artifactId)).toEqual([
          `${WAIT_RIG_BASE_TEXT}${rig.doc(artifactId).typed}`,
        ]);
        expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
        expectNeverReadOnly(rig);

        rig.computerCloudBack(computer);
        await rig.computerTakesPoolSave(computer, artifactId);
        await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
        await rig.computerServes(computer, artifactId);
        expectKeysOnce(rig, artifactId);
        expect(rig.hasUnsyncedEdits()).toBe(false);
        if (parked) {
          expect(
            rig.registry.peek(rig.epicId)?.store.getState()
              .holdsPendingChatCreations,
            "the chat the person created is carried",
          ).toBe(true);
        }
      },
    );
  });

  describe("a document the computer lists only among its deleted documents", () => {
    it.each([
      ["the computer refuses it", true],
      ["no refusal ever comes, as from a computer with an older host", false],
    ])("does not keep the others from moving: %s", async (name, refuses) => {
      const rig = await openWaitRig({
        name: `deleted-at-snapshot-${String(refuses)}`,
        documentCount: 2,
        openDocumentCount: 2,
        newOnPoolCount: 0,
        deletedOnComputerCount: 1,
        withUnchangedParagraph: false,
        statesPositions: { pool: true, computer: true },
        withoutPositionCount: 0,
      });
      expect(name.length).toBeGreaterThan(0);
      const [a, b] = rig.documents;
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      if (refuses) await rig.computerRefusesUnknown(computer, b.artifactId);
      await rig.computerSeeds(computer, a.artifactId);
      rig.type(a.artifactId, word());
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );
      await rig.poolAnswers(a.artifactId);
      await rig.poolAnswers(b.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, a.artifactId);
      expectKeysOnce(rig, a.artifactId);
      expect(documentParagraphs(b.artifactId, b.poolDoc)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${b.typed}`,
      ]);
    });
  });

  it.each(["deletion first", "answer first"] as const)(
    "a document deleted on the pool, its news arriving with the pool's late answer to its batch (%s), keeps nothing from moving and sends nothing of it to the computer",
    async (order) => {
      const rig = await openAllOnPool(
        `deleted-with-answer-${order.replace(" ", "-")}`,
        2,
      );
      const [a, b] = rig.documents;
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, a.artifactId);
      rig.type(a.artifactId, word());
      await rig.poolDeletesAndAnswers(b.artifactId, order);
      await rig.computerRecordsDeleted(computer, b.artifactId);
      expect(rig.servingHostId(), "A is not answered").toBe(POOL_HOST_ID);
      await rig.poolAnswers(a.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, a.artifactId);
      expectKeysOnce(rig, a.artifactId);
      for (const lane of computer.session.bodyLanes) {
        if (lane.artifactId === b.artifactId) {
          expect(lane.updates, "sent to the computer").toHaveLength(0);
        }
      }
    },
  );

  it("a computer that goes away right after the return, with new typing queued: the pool serves again and the document ends on the pool with every key once", async () => {
    const rig = await openAllOnPool("second-move", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    await rig.poolAnswers(artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));

    // New typing, and the computer takes none of it.
    keyAll(rig, word);
    keyAll(rig, word);
    await rig.flush();
    rig.computerGoesAway();
    await rig.poolServesAgain(3);
    await waitFor(() => expect(rig.servingHostId()).toBe(POOL_HOST_ID));
    await rig.poolSettles(artifactId);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
    const d = rig.doc(artifactId);
    const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`];
    expect(rig.shown(artifactId), "the window").toEqual(everything);
    expect(documentParagraphs(artifactId, d.poolDoc), "the pool").toEqual(
      everything,
    );
  });

  it("a key typed in the very step in which the window moves lands once, with a pool that stays healthy", async () => {
    const rig = await openAllOnPool("key-at-the-move", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    await rig.poolAnswers(artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.computerTakesPoolSaveWhileTyping(computer, artifactId, {
      before: word(),
      after: word(),
    });
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectKeysOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  describe("another window of the same person, typing while it returns too", () => {
    const otherLine = "line the other window wrote on the computer";

    it("a paragraph nobody changes stands between us: the window moves, and every line and key is once", async () => {
      const rig = await openWaitRig({
        name: "other-window-apart",
        documentCount: 1,
        openDocumentCount: 1,
        newOnPoolCount: 0,
        deletedOnComputerCount: 0,
        withUnchangedParagraph: true,
        statesPositions: { pool: true, computer: true },
        withoutPositionCount: 0,
      });
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      keyAll(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, artifactId);
      // The other window's line is on the computer, after the paragraph, and
      // never reaches the pool.
      await rig.otherWindowTypesOnComputer(computer, artifactId, otherLine);
      keyAll(rig, word);
      await rig.poolAnswers(artifactId);
      await rig.computerTakesPoolSave(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      const d = rig.doc(artifactId);
      const everything = [
        `${WAIT_RIG_BASE_TEXT}${d.typed}`,
        WAIT_RIG_UNCHANGED_TEXT,
        otherLine,
      ];
      expect(rig.shown(artifactId), "the window").toEqual(everything);
      expect(
        documentParagraphs(artifactId, d.computerDoc),
        "the computer",
      ).toEqual(everything);
      expect(documentParagraphs(artifactId, d.poolDoc), "the pool").toEqual(
        d.poolFirstBatch,
      );
      expect(rig.hasUnsyncedEdits()).toBe(false);
    });
  });

  it("a connection to the pool that breaks with a batch unanswered, and the batch sent again on the new one, still ends with every key once", async () => {
    const rig = await openAllOnPool("pool-reconnects", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    keyAll(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.poolConnectionBreaks(artifactId);
    await rig.poolSettles(artifactId);
    keyAll(rig, word);
    await rig.computerTakesPoolSave(computer, artifactId);
    await rig.poolSettles(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectKeysOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  // GUARDS: these pass on the base, and the brief says nothing changes.
  describe("nothing changes for", () => {
    it("a pool that is lost while the window waits: the move is today's, with no wait for an answer that cannot come", async () => {
      const rig = await openAllOnPool("pool-lost", 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, artifactId);
      rig.poolDies();
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      expect(rig.presentation().kind).toBe("ready");
    });

    it("a window with nothing owed: it moves once the computer serves the document", async () => {
      const rig = await openAllOnPool("nothing-owed", 1);
      const { artifactId } = rig.documents[0];
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      expect(rig.shown(artifactId)).toEqual([WAIT_RIG_BASE_TEXT]);
      expect(rig.hasUnsyncedEdits()).toBe(false);
      expectNeverReadOnly(rig);
    });
  });
});
