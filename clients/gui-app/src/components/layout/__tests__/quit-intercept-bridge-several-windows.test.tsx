/**
 * The renderer's half of quitting (or closing) an app that has several windows.
 *
 * Each window runs its own `QuitInterceptBridge` over its own Open-Epic
 * registry, and main asks every window that holds words. These cases render
 * the real bridge over a real registry and real stores, with the preload's
 * `appLifecycle` faked at its edge.
 *
 * The edge's contract, as main presents it to a window:
 *  - `onQuitRequested` delivers `{ requestId, snapshot, kind? }`, `kind` being
 *    `"quit"` or `"close-window"`. A request with no `kind` keeps today's
 *    handling.
 *  - `onQuitRequestWithdrawn` delivers `{ requestId }` when the question is no
 *    longer open: another window vetoed the quit.
 *  - For a request with a `kind`, "Quit and discard" returns consent and
 *    leaves the registry intact; the words are dropped only by the teardown
 *    itself, once the exit commits.
 *
 * The cases assert what the person sees and keeps: the dialog, and the words.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  screen,
} from "@testing-library/react";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

import {
  MORE,
  WORDS,
  installHeldBodyJournalSuiteHooks,
  typeAndNeverConfirm,
  suite,
  endProcess,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  FIRST_ACCOUNT,
  startWorld,
  line,
} from "@/lib/registries/test-support/held-body-worlds";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";

type Handler = (payload: unknown) => void;

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

interface Edge {
  readonly respondToQuitRequest: Mock<(payload: unknown) => Promise<void>>;
  fresh(request: unknown): void;
  release(fenceId: string): void;
  readonly snapshots: Mock<(answer: unknown) => Promise<void>>;
  ask(request: unknown): void;
  withdraw(requestId: string): void;
}

/** The preload's `appLifecycle`, faked at its edge. */
function installEdge(): Edge {
  const handlers: {
    fresh: Handler | null;
    quit: Handler | null;
    withdrawn: Handler | null;
    release: Handler | null;
  } = { quit: null, withdrawn: null, fresh: null, release: null };
  const respondToQuitRequest = vi.fn((_payload: unknown) => Promise.resolve());
  const appLifecycle = {
    setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
    acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
    respondToQuitRequest,
    onQuitRequested: (handler: Handler) => {
      handlers.quit = handler;
      return { dispose: () => undefined };
    },
    onQuitRequestWithdrawn: (handler: Handler) => {
      handlers.withdrawn = handler;
      return { dispose: () => undefined };
    },
    onReleaseUnsyncedExitFence: (handler: Handler) => {
      handlers.release = handler;
      return { dispose: () => undefined };
    },
    onGetFreshUnsyncedSnapshot: (handler: Handler) => {
      handlers.fresh = handler;
      return { dispose: () => undefined };
    },
    respondFreshUnsyncedSnapshot: vi.fn((_answer: unknown) =>
      Promise.resolve(),
    ),
  };
  Reflect.set(window, "runnerHost", { appLifecycle });
  return {
    respondToQuitRequest,
    snapshots: appLifecycle.respondFreshUnsyncedSnapshot,
    fresh: (request) => {
      if (!handlers.fresh) throw new Error("no snapshot subscriber");
      handlers.fresh(request);
    },
    release: (fenceId) => handlers.release?.(fenceId),
    ask: (request) => {
      if (handlers.quit === null) throw new Error("no quit-request subscriber");
      handlers.quit(request);
    },
    withdraw: (requestId) => {
      // A bridge that has no subscription for withdrawals receives nothing,
      // which is the point: the dialog it showed stays up.
      handlers.withdrawn?.({ requestId });
    },
  };
}

function openDirtyEpic(epicId: string, title: string): void {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handle.doc.getMap("epic").set("title", title);
  handle.store.setState({ isDirty: true, unsyncedQueueSize: 2 });
  __getOpenEpicRegistryForTests().acquireMounted(epicId, () => handle);
}

function heldEpicIds(): string[] {
  return __getOpenEpicRegistryForTests()
    .getUnsyncedEdits()
    .map((row) => row.epicId);
}

const ROW = {
  epicId: "epic-words",
  title: "Words no server has confirmed",
  queueSize: 2,
  isDirty: true,
  unsyncable: false,
};

describe("QuitInterceptBridge in an app with several windows", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("withdraws the dialog, and discards nothing, when another window vetoes the quit", () => {
    const edge = installEdge();
    openDirtyEpic("epic-words", "Words");
    render(<QuitInterceptBridge />);
    act(() => {
      edge.ask({ requestId: "req-1", snapshot: [ROW], kind: "quit" });
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();

    act(() => {
      edge.withdraw("req-1");
    });

    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    expect(edge.respondToQuitRequest).not.toHaveBeenCalled();
    expect(heldEpicIds()).toEqual(["epic-words"]);
  });

  it.each(["quit", "close-window"] as const)(
    "Quit and discard on a %s request returns consent and leaves the words in place",
    (kind) => {
      const edge = installEdge();
      openDirtyEpic("epic-words", "Words");
      render(<QuitInterceptBridge />);
      act(() => {
        edge.ask({ requestId: "req-1", snapshot: [ROW], kind });
      });

      act(() => {
        fireEvent.click(screen.getByTestId("quit-intercept-discard"));
      });

      expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
        requestId: "req-1",
        decision: "userConfirmedDiscard",
      });
      expect(heldEpicIds()).toEqual(["epic-words"]);
    },
  );

  it("keeps the words of a window that chose Quit and discard when another window then cancels", () => {
    const edge = installEdge();
    openDirtyEpic("epic-words", "Words");
    render(<QuitInterceptBridge />);
    act(() => {
      edge.ask({ requestId: "req-1", snapshot: [ROW], kind: "quit" });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    act(() => {
      edge.withdraw("req-1");
    });

    expect(heldEpicIds()).toEqual(["epic-words"]);
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  // GUARD (passes today): a request with no `kind` keeps today's handling, so
  // Quit and discard drops this window's edits itself. It also shows that the
  // "words in place" cases above are watching something a discard really moves.
  it("GUARD: Quit and discard on a request with no kind drops the window's edits", () => {
    const edge = installEdge();
    openDirtyEpic("epic-words", "Words");
    render(<QuitInterceptBridge />);
    act(() => {
      edge.ask({ requestId: "req-1", snapshot: [ROW] });
    });

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "req-1",
      decision: "userConfirmedDiscard",
    });
    expect(heldEpicIds()).toEqual([]);
  });

  // GUARD (passes today): a window holding nothing answers for itself only. It
  // answers its own request, shows nothing, and discards nothing - the
  // snapshot it was handed names another window's Epic, which is not in its
  // registry.
  it("GUARD: a window holding nothing answers its own request with proceed and shows no dialog", () => {
    const edge = installEdge();
    render(<QuitInterceptBridge />);

    act(() => {
      edge.ask({ requestId: "req-own", snapshot: [ROW], kind: "quit" });
    });

    expect(edge.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "req-own",
      decision: "proceed",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });
});

describe("committing a scoped desktop discard", () => {
  installHeldBodyJournalSuiteHooks();

  it("resaves after a refused quit only when each approved window edits again", async () => {
    const rolloverWords = Array.from(
      { length: 31 },
      (_, index) => `roll${index}`,
    );
    async function consent(extraWords: readonly string[]) {
      const options = { name: nextName(), userId: FIRST_ACCOUNT };
      const world = await startWorld(options);
      await typeAndNeverConfirm(world);
      for (const word of extraWords)
        await world.rig.type(world.edits.append(0, word));
      const { QuitInterceptBridge: Bridge } =
        await import("@/components/layout/bridges/quit-intercept-bridge");
      const edge = installEdge();
      const view = render(<Bridge />);
      act(() =>
        edge.ask({
          requestId: "consent",
          kind: "quit",
          snapshot: [{ ...ROW, epicId: world.epicId }],
        }),
      );
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
      expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
        requestId: "consent",
        decision: "userConfirmedDiscard",
      });
      return { options, world, edge, view };
    }

    const a = await consent(rolloverWords);
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const b = await consent([]);
    try {
      await waitFor(async () => expect(await journalKeys()).toHaveLength(2));
      faults.arm(() => true);
      const seal = { requestId: "review", fenceId: "quit", reviewOnly: false };
      a.edge.fresh(seal);
      b.edge.fresh(seal);
      await waitFor(() => {
        expect(a.edge.snapshots).toHaveBeenCalledWith(
          expect.objectContaining({ heldFenceId: "quit" }),
        );
        expect(b.edge.snapshots).toHaveBeenCalledWith(
          expect.objectContaining({ requestId: "review" }),
        );
      });
      expect(b.edge.snapshots).not.toHaveBeenCalledWith(
        expect.objectContaining({ heldFenceId: "quit" }),
      );
      expect((await journalKeys()).map((key) => key[1])).toEqual([
        b.world.epicId,
      ]);

      faults.arm(() => false);
      a.edge.release("quit");
      b.edge.release("quit");
      const afterRelease = await journalKeys();
      expect(afterRelease.some((key) => key[1] === a.world.epicId)).toBe(false);
      expect(afterRelease.some((key) => key[1] === b.world.epicId)).toBe(true);
      await a.world.rig.type(a.world.edits.append(0, MORE));
      await b.world.rig.type(b.world.edits.append(0, MORE));
      await waitFor(async () => expect(await journalKeys()).toHaveLength(3));
    } finally {
      a.view.unmount();
      b.view.unmount();
      Reflect.deleteProperty(window, "runnerHost");
    }
    endProcess();
    const reopenedA = await startWorld(a.options);
    const reopenedB = await startWorld(b.options);
    await waitFor(() => {
      expect(reopenedA.rig.snapshot().shown).toEqual(
        line(WORDS, ...rolloverWords, MORE),
      );
      expect(reopenedB.rig.snapshot().shown).toEqual(line(WORDS, MORE));
    });
  }, 20_000);

  it("leaves memory intact on successful scoped quit and has no device copy after process end", async () => {
    const options = { name: nextName(), userId: FIRST_ACCOUNT };
    const world = await startWorld(options);
    await typeAndNeverConfirm(world);
    const { QuitInterceptBridge: Bridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    const edge = installEdge();
    const view = render(<Bridge />);
    try {
      act(() =>
        edge.ask({
          requestId: "consent",
          kind: "quit",
          snapshot: [{ ...ROW, epicId: world.epicId }],
        }),
      );
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
      expect(await journalKeys()).toHaveLength(1);

      const fence = { fenceId: "successful", reviewOnly: false };
      edge.fresh({ ...fence, requestId: "final-review" });
      await waitFor(() =>
        expect(edge.snapshots).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: "final-review",
            heldFenceId: fence.fenceId,
          }),
        ),
      );
      expect(world.rig.snapshot().shown).toEqual(line(WORDS));
      expect(await journalKeys()).toEqual([]);
      edge.release(fence.fenceId);
      expect(await journalKeys()).toEqual([]);
    } finally {
      view.unmount();
      Reflect.deleteProperty(window, "runnerHost");
    }

    endProcess();
    const reopened = await startWorld(options);
    await reopened.rig.drive();
    expect(reopened.rig.snapshot().shown).toEqual(line());
    expect(await journalKeys()).toEqual([]);
  }, 20_000);

  it("after another window refuses quit, server confirmation clears the deleted device copy", async () => {
    const options = { name: nextName(), userId: FIRST_ACCOUNT };
    const world = await startWorld(options);
    await typeAndNeverConfirm(world);
    const { QuitInterceptBridge: Bridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    const edge = installEdge();
    const view = render(<Bridge />);
    try {
      act(() =>
        edge.ask({
          requestId: "consent",
          kind: "quit",
          snapshot: [{ ...ROW, epicId: world.epicId }],
        }),
      );
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
      const fence = { fenceId: "refused", reviewOnly: false };
      edge.fresh({ ...fence, requestId: "final-review" });
      await waitFor(() =>
        expect(edge.snapshots).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: "final-review",
            heldFenceId: fence.fenceId,
          }),
        ),
      );
      edge.release(fence.fenceId);
      expect(await journalKeys()).toEqual([]);
      expect(world.rig.snapshot().shown).toEqual(line(WORDS));
      await world.rig.drive();
      await world.rig.poolAnswers(undefined, undefined);
      await waitFor(async () => expect(await journalKeys()).toEqual([]));
      expect(world.rig.snapshot().pool).toEqual(line(WORDS));
    } finally {
      view.unmount();
      Reflect.deleteProperty(window, "runnerHost");
    }
    expect(await journalKeys()).toEqual([]);
    endProcess();
  }, 20_000);

  it("restores both words once when the final delete answers after timeout and a later edit", async () => {
    const options = { name: nextName(), userId: FIRST_ACCOUNT };
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const world = await startWorld(options);
    await typeAndNeverConfirm(world);
    const parked = faults.holdNextWrite();
    const { QuitInterceptBridge: Bridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    const edge = installEdge();
    const view = render(<Bridge />);
    try {
      act(() =>
        edge.ask({
          requestId: "consent",
          kind: "quit",
          snapshot: [{ ...ROW, epicId: world.epicId }],
        }),
      );
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
      const fence = { fenceId: "timed-out", reviewOnly: false };
      edge.fresh({ ...fence, requestId: "late-delete" });
      await waitFor(() => expect(parked.parked()).toBe(true));

      // Main's bounded review expires before this renderer finishes the delete.
      edge.release(fence.fenceId);
      await world.rig.type(world.edits.append(0, MORE));
      expect(world.rig.snapshot().shown).toEqual(line(WORDS, MORE));
      parked.release();
      await waitFor(() =>
        expect(edge.snapshots).toHaveBeenCalledWith(
          expect.objectContaining({ requestId: "late-delete" }),
        ),
      );
      await waitFor(async () =>
        expect((await journalKeys()).length).toBeGreaterThan(0),
      );
    } finally {
      parked.release();
      view.unmount();
      Reflect.deleteProperty(window, "runnerHost");
    }

    endProcess();
    const reopened = await startWorld(options);
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown).toEqual(line(WORDS, MORE)),
    );
    expect(
      reopened.occurrences(reopened.rig.snapshot().shown ?? [], WORDS),
    ).toBe(1);
    expect(
      reopened.occurrences(reopened.rig.snapshot().shown ?? [], MORE),
    ).toBe(1);
  }, 20_000);
});
