/**
 * Device copy of words: words kept on the device and restored where they were typed.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import * as Y from "yjs";
import { openCanvasLayout } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  nextName,
  sentToPool,
  startWorldWhileJournalHeld,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { describe, expect, it, vi } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { act, waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

async function storeMarkerForNextOpen(name: string): Promise<void> {
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  const journal = await import("@/lib/persist/held-body-journal");
  const stored = Promise.withResolvers<void>();
  const unsubscribe = journal.heldBodyJournal.observe({
    writerReleased: (_account, _epic) => undefined,
    stored: () => stored.resolve(),
    faulted: () => undefined,
    cleared: () => undefined,
  });
  try {
    first.rig.setEditorClientId(4001);
    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await Promise.all(
      first.rig.transportSpy.workers.map((worker) => worker.flush()),
    );
    await stored.promise;
  } finally {
    unsubscribe();
  }
  expect(await journalKeys()).not.toEqual([]);
  endProcess();
}

describe("words kept on the device and restored where they were typed", () => {
  it("Words the pool never confirmed come back once after the app is ended", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);

    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(end.shown).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("Words the final save already stored appear once on the next open", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const sent = sentToPool(first.rig);
    endProcess();

    // The saved document, as the final save left it: every server the next
    // open reaches holds the words.
    const saved = first.paragraphBodyDoc(first.artifactId, line(), 3001);
    Y.applyUpdate(saved, sent);
    const head = Y.encodeStateAsUpdate(saved);
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: first.makeBodyFromUpdate(head),
    });

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.drive();
    const end = second.rig.snapshot();
    expect(end.shown).toEqual(line(WORDS));
    expect(end.pool).toEqual(line(WORDS));
    expect(writesToServers(second.rig)).toBe(0);
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("A stored canvas edit stays on the device and neither holds back nor repeats the words stored beside it", async () => {
    const name = nextName();
    const companionParagraphs = line();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
    });
    const canvas = first.companionArtifactId;
    if (canvas === null) throw new Error("expected the second artifact");
    await first.rig.type(first.edits.append(0, WORDS));
    await first.rig.typeCompanion((fragment) => {
      if (fragment.doc === null) throw new Error("expected its document");
      openCanvasLayout(fragment.doc, canvas).root.set("title", "Kept title");
    });
    const storedArtifacts = async () =>
      (await journalKeys()).map((key) => key[2]);
    await waitFor(async () =>
      expect(new Set(await storedArtifacts())).toEqual(
        new Set([first.artifactId, canvas]),
      ),
    );
    endProcess();

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(line(WORDS));
    await waitFor(async () =>
      expect(await storedArtifacts()).toEqual([canvas]),
    );
    const saved = second.paragraphBodyDoc(second.artifactId, line(), 3001);
    Y.applyUpdate(saved, sentToPool(second.rig));
    endProcess();

    const third = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
      makeBody: second.makeBodyFromUpdate(Y.encodeStateAsUpdate(saved)),
    });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.drive();
    expect(third.rig.snapshot().shown).toEqual(line(WORDS));
    expect(writesToServers(third.rig)).toBe(0);
    expect(await storedArtifacts()).toEqual([canvas]);
  }, 20_000);

  it("Typing before the restored words are placed cannot split the paragraph", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    // The edit is made the moment the pool's body is shown, so the first
    // install must already hold the restored words for it to land after them.
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      typeOnceShown: first.edits.append(0, MORE),
    });
    const together = line(WORDS, MORE);
    await waitFor(() => expect(second.rig.snapshot().shown).toEqual(together));
    // The restored words and the typed word go out as two batches.
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);

  it("kept words are in the first install of the body, so typing starts on top of them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const release = suite.locks.holdQueries();
    const opening = startWorld({ name, userId: FIRST_ACCOUNT });
    release();
    const second = await opening;
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    // The words were there before any editor could type: nothing was held.
    expect(second.rig.snapshot().suspensions).toEqual([]);

    await second.rig.type(second.edits.append(0, MORE));
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    const together = line(WORDS, MORE);
    expect(second.rig.snapshot().shown).toEqual(together);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);

  it("a readable seed whose first placement misses the deadline stays editable and restores on reopen", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    let refusePlacement = true;
    let refusals = 0;
    vi.spyOn(performance, "now").mockReturnValue(1_000);
    vi.doMock(
      "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
      async (importOriginal) => {
        const actual =
          await importOriginal<
            typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
          >();
        return {
          ...actual,
          stageBodyObligation: (
            input: Parameters<typeof actual.stageBodyObligation>[0],
          ) => {
            if (refusePlacement && input.edits.length > 0) {
              refusals += 1;
              throw new Error("test refuses first restored placement");
            }
            return actual.stageBodyObligation(input);
          },
        };
      },
    );
    const held = (suite.timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS, 30_000],
      "open-epic/session-registry.ts",
    ));
    const opening = startWorld({
      startsOnPool: true,
      name,
      userId: FIRST_ACCOUNT,
    });
    try {
      await waitFor(() => expect(refusals).toBeGreaterThan(0));
      await waitFor(() =>
        expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
      );
      held.fire(RESTORE_HOLD_MS);
      const second = await opening;
      await waitFor(() => expect(second.rig.snapshot().shown).toEqual(line()));

      // The words remain stored in the device journal, so exit reads stay clean
      // and reopen restores them cleanly.
      const registry = second.registry.__getOpenEpicRegistryForTests();
      expect(registry.getUnsyncedEdits()).toEqual([]);

      await second.rig.type(second.edits.append(0, MORE));
      expect(second.rig.snapshot().shown).toEqual(line(MORE));
      refusePlacement = false;
      second.closeTab();
      expect(held.fire(30_000)).toBe(1);
      expect(second.peekHandle()).toBeNull();
      const reopened = await second.open();
      await waitFor(() =>
        expect(second.occurrences(reopened.snapshot().shown ?? [], WORDS)).toBe(
          1,
        ),
      );
    } finally {
      vi.doUnmock(
        "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
      );
      vi.restoreAllMocks();
    }
  }, 20_000);

  it("a placement lost with its worker is not withdrawn at once by the replacement a Retry builds", async () => {
    const name = nextName();
    await storeMarkerForNextOpen(name);

    let refusals = 0;
    let clock = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.doMock(
      "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
      async (importOriginal) => {
        const actual =
          await importOriginal<
            typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
          >();
        return {
          ...actual,
          stageBodyObligation: (
            input: Parameters<typeof actual.stageBodyObligation>[0],
          ) => {
            if (input.edits.length > 0) {
              refusals += 1;
              throw new Error("test refuses the placement");
            }
            return actual.stageBodyObligation(input);
          },
        };
      },
    );
    // Held: the registry's own waits of the opening bound and of zero. A
    // placement that starts past its deadline schedules the zero wait.
    const held = (suite.timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS, 0],
      "open-epic/session-registry.ts",
    ));
    const takeStarted = Promise.withResolvers<{
      readonly take: Promise<readonly { readonly artifactId: string }[]>;
    }>();
    try {
      const { world, release } = await startWorldWhileJournalHeld(
        {
          name,
          userId: FIRST_ACCOUNT,
          observeHeldBodyTake: (take) => takeStarted.resolve({ take }),
          tapWorkerFatals: true,
        },
        () => suite.locks.holdQueries(),
      );
      const { take } = await takeStarted.promise;
      // The opening bound passed without the held words. The late take now
      // starts its placement, which the runtime refuses.
      release();
      await take;
      await waitFor(() => expect(refusals).toBeGreaterThan(0));
      await Promise.all(
        world.rig.transportSpy.workers.map((worker) => worker.flush()),
      );
      expect(world.occurrences(world.rig.snapshot().shown ?? [], WORDS)).toBe(
        0,
      );

      // The worker dies with the placement unfinished and the person's Retry
      // comes after the claim's own deadline.
      const sessionsBefore = world.rig.transportSpy.sessions.length;
      const fatal = world.rig.workerFatals.at(-1);
      if (fatal === undefined) throw new Error("expected the window's worker");
      // The page is open to typing from here, so the wait for Retry does not
      // count towards the time the edits may keep it closed.
      await act(async () => {
        fatal();
        await Promise.resolve();
      });
      clock += RESTORE_HOLD_MS + 1_000;
      act(() => world.retryTask());
      await world.rig.replacementPoolSeeds(sessionsBefore, line(), undefined);
      // The replacement's placement still has all of its time and no withdrawal
      // is waiting to run.
      await waitFor(() =>
        expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
      );
      expect(held.pending(0)).toBe(0);
    } finally {
      vi.doUnmock(
        "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
      );
      vi.restoreAllMocks();
    }
  }, 20_000);

  it("places a late journal take into the already-open editor and restores it once after restart", async () => {
    const name = nextName();
    await storeMarkerForNextOpen(name);

    const takeStarted = Promise.withResolvers<{
      readonly take: Promise<readonly { readonly artifactId: string }[]>;
    }>();
    const { world, release } = await startWorldWhileJournalHeld(
      {
        name,
        userId: FIRST_ACCOUNT,
        observeHeldBodyTake: (take) => takeStarted.resolve({ take }),
      },
      () => suite.locks.holdQueries(),
    );
    const { take } = await takeStarted.promise;
    const laterStored = Promise.withResolvers<void>();
    const currentJournal = await import("@/lib/persist/held-body-journal");
    const stopObservingLaterStore = currentJournal.heldBodyJournal.observe({
      writerReleased: (_account, _epic) => undefined,
      stored: () => laterStored.resolve(),
      faulted: () => undefined,
      cleared: () => undefined,
    });

    try {
      expect(world.rig.snapshot().shown).toEqual(line());
      world.rig.setEditorClientId(4002);
      world.rig.typeWithoutSending(world.edits.append(0, MORE));
      expect(world.rig.snapshot().shown).toEqual(line(MORE));
      await Promise.all(
        world.rig.transportSpy.workers.map((worker) => worker.flush()),
      );
      await laterStored.promise;

      release();
      const bodies = await take;
      await Promise.all(
        world.rig.transportSpy.workers.map((worker) => worker.flush()),
      );

      expect({
        bodies: bodies.map(({ artifactId }) => artifactId),
        shown: world.rig.snapshot().shown,
        restoredWordCount: world.occurrences(
          world.rig.snapshot().shown ?? [],
          WORDS,
        ),
        typedWordCount: world.occurrences(
          world.rig.snapshot().shown ?? [],
          MORE,
        ),
      }).toEqual({
        bodies: [world.artifactId],
        shown: ["published words vn2b vn2c"],
        restoredWordCount: 1,
        typedWordCount: 1,
      });

      endProcess();
      const thirdTakeStarted = Promise.withResolvers<{
        readonly take: Promise<readonly { readonly artifactId: string }[]>;
      }>();
      const third = await startWorld({
        name,
        userId: FIRST_ACCOUNT,
        observeHeldBodyTake: (thirdTake) =>
          thirdTakeStarted.resolve({ take: thirdTake }),
      });
      const { take: thirdTake } = await thirdTakeStarted.promise;
      const [thirdBodies] = await Promise.all([thirdTake]);
      await Promise.all(
        third.rig.transportSpy.workers.map((worker) => worker.flush()),
      );
      const thirdShown = third.rig.snapshot().shown ?? [];

      expect({
        restoredBodies: thirdBodies.map(({ artifactId }) => artifactId),
        shown: thirdShown,
        restoredWordCount: third.occurrences(thirdShown, WORDS),
        typedWordCount: third.occurrences(thirdShown, MORE),
      }).toEqual({
        restoredBodies: [third.artifactId],
        shown: ["published words vn2b vn2c"],
        restoredWordCount: 1,
        typedWordCount: 1,
      });
    } finally {
      stopObservingLaterStore();
      release();
      await take;
    }
  }, 20_000);

  it("keeps an intervening edit at its distinct authored position when the take arrives late", async () => {
    const name = nextName();
    await storeMarkerForNextOpen(name);

    const takeStarted = Promise.withResolvers<{
      readonly take: Promise<readonly { readonly artifactId: string }[]>;
    }>();
    const { world, release } = await startWorldWhileJournalHeld(
      {
        name,
        userId: FIRST_ACCOUNT,
        observeHeldBodyTake: (take) => takeStarted.resolve({ take }),
      },
      () => suite.locks.holdQueries(),
    );
    const { take } = await takeStarted.promise;

    try {
      expect(world.rig.snapshot().shown).toEqual(line());
      world.rig.setEditorClientId(4002);
      world.rig.typeWithoutSending(world.edits.after(0, "published", MORE));
      expect(world.rig.snapshot().shown).toEqual(["published vn2c words"]);
      await Promise.all(
        world.rig.transportSpy.workers.map((worker) => worker.flush()),
      );

      release();
      const bodies = await take;
      await Promise.all(
        world.rig.transportSpy.workers.map((worker) => worker.flush()),
      );
      const shown = world.rig.snapshot().shown ?? [];

      expect({
        bodies: bodies.map(({ artifactId }) => artifactId),
        shown,
        restoredWordCount: world.occurrences(shown, WORDS),
        typedWordCount: world.occurrences(shown, MORE),
      }).toEqual({
        bodies: [world.artifactId],
        shown: ["published vn2c words vn2b"],
        restoredWordCount: 1,
        typedWordCount: 1,
      });
    } finally {
      release();
      await take;
    }
  }, 20_000);
});
