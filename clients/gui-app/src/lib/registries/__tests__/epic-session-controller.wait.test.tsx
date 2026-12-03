/**
 * The wait before a pool returns to a computer: the window finishes with the
 * pool, then moves, and every word has one owner. The registry, the session
 * controller, the stores and the runtime workers are the app's own; only the
 * servers' frames are scripted (`test-support/epic-session-wait-rig.ts`).
 *
 * The pool answers late, and the computer takes in the pool's save later
 * still. A person types without a pause through all of it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("the wait before a pool returns to a computer", () => {
  useWaitRigHooks();
  afterEach(() => {
    remoteReadiness.override = null;
  });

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
    openWaitRig({
      name,
      documentCount,
      openDocumentCount: documentCount,
      newOnPoolCount,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      statesPositions: { pool: true, computer: true },
      withoutPositionCount: 0,
    });
  const open = (name: string, documentCount: number) =>
    openColumnWait(name, documentCount, 0);

  /** The first batch of every document: one insertion, taken, not answered. */
  async function sendFirstBatch(
    rig: WaitRig,
    word: () => string,
  ): Promise<void> {
    for (const d of rig.documents) rig.insert(d.artifactId, word());
    await rig.flush();
    for (const d of rig.documents) {
      expect(rig.poolTakes(d.artifactId), "the first batch").toBe(1);
    }
  }

  const keyAll = (rig: WaitRig, word: () => string): void => {
    for (const d of rig.documents) rig.type(d.artifactId, word());
  };

  /** The tab was never given a read-only presentation. */
  const expectNeverReadOnly = (rig: WaitRig): void => {
    expect(rig.presentations.length).toBeGreaterThan(0);
    for (const seen of rig.presentations) {
      expect(seen).not.toMatch(/^(establishing|failed):/);
    }
  };

  /** What the window and the computer's copy hold of a document, once each key. */
  const expectKeysOnce = (rig: WaitRig, artifactId: string): void => {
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
  function expectEveryWordOnce(rig: WaitRig, others: readonly string[]): void {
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

  // Row 43, the part that is wait's: the pool keeps serving its own copy, with
  // the answered word in it. Only the computer's copy lacks the word, and never
  // gets it.
  it("a computer that never holds a word the pool answered: the window does not move, shows the word once, and goes on sending and saving on the pool", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await open("computer-lacks-word", 1);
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
    // in the pool's save, and the window reads synced and lets the stream go.
    await rig.computerSeeds(computer, b.artifactId);
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
  });

  describe("a document closed and opened again during the wait, with another person's deletion between", () => {
    const pastTheLimit = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
    const reopenedAfterDeletion = async (name: string) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = await openWaitRig({
        name,
        documentCount: 2,
        openDocumentCount: 2,
        newOnPoolCount: 0,
        deletedOnComputerCount: 0,
        withUnchangedParagraph: true,
        statesPositions: { pool: true, computer: true },
        withoutPositionCount: 0,
      });
      const [a, b] = rig.documents;
      const word = keyWords();
      await sendFirstBatch(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, a.artifactId);
      await rig.computerSeeds(computer, b.artifactId);
      return { rig, a, b, computer };
    };

    /** The deletion reaches the pool's copy of A and not this window; no word of the window is in it. */
    const expectMovesOnceTheComputerHasTheDeletion = async (
      rig: WaitRig,
      computer: WaitRigComputer,
      ids: { readonly a: string; readonly b: string },
      othersInA: readonly string[],
    ): Promise<void> => {
      await rig.poolAnswers(ids.b);
      await rig.computerTakesPoolSave(computer, ids.b);
      expect(
        rig.servingHostId(),
        "the computer's copy of A still has the deleted paragraph",
      ).toBe(POOL_HOST_ID);
      await rig.computerTakesPoolSave(computer, ids.a);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, ids.a);
      await rig.computerServes(computer, ids.b);
      const da = rig.doc(ids.a);
      const db = rig.doc(ids.b);
      const afterDeletion = [`${WAIT_RIG_BASE_TEXT}${da.typed}`, ...othersInA];
      expect(rig.shown(ids.a), "the window shows A without it").toEqual(
        afterDeletion,
      );
      expect(
        documentParagraphs(ids.a, da.computerDoc),
        "the computer's A",
      ).toEqual(afterDeletion);
      const untouched = [
        `${WAIT_RIG_BASE_TEXT}${db.typed}`,
        WAIT_RIG_UNCHANGED_TEXT,
      ];
      expect(rig.shown(ids.b), "the window shows B").toEqual(untouched);
      expect(
        documentParagraphs(ids.b, db.computerDoc),
        "the computer's B",
      ).toEqual(untouched);
      expect(rig.hasUnsyncedEdits()).toBe(false);
    };

    it("the window does not move while the computer's copy has the deleted paragraph, moves when it has taken in the deletion, and shows the paragraph never again", async () => {
      const { rig, a, b, computer } =
        await reopenedAfterDeletion("reopened-deleted");
      // A is answered and compared once; B's batch is still unanswered.
      await rig.poolAnswers(a.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);
      expect(rig.servingHostId(), "B is unanswered").toBe(POOL_HOST_ID);
      // The pause meets its limit, where the window compares both documents.
      await pastTheLimit();
      await rig.flush();
      await rig.closeDocument(a.artifactId);
      await rig.otherPersonDeletesOnPool(a.artifactId, 1);
      await rig.openDocument(a.artifactId);
      await rig.poolSettles(a.artifactId);
      expect(rig.shown(a.artifactId)).toEqual([
        `${WAIT_RIG_BASE_TEXT}${a.typed}`,
      ]);
      await expectMovesOnceTheComputerHasTheDeletion(
        rig,
        computer,
        { a: a.artifactId, b: b.artifactId },
        [],
      );
    });

    it("the same when A is closed while the window still reads its confirmed text from the worker, and the read ends after A is open again", async () => {
      const { rig, a, b, computer } = await reopenedAfterDeletion(
        "reopened-deleted-reading",
      );
      await rig.poolAnswers(a.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);
      // Another person's line reaches the pool and the computer takes it in,
      // so the first opening of A has seen one change more.
      await rig.otherPersonTypesOnPool(a.artifactId, "line of another person");
      await rig.computerTakesPoolSave(computer, a.artifactId);
      rig.parkPoolReads();
      await pastTheLimit();
      await rig.closeDocument(a.artifactId);
      await rig.otherPersonDeletesOnPool(a.artifactId, 1);
      const reopened = rig.openDocument(a.artifactId);
      await rig.releasePoolReads();
      await reopened;
      await rig.poolSettles(a.artifactId);
      expect(rig.servingHostId(), "B is unanswered").toBe(POOL_HOST_ID);
      await expectMovesOnceTheComputerHasTheDeletion(
        rig,
        computer,
        { a: a.artifactId, b: b.artifactId },
        ["line of another person"],
      );
    });
  });

  it("a pool's answer alone brings the two copies of a document together, and typing without a pause in another one still ends the wait with every key once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await open("answer-brings-together", 2);
    const [a, b] = rig.documents;
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    // The computer's copy of A has a word the pool has not confirmed.
    rig.computerAlreadyHolds(a.artifactId);
    await rig.computerSeeds(computer, a.artifactId);
    await rig.computerSeeds(computer, b.artifactId);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    // The pool answers A with no change of its text.
    await rig.poolAnswers(a.artifactId);
    await rig.flush();
    // The person types in B without a pause: each answer finds another word.
    for (let batch = 0; batch < 3; batch += 1) {
      rig.type(b.artifactId, word());
      await rig.flush();
      rig.poolTakes(b.artifactId);
      await rig.poolAnswers(b.artifactId);
      rig.type(b.artifactId, word());
    }
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
    await rig.computerServes(computer, a.artifactId);
    await rig.computerServes(computer, b.artifactId);
    expectKeysOnce(rig, a.artifactId);
    expectKeysOnce(rig, b.artifactId);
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

  describe("a computer that loses its cloud holding the pool's word", () => {
    it.each([
      ["", false],
      [", while the chat the person created is being read", true],
    ])(
      "the window stays on the pool, typeable and saving, until the cloud is back%s",
      async (_title, parked) => {
        const rig = await open(`cloud-loss-${String(parked)}`, 1);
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
      const rig = await open(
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
    const rig = await open("second-move", 1);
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
        const rig = await open(`given-up-${name.replaceAll(" ", "-")}`, 2);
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
      const rig = await open("explicit-typeable", 1);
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
      const rig = await open("explicit-dies-first", 1);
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
      const rig = await open("explicit-no-cloud", 1);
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
      const rig = await open("explicit-no-cloud-lacks", 1);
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

  it("a key typed in the very step in which the window moves lands once, with a pool that stays healthy", async () => {
    const rig = await open("key-at-the-move", 1);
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

    /**
     * The other window's line stands right next to the person's paragraph on
     * the computer, and the pool does not have it. The window has paused its
     * sending for the first try: the clock then moves past the pause.
     */
    const nextToMine = async (name: string) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = await open(name, 1);
      const { artifactId } = rig.documents[0];
      const word = keyWords();
      await sendFirstBatch(rig, word);
      keyAll(rig, word);
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, artifactId);
      await rig.otherWindowTypesOnComputer(computer, artifactId, otherLine);
      keyAll(rig, word);
      await rig.poolAnswers(artifactId);
      await rig.computerTakesPoolSave(computer, artifactId);
      expect(
        rig.servingHostId(),
        "the pool does not have the other window's line",
      ).toBe(POOL_HOST_ID);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      return { rig, artifactId, computer, word };
    };

    it("right next to my paragraph, and the person stops typing: the window stays on the pool, saving, until the line reaches the pool, and then moves at once with everything once", async () => {
      const { rig, artifactId, computer, word } =
        await nextToMine("other-window-next");
      rig.type(artifactId, word());
      await rig.poolSettles(artifactId);
      expect(rig.hasUnsyncedEdits(), "saved by the pool").toBe(false);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
      expectNeverReadOnly(rig);

      // The cloud brings the line to the pool: no click, no further wait.
      await rig.cloudBringsComputerLinesToPool(artifactId);
      await rig.poolSettles(artifactId);
      await rig.computerTakesPoolSave(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      const d = rig.doc(artifactId);
      const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`, otherLine];
      expect(rig.shown(artifactId), "the window").toEqual(everything);
      expect(
        documentParagraphs(artifactId, d.computerDoc),
        "the computer",
      ).toEqual(everything);
      expect(rig.hasUnsyncedEdits()).toBe(false);
    });

    it("right next to my paragraph, and the person types without a pause: the line reaches the pool while a batch is unanswered, and the window moves with the next save of the pool, once and with everything", async () => {
      const { rig, artifactId, computer, word } = await nextToMine(
        "other-window-next-typing",
      );
      // A batch is out, taken by the pool and not answered; another word waits.
      rig.type(artifactId, word());
      await rig.flush();
      expect(rig.poolTakes(artifactId), "a batch is out").toBeGreaterThan(0);
      rig.type(artifactId, word());
      // The cloud brings the line to the pool in the middle of that batch.
      await rig.cloudBringsComputerLinesToPool(artifactId);
      expect(rig.servingHostId(), "the computer has taken in nothing yet").toBe(
        POOL_HOST_ID,
      );

      // The pool answers that batch and finds another word waiting.
      await rig.poolAnswers(artifactId);
      await rig.flush();
      rig.type(artifactId, word());
      await rig.computerTakesPoolSave(computer, artifactId);
      await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
      await rig.computerServes(computer, artifactId);
      const d = rig.doc(artifactId);
      const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`, otherLine];
      expect(rig.shown(artifactId), "the window").toEqual(everything);
      expect(
        documentParagraphs(artifactId, d.computerDoc),
        "the computer",
      ).toEqual(everything);
      expect(rig.hasUnsyncedEdits()).toBe(false);
    });
  });

  it("a connection to the pool that breaks with a batch unanswered, and the batch sent again on the new one, still ends with every key once", async () => {
    const rig = await open("pool-reconnects", 1);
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
      const rig = await open("tries", 1);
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
      const rig = await open("recovers", 1);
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
      const rig = await open("recovers-late", 1);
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
      const rig = await open("loaded-then-ends", 1);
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
