import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FIRST_ACCOUNT,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  startWorldWhileJournalHeld,
  suite,
  WORDS,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";

installHeldBodyJournalSuiteHooks();

interface QuitLifecyclePort {
  readonly emitFresh: (requestId: string) => void;
  readonly emitQuit: (requestId: string, snapshot: readonly unknown[]) => void;
  readonly decisions: readonly unknown[];
  readonly freshResponses: unknown[];
  readonly takeSettledAtReply: readonly boolean[];
  readonly freshReply: Promise<{
    readonly requestId: string;
    readonly snapshot: readonly unknown[];
  }>;
}

function installQuitLifecyclePort(
  takeSettled: () => boolean,
): QuitLifecyclePort {
  let freshHandler: ((request: unknown) => void) | null = null;
  let quitHandler: ((request: unknown) => void) | null = null;
  const decisions: unknown[] = [];
  const freshResponses: unknown[] = [];
  const takeSettledAtReply: boolean[] = [];
  const freshReply = Promise.withResolvers<{
    readonly requestId: string;
    readonly snapshot: readonly unknown[];
  }>();
  const appLifecycle = {
    setUnsyncedEditsSnapshot: () => Promise.resolve(),
    onQuitRequested: (handler: (request: unknown) => void) => {
      quitHandler = handler;
      return { dispose: () => undefined };
    },
    onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
    acknowledgeQuitRequest: () => Promise.resolve(),
    respondToQuitRequest: (decision: unknown) => {
      decisions.push(decision);
      return Promise.resolve();
    },
    onGetFreshUnsyncedSnapshot: (handler: (request: unknown) => void) => {
      freshHandler = handler;
      return { dispose: () => undefined };
    },
    onReleaseUnsyncedExitFence: () => ({ dispose: () => undefined }),
    respondFreshUnsyncedSnapshot: (reply: unknown) => {
      if (reply === null || typeof reply !== "object")
        throw new Error("invalid fresh snapshot reply");
      freshResponses.push(reply);
      const requestId: unknown = Reflect.get(reply, "requestId");
      const snapshot: unknown = Reflect.get(reply, "snapshot");
      if (typeof requestId !== "string" || !Array.isArray(snapshot))
        throw new Error("malformed fresh snapshot reply");
      takeSettledAtReply.push(takeSettled());
      freshReply.resolve({ requestId, snapshot });
      return Promise.resolve();
    },
  };
  Reflect.set(window, "runnerHost", { appLifecycle });

  return {
    emitFresh: (requestId) => {
      if (freshHandler === null)
        throw new Error("fresh snapshot not subscribed");
      freshHandler({ requestId, reviewOnly: true, requireHostAck: true });
    },
    emitQuit: (requestId, snapshot) => {
      if (quitHandler === null) throw new Error("quit request not subscribed");
      quitHandler({ requestId, kind: "quit", snapshot });
    },
    decisions,
    freshResponses,
    takeSettledAtReply,
    freshReply: freshReply.promise,
  };
}

describe("ordinary quit and stored artifact-body edits", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("holds the existing quit dialog for a persisted cut until the host acknowledges it", async () => {
    const name = nextName();
    const world = await startWorld({ name, userId: FIRST_ACCOUNT });
    const journal = await import("@/lib/persist/held-body-journal");
    const stored = Promise.withResolvers<void>();
    const unsubscribe = journal.heldBodyJournal.observe({
      writerReleased: (_account, _epic) => undefined,
      stored: () => stored.resolve(),
      cleared: () => undefined,
    });
    world.rig.typeWithoutSending(world.edits.append(0, WORDS));
    await world.rig.send();
    await stored.promise;
    unsubscribe();
    expect(await journalKeys()).toHaveLength(1);
    expect(world.rig.poolDelivery()).toMatchObject({
      inFlight: true,
      owed: true,
    });

    const port = installQuitLifecyclePort(() => true);
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);
    act(() => port.emitFresh("review-before-quit"));
    const fresh = await port.freshReply;
    act(() => port.emitQuit("ordinary-quit", fresh.snapshot));
    const dialogBeforeHostAck = screen.queryByTestId("quit-intercept-dialog");
    const decisionsBeforeHostAck = [...port.decisions];
    const existingChoices = [
      "quit-intercept-discard",
      "quit-intercept-wait",
      "quit-intercept-cancel",
    ].map((testId) => screen.queryByTestId(testId) !== null);

    await world.rig.poolAnswers(undefined, undefined);

    expect({
      fresh,
      dialogBeforeHostAck: dialogBeforeHostAck !== null,
      existingChoices,
      decisionsBeforeHostAck,
      dialogAfterHostAck: screen.queryByTestId("quit-intercept-dialog"),
      finalDecision: port.decisions.at(-1),
    }).toEqual({
      fresh: {
        requestId: "review-before-quit",
        snapshot: [expect.objectContaining({ epicId: world.epicId })],
      },
      dialogBeforeHostAck: true,
      existingChoices: [true, true, true],
      decisionsBeforeHostAck: [],
      dialogAfterHostAck: null,
      finalDecision: { requestId: "ordinary-quit", decision: "proceed" },
    });
  }, 20_000);

  it("keeps a journal claim returned after the restore bound in the ordinary quit gate", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const journal = await import("@/lib/persist/held-body-journal");
    const stored = Promise.withResolvers<void>();
    const unsubscribe = journal.heldBodyJournal.observe({
      writerReleased: (_account, _epic) => undefined,
      stored: () => stored.resolve(),
      cleared: () => undefined,
    });
    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await first.rig.send();
    await stored.promise;
    unsubscribe();
    endProcess();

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
    release();
    const bodies = await take;

    expect(bodies.map(({ artifactId }) => artifactId)).toEqual([
      world.artifactId,
    ]);
    expect(await journalKeys()).toHaveLength(1);

    const port = installQuitLifecyclePort(() => true);
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);
    act(() => port.emitFresh("deferred-restore-review"));
    const fresh = await port.freshReply;
    act(() => port.emitQuit("quit-deferred-restore", fresh.snapshot));

    expect({
      fresh,
      dialog: screen.queryByTestId("quit-intercept-dialog") !== null,
      decisions: [...port.decisions],
    }).toEqual({
      fresh: {
        requestId: "deferred-restore-review",
        snapshot: [expect.objectContaining({ epicId: world.epicId })],
      },
      dialog: true,
      decisions: [],
    });
  }, 20_000);

  it("keeps a persisted edit in the quit gate while the journal take is in flight", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const journal = await import("@/lib/persist/held-body-journal");
    const stored = Promise.withResolvers<void>();
    const unsubscribe = journal.heldBodyJournal.observe({
      writerReleased: (_account, _epic) => undefined,
      stored: () => stored.resolve(),
      cleared: () => undefined,
    });
    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await first.rig.send();
    await stored.promise;
    unsubscribe();
    endProcess();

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
      expect(await journalKeys()).toHaveLength(1);
      let takeSettled = false;
      const port = installQuitLifecyclePort(() => takeSettled);
      void take.then(() => {
        takeSettled = true;
      });
      const { QuitInterceptBridge } =
        await import("@/components/layout/bridges/quit-intercept-bridge");
      render(<QuitInterceptBridge />);
      act(() => port.emitFresh("in-flight-take-review"));
      release();
      const [fresh] = await Promise.all([port.freshReply, take]);
      act(() => port.emitQuit("quit-in-flight-take", fresh.snapshot));

      expect({
        fresh,
        takeSettledAtReply: [...port.takeSettledAtReply],
        dialog: screen.queryByTestId("quit-intercept-dialog") !== null,
        decisions: [...port.decisions],
      }).toEqual({
        fresh: {
          requestId: "in-flight-take-review",
          snapshot: [expect.objectContaining({ epicId: world.epicId })],
        },
        takeSettledAtReply: [true],
        dialog: true,
        decisions: [],
      });
    } finally {
      release();
      await take;
    }
  }, 20_000);

  it("answers clean after the real journal take finds no held edits", async () => {
    const name = nextName();
    await startWorld({ name, userId: FIRST_ACCOUNT });
    endProcess();

    const takeStarted = Promise.withResolvers<{
      readonly take: Promise<readonly { readonly artifactId: string }[]>;
    }>();
    await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      observeHeldBodyTake: (take) => takeStarted.resolve({ take }),
    });
    const { take } = await takeStarted.promise;
    const bodies = await take;
    const port = installQuitLifecyclePort(() => true);
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);
    act(() => port.emitFresh("clean-take-review"));
    const fresh = await port.freshReply;
    act(() => port.emitQuit("quit-after-clean-take", fresh.snapshot));

    expect({
      bodies: bodies.map(({ artifactId }) => artifactId),
      fresh,
      takeSettledAtReply: [...port.takeSettledAtReply],
      decisions: [...port.decisions],
    }).toEqual({
      bodies: [],
      fresh: { requestId: "clean-take-review", snapshot: [] },
      takeSettledAtReply: [true],
      decisions: [{ requestId: "quit-after-clean-take", decision: "proceed" }],
    });
  }, 20_000);

  it("keeps an existing quit dialog open after a held-body read fails", async () => {
    const name = nextName();
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const journal = await import("@/lib/persist/held-body-journal");
    const stored = Promise.withResolvers<void>();
    const unsubscribe = journal.heldBodyJournal.observe({
      writerReleased: (_account, _epic) => undefined,
      stored: () => stored.resolve(),
      cleared: () => undefined,
    });
    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await first.rig.send();
    await stored.promise;
    unsubscribe();
    const previousSnapshot = first.registry
      .getOpenEpicRegistry()
      .getUnsyncedQuitSnapshot();
    expect(previousSnapshot).toEqual([
      expect.objectContaining({ epicId: first.epicId }),
    ]);
    endProcess();

    const takeStarted = Promise.withResolvers<{
      readonly take: Promise<readonly { readonly artifactId: string }[]>;
    }>();
    const { world, release } = await startWorldWhileJournalHeld(
      {
        name,
        userId: FIRST_ACCOUNT,
        observeHeldBodyTake: (take) => {
          faults.failNextOpenFor(journal.HELD_BODY_JOURNAL_DB_NAME);
          takeStarted.resolve({ take });
        },
      },
      () => suite.locks.holdQueries(),
    );
    const { take } = await takeStarted.promise;
    const takeOutcome = take.then(
      () => "fulfilled" as const,
      () => "rejected" as const,
    );
    const registry = world.registry.getOpenEpicRegistry();
    const heldReadOutcome = registry.waitForHeldBodyReads().then(
      () => "resolved" as const,
      () => "rejected" as const,
    );
    const port = installQuitLifecyclePort(() => false);
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);

    try {
      act(() => port.emitQuit("quit-during-held-read", previousSnapshot));
      const dialogWhileTakeIsHeld =
        screen.queryByTestId("quit-intercept-dialog") !== null;
      release();
      const [readResult] = await Promise.all([heldReadOutcome, takeOutcome]);

      expect({
        readResult,
        dialogWhileTakeIsHeld,
        dialogAfterFailedRead:
          screen.queryByTestId("quit-intercept-dialog") !== null,
        decisions: [...port.decisions],
        unresolvedRead: registry.hasUnresolvedHeldBodyReads(),
      }).toEqual({
        readResult: "rejected",
        dialogWhileTakeIsHeld: true,
        dialogAfterFailedRead: true,
        decisions: [],
        unresolvedRead: true,
      });
    } finally {
      release();
      await takeOutcome;
    }
  }, 20_000);

  it.each(["before Quit", "while Quit is waiting"] as const)(
    "does not answer a clean snapshot when the real journal take fails %s",
    async (failureTiming) => {
      const name = nextName();
      const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
      const first = await startWorld({ name, userId: FIRST_ACCOUNT });
      const journal = await import("@/lib/persist/held-body-journal");
      const stored = Promise.withResolvers<void>();
      const unsubscribe = journal.heldBodyJournal.observe({
        writerReleased: (_account, _epic) => undefined,
        stored: () => stored.resolve(),
        cleared: () => undefined,
      });
      first.rig.typeWithoutSending(first.edits.append(0, WORDS));
      await first.rig.send();
      await stored.promise;
      unsubscribe();
      endProcess();

      const takeStarted = Promise.withResolvers<{
        readonly take: Promise<readonly { readonly artifactId: string }[]>;
      }>();
      const { release } = await startWorldWhileJournalHeld(
        {
          name,
          userId: FIRST_ACCOUNT,
          observeHeldBodyTake: (take) => {
            faults.failNextOpenFor(journal.HELD_BODY_JOURNAL_DB_NAME);
            takeStarted.resolve({ take });
          },
        },
        () => suite.locks.holdQueries(),
      );
      const { take } = await takeStarted.promise;
      const takeOutcome = take.then(
        () => ({ status: "fulfilled" as const }),
        () => ({ status: "rejected" as const }),
      );
      const logger = await import("@/lib/logger");
      const reviewFailed = Promise.withResolvers<void>();
      const error = vi
        .spyOn(logger.appLogger, "error")
        .mockImplementation((message) => {
          if (message === "[quit-intercept] exit review reply failed")
            reviewFailed.resolve();
        });
      const port = installQuitLifecyclePort(() => false);
      const { QuitInterceptBridge } =
        await import("@/components/layout/bridges/quit-intercept-bridge");
      render(<QuitInterceptBridge />);

      try {
        if (failureTiming === "before Quit") {
          release();
          await expect(takeOutcome).resolves.toEqual({ status: "rejected" });
          act(() => port.emitFresh("failed-read-before-quit"));
        } else {
          act(() => port.emitFresh("failed-read-during-quit"));
          release();
          await expect(takeOutcome).resolves.toEqual({ status: "rejected" });
        }

        const result = await Promise.race([
          port.freshReply.then((reply) => ({ kind: "reply" as const, reply })),
          reviewFailed.promise.then(() => ({ kind: "review-failed" as const })),
        ]);

        expect({ result, freshResponses: [...port.freshResponses] }).toEqual({
          result: { kind: "review-failed" },
          freshResponses: [],
        });
      } finally {
        release();
        error.mockRestore();
        await takeOutcome;
      }
    },
  );
});
