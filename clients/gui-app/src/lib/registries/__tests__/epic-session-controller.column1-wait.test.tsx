/**
 * The wait before a pool returns to a computer: the window finishes with the
 * pool, then moves, and every word has one owner. The registry, the session
 * controller, the stores and the runtime workers are the app's own; only the
 * servers' frames are scripted (`test-support/column1-wait-rig.ts`).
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
  openColumn1WaitRig,
  useColumn1WaitHooks,
  WAIT_RIG_BASE_TEXT,
  type Column1WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/column1-wait-rig";

const COMPUTER = "host-a";

describe("the wait before a pool returns to a computer", () => {
  useColumn1WaitHooks();

  /** A fixed-width word no other key of the run repeats. */
  const keyWords = () => {
    let count = 0;
    return () => {
      count += 1;
      return ` w${String(count).padStart(2, "0")}`;
    };
  };

  const openColumnWait = (
    name: string,
    documentCount: number,
    newOnPoolCount: number,
  ) =>
    openColumn1WaitRig({
      name,
      documentCount,
      openDocumentCount: documentCount,
      newOnPoolCount,
    });
  const open = (name: string, documentCount: number) =>
    openColumnWait(name, documentCount, 0);

  /** The first batch of every document: one insertion, taken, not answered. */
  async function sendFirstBatch(
    rig: Column1WaitRig,
    word: () => string,
  ): Promise<void> {
    for (const d of rig.documents) rig.insert(d.artifactId, word());
    await rig.flush();
    for (const d of rig.documents) {
      expect(rig.poolTakes(d.artifactId), "the first batch").toBe(1);
    }
  }

  const keyAll = (rig: Column1WaitRig, word: () => string): void => {
    for (const d of rig.documents) rig.type(d.artifactId, word());
  };

  /** The tab was never given a read-only presentation. */
  const expectNeverReadOnly = (rig: Column1WaitRig): void => {
    expect(rig.presentations.length).toBeGreaterThan(0);
    for (const seen of rig.presentations) {
      expect(seen).not.toMatch(/^(establishing|failed):/);
    }
  };

  /** What the window and the computer's copy hold of a document, once each key. */
  const expectKeysOnce = (rig: Column1WaitRig, artifactId: string): void => {
    const d = rig.doc(artifactId);
    const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`];
    expect(rig.shown(artifactId), "the window").toEqual(everything);
    expect(
      documentParagraphs(artifactId, d.computerDoc),
      "the computer",
    ).toEqual(everything);
  };

  /**
   * Every key once in the window and in the computer's copy; the pool holds
   * what it was sent and the computer was sent none of it; the window reads
   * synced. `others` are paragraphs another person wrote, in every copy.
   */
  function expectEveryWordOnce(
    rig: Column1WaitRig,
    others: readonly string[],
  ): void {
    for (const d of rig.documents) {
      const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`, ...others];
      expect(rig.shown(d.artifactId), "the window").toEqual(everything);
      expect(
        documentParagraphs(d.artifactId, d.computerDoc),
        "the computer",
      ).toEqual(everything);
      expect(documentParagraphs(d.artifactId, d.poolDoc), "the pool").toEqual([
        ...(d.poolFirstBatch ?? []),
        ...others,
      ]);
      expect(
        rig.poolLaneOf(d.artifactId).updates,
        "sent to the pool",
      ).toHaveLength(1);
    }
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
  }

  it.each([1, 3])(
    "typing without a pause through the return ends with every key once, in %i document(s)",
    async (documentCount) => {
      const rig = await open(`typing-${String(documentCount)}`, documentCount);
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
    const rig = await open("other-person", 1);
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
    const rig = await open("pause", 3);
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
    const rig = await open("gates", 1);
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
    const rig = await open("explicit", 1);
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

  describe("when the computer cannot take in the pool's save", () => {
    const failures: readonly [
      string,
      (rig: Column1WaitRig, computer: WaitRigComputer) => void,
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
        const rig = await open(`fails-${name.replaceAll(" ", "-")}`, 1);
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

  it("a slow computer is waited for: the time limit never moves the window or changes a word, and typing without a pause still ends the wait", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await open("slow", 1);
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
    await rig.flush();
    if (rig.poolTakes(artifactId) > 0) await rig.poolAnswers(artifactId);
    await rig.computerTakesPoolSave(latest, artifactId);
    rig.type(artifactId, word());
    await rig.flush();
    if (rig.poolTakes(artifactId) > 0) await rig.poolAnswers(artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(latest, artifactId);
    expectKeysOnce(rig, artifactId);
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  it("a document made on the pool a moment ago keeps the window on the pool until the computer's records have it and it serves it", async () => {
    const rig = await openColumnWait("new-on-pool", 2, 1);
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

  it("a document that moves from its room to the chain during the return keeps every key once", async () => {
    const rig = await open("to-the-chain", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    // The pool applied the first batch and answered it. The second batch is
    // sent, and the pool never applies it.
    await rig.poolAnswers(artifactId);
    rig.type(artifactId, word());
    await rig.flush();
    expect(rig.poolLaneOf(artifactId).updates, "the second batch").toHaveLength(
      2,
    );
    keyAll(rig, word);

    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    keyAll(rig, word);
    // The pool serves the document again under a new identity, with the
    // answered batch in it and the unapplied one neither answered nor in it.
    await rig.poolReseeds(artifactId, null);
    expect(rig.servingHostId(), "the window is still on the pool").toBe(
      POOL_HOST_ID,
    );
    keyAll(rig, word);
    await rig.poolSettles(artifactId);
    await rig.computerSeeds(computer, artifactId);
    keyAll(rig, word);
    await rig.poolSettles(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, artifactId);
    expectKeysOnce(rig, artifactId);
    const d = rig.doc(artifactId);
    expect(
      `${WAIT_RIG_BASE_TEXT}${d.typed}`.startsWith(
        documentParagraphs(artifactId, d.poolDoc)[0],
      ),
      "the pool holds a part of it, once",
    ).toBe(true);
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  // A known open gap (row 43): the pool's new copy lacks a word it answered.
  // Whether the window repairs that is not asked here.
  it("a chain copy that lacks a word the pool had answered: the window does not move, drops nothing and goes on sending to the pool", async () => {
    const rig = await open("chain-lacks-word", 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const answered = rig.doc(artifactId).typed;
    await rig.poolAnswers(artifactId);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.poolReseeds(artifactId, answered);
    rig.type(artifactId, word());
    await rig.poolSettles(artifactId);
    await rig.computerSeeds(computer, artifactId);
    rig.type(artifactId, word());
    await rig.poolSettles(artifactId);
    await rig.computerTakesPoolSave(computer, artifactId);
    await rig.poolSettles(artifactId);

    const d = rig.doc(artifactId);
    expect(rig.servingHostId(), "the computer never holds the word").toBe(
      POOL_HOST_ID,
    );
    const shown = rig.shown(artifactId).join("\n");
    expect(shown.split(answered).length - 1, "the word, once").toBe(1);
    const poolText = documentParagraphs(artifactId, d.poolDoc).join("\n");
    expect(poolText, "sent to the pool after the new copy").toContain(
      d.typed.slice(answered.length, answered.length + 4),
    );
    expect(rig.hasUnsyncedEdits(), "the save state tells the truth").toBe(
      poolText !== `${WAIT_RIG_BASE_TEXT}${d.typed}`,
    );
    expectNeverReadOnly(rig);
  });

  it("a document opened during the wait is one more to wait for", async () => {
    const rig = await openColumn1WaitRig({
      name: "opened-during",
      documentCount: 2,
      openDocumentCount: 1,
      newOnPoolCount: 0,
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
    const rig = await open("closed-during", 2);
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
    // After the move the window opens the closed document on the computer to
    // see that its confirmed word is there; the computer serves it and takes
    // in the pool's save, and the window reads synced.
    await rig.computerSeeds(computer, b.artifactId);
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await rig.computerServes(computer, b.artifactId);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
  });

  describe("a document the computer will not serve does not keep the task from moving", () => {
    const refusals: readonly [
      string,
      (
        rig: Column1WaitRig,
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
      const rig = await open(`refused-${name.replaceAll(" ", "-")}`, 2);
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

  // GUARDS: these pass on the base, and the brief says nothing changes.
  describe("nothing changes for", () => {
    it("a pool that is lost while the window waits: the move is today's, with no wait for an answer that cannot come", async () => {
      const rig = await open("pool-lost", 1);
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
      const rig = await open("nothing-owed", 1);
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
