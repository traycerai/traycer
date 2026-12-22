import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
  WORDS,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";

installHeldBodyJournalSuiteHooks();

interface QuitLifecyclePort {
  readonly emitFresh: (requestId: string) => void;
  readonly emitQuit: (requestId: string, snapshot: readonly unknown[]) => void;
  readonly emitWithdraw: (requestId: string) => void;
  readonly decisions: readonly unknown[];
  readonly ambientPushes: readonly unknown[];
  readonly freshReply: Promise<{
    readonly requestId: string;
    readonly snapshot: readonly unknown[];
  }>;
}

function installQuitLifecyclePort(): QuitLifecyclePort {
  let freshHandler: ((request: unknown) => void) | null = null;
  let quitHandler: ((request: unknown) => void) | null = null;
  let withdrawHandler:
    | ((payload: { readonly requestId: string }) => void)
    | null = null;
  const decisions: unknown[] = [];
  const ambientPushes: unknown[] = [];
  const freshReply = Promise.withResolvers<{
    readonly requestId: string;
    readonly snapshot: readonly unknown[];
  }>();
  const appLifecycle = {
    setUnsyncedEditsSnapshot: (snapshot: unknown) => {
      ambientPushes.push(snapshot);
      return Promise.resolve();
    },
    onQuitRequested: (handler: (request: unknown) => void) => {
      quitHandler = handler;
      return { dispose: () => undefined };
    },
    onQuitRequestWithdrawn: (
      handler: (payload: { readonly requestId: string }) => void,
    ) => {
      withdrawHandler = handler;
      return { dispose: () => undefined };
    },
    acknowledgeQuitRequest: () => Promise.resolve(),
    respondToQuitRequest: (decision: unknown) => {
      decisions.push(decision);
      return Promise.resolve();
    },
    onGetFreshUnsyncedSnapshot: (handler: (request: unknown) => void) => {
      freshHandler = handler;
      return { dispose: () => undefined };
    },
    respondFreshUnsyncedSnapshot: (reply: unknown) => {
      if (reply === null || typeof reply !== "object")
        throw new Error("invalid fresh snapshot reply");
      const requestId: unknown = Reflect.get(reply, "requestId");
      const snapshot: unknown = Reflect.get(reply, "snapshot");
      if (typeof requestId !== "string" || !Array.isArray(snapshot))
        throw new Error("malformed fresh snapshot reply");
      freshReply.resolve({ requestId, snapshot });
      return Promise.resolve();
    },
  };
  Reflect.set(window, "runnerHost", { appLifecycle });

  return {
    emitFresh: (requestId) => {
      if (freshHandler === null)
        throw new Error("fresh snapshot not subscribed");
      freshHandler({ requestId, reviewOnly: true });
    },
    emitQuit: (requestId, snapshot) => {
      if (quitHandler === null) throw new Error("quit request not subscribed");
      quitHandler({ requestId, kind: "quit", aggregated: true, snapshot });
    },
    emitWithdraw: (requestId) => {
      if (withdrawHandler === null)
        throw new Error("quit withdrawal not subscribed");
      withdrawHandler({ requestId });
    },
    decisions,
    ambientPushes,
    freshReply: freshReply.promise,
  };
}

describe("ordinary quit and stored artifact-body edits", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("flushes recent offline typing into heldBodyJournal within bound, quits with 0 modals, and restores on reopen", async () => {
    const name = nextName();
    const world = await startWorld({ name, userId: FIRST_ACCOUNT });
    const port = installQuitLifecyclePort();
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);

    // Type offline (never acknowledged by the pool) and trigger Quit right away.
    world.rig.typeWithoutSending(world.edits.append(0, WORDS));
    await world.rig.send();
    act(() => port.emitFresh("review-after-offline-typing"));
    const fresh = await port.freshReply;

    expect(fresh).toEqual({
      requestId: "review-after-offline-typing",
      snapshot: [],
    });
    expect(await journalKeys()).toHaveLength(1);
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();

    cleanup();
    Reflect.deleteProperty(window, "runnerHost");
    endProcess();

    const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
    await reopened.rig.poolAnswers(undefined, undefined);
    expect(reopened.rig.snapshot().shown).toEqual(line(WORDS));
  }, 20_000);

  it("replies at the exact 150ms flush bound with an unsyncable dirty row when IndexedDB stalls, without triggering per-key ambient IPC", async () => {
    const name = nextName();
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const world = await startWorld({ name, userId: FIRST_ACCOUNT });
    const port = installQuitLifecyclePort();
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);
    const pushesAfterMount = port.ambientPushes.length;

    const timers = (suite.timeouts = captureTimeouts([100, 150], null));
    const pending = faults.holdNextWrite();
    try {
      await world.rig.type(world.edits.append(0, WORDS));
      await pending.whenParked;
      // Clean -> dirty pushes once with unsyncable: false so a frozen window
      // cannot hide its first edit; subsequent edits stay debounced (no per-key IPC).
      expect(world.registry.getOpenEpicRegistry().unsyncableWork()).toEqual([]);
      expect(port.ambientPushes).toHaveLength(pushesAfterMount + 1);
      expect(port.ambientPushes.at(-1)).toEqual([
        expect.objectContaining({
          epicId: world.epicId,
          isDirty: true,
          unsyncable: false,
        }),
      ]);
      expect(timers.pending(100)).toBe(0);

      let replied = false;
      void port.freshReply.then(() => {
        replied = true;
      });
      act(() => port.emitFresh("review-slow-idb"));
      expect(timers.pending(100)).toBe(0);
      expect(timers.pending(150)).toBe(1);
      expect(replied).toBe(false);

      // A queue/title change DURING the stalled 150ms flush schedules a 100ms
      // ambient debounce with pre-flush unsyncable:false; reply() must cancel
      // it so no stale push overwrites the unsyncable:true reply while another
      // window is still polling.
      act(() => {
        world.peekHandle()?.store.setState({ unsyncedQueueSize: 2 });
      });
      expect(timers.pending(100)).toBe(1);

      expect(timers.fire(150)).toBe(1);
      const fresh = await port.freshReply;
      expect(timers.pending(100)).toBe(0);
      expect(fresh).toEqual({
        requestId: "review-slow-idb",
        snapshot: [
          expect.objectContaining({
            epicId: world.epicId,
            isDirty: true,
            unsyncable: true,
          }),
        ],
      });

      // A subsequent queue/title change AFTER the reply firing an ambient push
      // while another window is still polling must also keep unsyncable:true.
      act(() => {
        world.peekHandle()?.store.setState({ unsyncedQueueSize: 1 });
      });
      if (timers.pending(100) > 0) {
        expect(timers.fire(100)).toBe(1);
      }
      expect(port.ambientPushes.at(-1)).toEqual([
        expect.objectContaining({
          epicId: world.epicId,
          isDirty: true,
          unsyncable: true,
        }),
      ]);
      act(() => {
        world.peekHandle()?.store.setState({ unsyncedQueueSize: 0 });
      });

      act(() => port.emitQuit("quit-slow-idb", fresh.snapshot));
      expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();
      expect(port.decisions).toEqual([]);
    } finally {
      pending.release();
    }

    // Once the held IDB write finally commits, the stalled flag clears, no
    // unilateral renderer-side proceed is sent (production Quit uses
    // aggregated: true), and the clean ambient push lets main withdraw the modal.
    await world.registry.getOpenEpicRegistry().flushHeldBodyJournal();
    expect(world.registry.getOpenEpicRegistry().unsyncableWork()).toEqual([]);
    expect(port.decisions).toEqual([]);
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();

    // While the 100ms clean push is still pending (main still caches dirty),
    // multiple consecutive offline keystrokes whose IDB commits complete in
    // between must NOT re-fire immediate dirty IPCs on every keystroke.
    expect(timers.pending(100)).toBe(1);
    const pushesWhileCleanPending = port.ambientPushes.length;
    await world.rig.type(world.edits.append(0, " one"));
    await world.registry.getOpenEpicRegistry().flushHeldBodyJournal();
    await world.rig.type(world.edits.append(0, " two"));
    await world.registry.getOpenEpicRegistry().flushHeldBodyJournal();
    expect(port.ambientPushes).toHaveLength(pushesWhileCleanPending);
    expect(world.registry.getOpenEpicRegistry().unsyncableWork()).toEqual([]);

    // Once the 100ms clean push actually lands in main, main withdraws the open
    // Quit dialog and the leading edge re-arms: the next same-batch edit pushes
    // clean->dirty once with unsyncable: false (never reactivating the cleared
    // stall on earlier cuts).
    expect(timers.fire(100)).toBe(1);
    expect(port.ambientPushes.at(-1)).toEqual([]);
    act(() => port.emitWithdraw("quit-slow-idb"));
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    expect(port.decisions).toEqual([]);
    const pushesAfterCleanSent = port.ambientPushes.length;
    const nextPending = faults.holdNextWrite();
    try {
      await world.rig.type(world.edits.append(0, " more"));
      await nextPending.whenParked;
      expect(world.registry.getOpenEpicRegistry().unsyncableWork()).toEqual([]);
      expect(port.ambientPushes).toHaveLength(pushesAfterCleanSent + 1);
      expect(port.ambientPushes.at(-1)).toEqual([
        expect.objectContaining({
          epicId: world.epicId,
          isDirty: true,
          unsyncable: false,
        }),
      ]);
      await world.rig.type(world.edits.append(0, "!"));
      expect(port.ambientPushes).toHaveLength(pushesAfterCleanSent + 1);
      expect(timers.pending(100)).toBe(0);
    } finally {
      nextPending.release();
    }
    await world.registry.getOpenEpicRegistry().flushHeldBodyJournal();
  }, 20_000);

  it("replies promptly with an unsyncable dirty row when IndexedDB throws a storage fault so Quit and relaunch gates prompt", async () => {
    const name = nextName();
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const world = await startWorld({ name, userId: FIRST_ACCOUNT });
    const port = installQuitLifecyclePort();
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);

    faults.arm(() => true);
    await world.rig.type(world.edits.append(0, WORDS));
    act(() => port.emitFresh("review-faulty-idb"));
    const fresh = await port.freshReply;

    expect(fresh).toEqual({
      requestId: "review-faulty-idb",
      snapshot: [
        expect.objectContaining({
          epicId: world.epicId,
          isDirty: true,
          unsyncable: true,
        }),
      ],
    });
    expect(await journalKeys()).toEqual([]);

    act(() => port.emitQuit("quit-faulty-idb", fresh.snapshot));
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(port.decisions).toEqual([]);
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
    const port = installQuitLifecyclePort();
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    render(<QuitInterceptBridge />);
    act(() => port.emitFresh("clean-take-review"));
    const fresh = await port.freshReply;
    act(() => port.emitQuit("quit-after-clean-take", fresh.snapshot));

    expect({
      bodies: bodies.map(({ artifactId }) => artifactId),
      fresh,
      decisions: [...port.decisions],
    }).toEqual({
      bodies: [],
      fresh: { requestId: "clean-take-review", snapshot: [] },
      decisions: [{ requestId: "quit-after-clean-take", decision: "proceed" }],
    });
  }, 20_000);
});
