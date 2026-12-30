import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { FakeBroadcastChannel } from "../test-support/fake-broadcast-channel";

// The module only needs the page check from here; the real file would load the
// whole query graph again for every window below.
vi.mock("@/lib/cloud-epic-tasks-query/query", () => ({
  isListTasksResponse: (value: unknown): boolean =>
    typeof value === "object" && value !== null && "tasks" in value,
}));

const QUERY_KEY = ["task-list"];
const IDENTITY = "pool|user|recent";
const START = new Date("2026-12-24T09:00:00Z").getTime();

interface FakeLockOptions {
  readonly signal?: AbortSignal;
  readonly ifAvailable?: boolean;
}

/** One exclusive queue per name, shared by every window. */
class FakeLocks {
  private readonly held = new Set<string>();
  private readonly waiting = new Map<string, Array<() => void>>();

  async request(
    name: string,
    options: FakeLockOptions,
    run: (lock: object | null) => unknown,
  ): Promise<unknown> {
    if (this.held.has(name)) {
      if (options.ifAvailable === true) return run(null);
      options.signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const queue = this.waiting.get(name) ?? [];
        this.waiting.set(name, queue);
        queue.push(resolve);
        options.signal?.addEventListener("abort", () => {
          const place = queue.indexOf(resolve);
          if (place === -1) return;
          queue.splice(place, 1);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }
    this.held.add(name);
    try {
      return await run({});
    } finally {
      this.held.delete(name);
      this.waiting.get(name)?.shift()?.();
    }
  }
}

function taskLight(id: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user",
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned: false,
  };
}

function page(id: string): ListTasksResponse {
  return { tasks: [taskLight(id)], hasMore: false };
}

/** A window of its own: its own copy of the modules, cache and visibility. */
async function openWindow(onScreen: boolean) {
  vi.resetModules();
  const visibility = await import("@/lib/dom/document-visibility");
  const reads = await import("@/lib/cloud-epic-tasks-query/activity-page-read");
  const firstPage =
    await import("@/lib/cloud-epic-tasks-query/first-page-refresh");
  visibility.setDesktopWindowOnScreen(onScreen);
  reads.listenForSharedPageReads();
  const queryClient = new QueryClient();
  queryClient.setQueryData(QUERY_KEY, page("first"), {
    updatedAt: START - 60_000,
  });
  const serve = vi.fn(() => Promise.resolve(page("served")));
  const refresh = (input: {
    readonly notBefore: number;
    readonly mayTakeShared: boolean;
  }) =>
    reads.readPageForActivity({
      queryClient,
      queryKey: QUERY_KEY,
      identity: IDENTITY,
      notBefore: input.notBefore,
      mayTakeShared: () => input.mayTakeShared,
      read: async () => {
        queryClient.setQueryData(QUERY_KEY, await serve());
        return { status: "success" };
      },
    });
  return {
    queryClient,
    serve,
    refresh,
    refreshSince: (notBefore: number) =>
      refresh({ notBefore, mayTakeShared: true }),
    show: () => visibility.setDesktopWindowOnScreen(true),
    readsOnShow: () => reads.claimPageReadOnShow(IDENTITY),
    holdFirstPage: (identity: string) =>
      firstPage.holdFirstPage(identity, "selection"),
    observeFirstPage: (identity: string, onRelease: () => void) =>
      firstPage.observeFirstPage(identity, onRelease),
    listed: () =>
      queryClient
        .getQueryData<ListTasksResponse>(QUERY_KEY)
        ?.tasks.map((task) => task.epic?.light?.id),
  };
}

describe("a task list read for hidden windows", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.stubGlobal("navigator", { locks: new FakeLocks() });
  });

  afterEach(() => {
    FakeBroadcastChannel.reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is sent by one of several hidden windows and shown by all of them", async () => {
    const windows = [
      await openWindow(false),
      await openWindow(false),
      await openWindow(false),
    ];

    const outcomes = await Promise.all(
      windows.map((each) => each.refreshSince(START)),
    );

    expect(windows.map((each) => each.serve.mock.calls.length)).toEqual([
      1, 0, 0,
    ]);
    expect(windows.map((each) => each.listed())).toEqual([
      ["served"],
      ["served"],
      ["served"],
    ]);
    expect(outcomes.map((outcome) => outcome?.status)).toEqual([
      "success",
      "success",
      "success",
    ]);
  });

  it("is still sent once when the page arrives after the next window's turn", async () => {
    FakeBroadcastChannel.delayMs = 20;
    const first = await openWindow(false);
    const second = await openWindow(false);

    const reads = [first.refreshSince(START), second.refreshSince(START)];
    await vi.advanceTimersByTimeAsync(20);
    await Promise.all(reads);

    expect(second.serve).not.toHaveBeenCalled();
    expect(second.listed()).toEqual(["served"]);
  });

  it("a window that can be seen always reads for itself and never waits", async () => {
    const hidden = await openWindow(false);
    const seen = await openWindow(true);
    hidden.serve.mockReturnValue(new Promise(() => undefined));
    void hidden.refreshSince(START);

    await seen.refreshSince(START);
    await seen.refreshSince(START);

    expect(seen.serve).toHaveBeenCalledTimes(2);
    expect(seen.readsOnShow()).toBe(false);
  });

  it("a hidden window waits for the read a seen window has under way", async () => {
    const seen = await openWindow(true);
    const hidden = await openWindow(false);
    const answer = Promise.withResolvers<ListTasksResponse>();
    seen.serve.mockReturnValue(answer.promise);

    const seenRead = seen.refreshSince(START);
    await vi.advanceTimersByTimeAsync(200);
    const hiddenRead = hidden.refreshSince(START);
    await vi.advanceTimersByTimeAsync(200);
    answer.resolve(page("seen"));
    await Promise.all([seenRead, hiddenRead]);

    expect(hidden.serve).not.toHaveBeenCalled();
    expect(hidden.listed()).toEqual(["seen"]);
  });

  it("keeps another window's shared page out while its first page is held", async () => {
    const reader = await openWindow(false);
    const held = await openWindow(false);
    const release = held.holdFirstPage(IDENTITY);

    await reader.refreshSince(START);
    await held.refreshSince(START);

    expect(reader.serve).toHaveBeenCalledTimes(1);
    expect(reader.listed()).toEqual(["served"]);
    expect(held.listed()).toEqual(["first"]);

    release();
    await held.refreshSince(START);

    expect(held.listed()).toEqual(["served"]);
  });

  it("wakes only the current observer after an unmount and remount", async () => {
    const window = await openWindow(false);
    const release = window.holdFirstPage(IDENTITY);
    const oldObserver = vi.fn();
    const currentWake = Promise.withResolvers<void>();
    const otherWake = Promise.withResolvers<void>();
    const events: string[] = [];
    const currentObserver = vi.fn(() => {
      events.push("current");
      currentWake.resolve();
    });
    const otherObserver = vi.fn(() => {
      events.push("other");
      otherWake.resolve();
    });
    oldObserver.mockImplementation(() => events.push("old"));
    const unsubscribeOld = window.observeFirstPage(IDENTITY, oldObserver);
    unsubscribeOld();
    const unsubscribeCurrent = window.observeFirstPage(
      IDENTITY,
      currentObserver,
    );

    release();
    const rehold = window.holdFirstPage(IDENTITY);
    const releaseOther = window.holdFirstPage("other");
    const unsubscribeOther = window.observeFirstPage("other", otherObserver);
    expect(oldObserver).not.toHaveBeenCalled();
    expect(currentObserver).not.toHaveBeenCalled();
    expect(events).toEqual([]);

    releaseOther();
    await otherWake.promise;
    expect(events).toEqual(["other"]);
    expect(currentObserver).not.toHaveBeenCalled();

    rehold();
    await currentWake.promise;
    expect(oldObserver).not.toHaveBeenCalled();
    expect(currentObserver).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["other", "current"]);
    unsubscribeCurrent();
    unsubscribeOther();
  });

  it("reads again once shown after taking another window's page", async () => {
    const first = await openWindow(false);
    const second = await openWindow(false);
    await first.refreshSince(START);
    await second.refreshSince(START);

    expect(second.readsOnShow()).toBe(false);
    first.show();
    second.show();

    expect(first.readsOnShow()).toBe(false);
    expect(second.readsOnShow()).toBe(true);
    expect(second.readsOnShow()).toBe(false);
  });

  it.each([
    {
      why: "the answer began before the change it is for",
      after: 0,
      arrange: () => ({ notBefore: START + 1, mayTakeShared: true }),
    },
    {
      why: "the answer is too old",
      after: 5_001,
      arrange: () => ({ notBefore: START, mayTakeShared: true }),
    },
    {
      why: "the window has more pages loaded",
      after: 0,
      arrange: () => ({ notBefore: START, mayTakeShared: false }),
    },
    {
      why: "the list was changed here after the answer began",
      after: 10,
      arrange: (queryClient: QueryClient) => {
        queryClient.setQueryData(QUERY_KEY, page("renamed here"));
        return { notBefore: START, mayTakeShared: true };
      },
    },
    {
      why: "the list was marked out of date here",
      after: 0,
      arrange: (queryClient: QueryClient) => {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        return { notBefore: START, mayTakeShared: true };
      },
    },
  ])("a hidden window reads for itself when $why", async (example) => {
    const other = await openWindow(false);
    const hidden = await openWindow(false);
    await other.refreshSince(START);
    await vi.advanceTimersByTimeAsync(example.after);

    await hidden.refresh(example.arrange(hidden.queryClient));

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("does not hand on a page that still waits for its cloud half", async () => {
    const other = await openWindow(false);
    const hidden = await openWindow(false);
    other.serve.mockResolvedValue({
      ...page("local"),
      completeness: {
        cloudPage: "pending",
        facets: "partial",
        localRows: "present",
        sort: "loaded-union",
      },
    });
    await other.refreshSince(START);

    await hidden.refreshSince(START);

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("does not hand on a page whose cloud half was unavailable", async () => {
    const other = await openWindow(false);
    const hidden = await openWindow(false);
    other.serve.mockResolvedValue({
      ...page("offline"),
      completeness: {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "present",
        sort: "loaded-union",
      },
    });
    await other.refreshSince(START);

    await hidden.refreshSince(START);

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("carries the computer's local contribution with a pool page and refuses a mismatched peer", async () => {
    const contribution = {
      kind: "contributed" as const,
      read: {
        complete: true,
        willComplete: false,
        localHomeRows: [taskLight("local-only")],
        preservedRows: [],
        tombstonedEpicIds: ["deleted-on-host"],
        localRows: "present" as const,
      },
    };
    const appliedSame: unknown[] = [];
    const appliedOther: unknown[] = [];

    // Drive three isolated windows directly with pool local-contribution hooks.
    vi.resetModules();
    const visA = await import("@/lib/dom/document-visibility");
    const readsA =
      await import("@/lib/cloud-epic-tasks-query/activity-page-read");
    visA.setDesktopWindowOnScreen(false);
    readsA.listenForSharedPageReads();
    const qcA = new QueryClient();
    qcA.setQueryData(QUERY_KEY, page("first"), { updatedAt: START - 60_000 });

    vi.resetModules();
    const visB = await import("@/lib/dom/document-visibility");
    const readsB =
      await import("@/lib/cloud-epic-tasks-query/activity-page-read");
    visB.setDesktopWindowOnScreen(false);
    readsB.listenForSharedPageReads();
    const qcB = new QueryClient();
    qcB.setQueryData(QUERY_KEY, page("first"), { updatedAt: START - 60_000 });

    vi.resetModules();
    const visC = await import("@/lib/dom/document-visibility");
    const readsC =
      await import("@/lib/cloud-epic-tasks-query/activity-page-read");
    visC.setDesktopWindowOnScreen(false);
    readsC.listenForSharedPageReads();
    const qcC = new QueryClient();
    qcC.setQueryData(QUERY_KEY, page("first"), { updatedAt: START - 60_000 });

    const serveB = vi.fn(() => Promise.resolve(page("b-own")));
    const serveC = vi.fn(() => Promise.resolve(page("c-own")));

    await readsA.readPageForActivity({
      queryClient: qcA,
      queryKey: QUERY_KEY,
      identity: IDENTITY,
      notBefore: START,
      mayTakeShared: () => true,
      expectedLocalPeerId: () => "peer-1",
      readLocalContribution: () => ({
        peerId: "peer-1",
        contribution,
        readStartedAt: START - 5,
      }),
      read: () => {
        qcA.setQueryData(QUERY_KEY, page("pool-fresh"));
        return Promise.resolve({ status: "success" });
      },
    });
    await readsB.readPageForActivity({
      queryClient: qcB,
      queryKey: QUERY_KEY,
      identity: IDENTITY,
      notBefore: START,
      mayTakeShared: () => true,
      expectedLocalPeerId: () => "peer-1",
      applyLocalContribution: (local) => appliedSame.push(local) > 0,
      read: async () => {
        qcB.setQueryData(QUERY_KEY, await serveB());
        return { status: "success" };
      },
    });
    await readsC.readPageForActivity({
      queryClient: qcC,
      queryKey: QUERY_KEY,
      identity: IDENTITY,
      notBefore: START,
      mayTakeShared: () => true,
      expectedLocalPeerId: () => "peer-2",
      applyLocalContribution: (local) => appliedOther.push(local) > 0,
      read: async () => {
        qcC.setQueryData(QUERY_KEY, await serveC());
        return { status: "success" };
      },
    });

    expect(serveB).not.toHaveBeenCalled();
    expect(appliedSame).toEqual([
      { peerId: "peer-1", contribution, readStartedAt: START - 5 },
    ]);
    expect(serveC).toHaveBeenCalledTimes(1);
    expect(appliedOther).toEqual([]);
  });

  it("drops a queued turn without reading or writing when its target signs out", async () => {
    const holder = await openWindow(false);
    const holderDone = Promise.withResolvers<ListTasksResponse>();
    holder.serve.mockReturnValue(holderDone.promise);
    const firstRead = holder.refreshSince(START);

    vi.resetModules();
    const vis = await import("@/lib/dom/document-visibility");
    const reads =
      await import("@/lib/cloud-epic-tasks-query/activity-page-read");
    vis.setDesktopWindowOnScreen(false);
    reads.listenForSharedPageReads();
    const qc = new QueryClient();
    qc.setQueryData(QUERY_KEY, page("user-a-initial"), {
      updatedAt: START - 60_000,
    });
    let current = true;
    const ownRead = vi.fn(() => Promise.resolve({ status: "success" }));
    const queued = reads.readPageForActivity({
      queryClient: qc,
      queryKey: QUERY_KEY,
      identity: IDENTITY,
      notBefore: START,
      mayTakeShared: () => true,
      isTargetCurrent: () => current,
      read: ownRead,
    });

    current = false;
    holderDone.resolve(page("user-a-fresh"));
    await Promise.all([firstRead, queued]);

    expect(ownRead).not.toHaveBeenCalled();
    expect(
      qc.getQueryData<ListTasksResponse>(QUERY_KEY)?.tasks[0]?.epic?.light?.id,
    ).toBe("user-a-initial");
    vis.setDesktopWindowOnScreen(true);
    expect(reads.claimPageReadOnShow(IDENTITY)).toBe(false);
  });

  it("does not double-dispatch when shown while queued after a taken page", async () => {
    const first = await openWindow(false);
    const second = await openWindow(false);
    await first.refreshSince(START);
    await second.refreshSince(START);

    const stuck = Promise.withResolvers<ListTasksResponse>();
    first.serve.mockReturnValue(stuck.promise);
    void first.refreshSince(START + 10);

    const queued = second.refreshSince(START + 10);
    second.show();
    // An active activity read already wakes on show; readOnShow must not fire a second RPC.
    expect(second.readsOnShow()).toBe(false);
    await queued;

    expect(second.serve).toHaveBeenCalledTimes(1);
    expect(second.readsOnShow()).toBe(false);
  });

  it("keeps read-on-show owed if an attempted read fails", async () => {
    const first = await openWindow(false);
    const second = await openWindow(false);
    await first.refreshSince(START);
    await second.refreshSince(START);

    second.serve.mockRejectedValueOnce(new Error("offline"));
    await expect(second.refreshSince(START + 10)).rejects.toThrow("offline");

    second.show();
    expect(second.readsOnShow()).toBe(true);
  });

  it("takes no page it heard of before the clock was set back, also once the clock has caught up", async () => {
    const other = await openWindow(false);
    const hidden = await openWindow(false);
    await other.refreshSince(START);
    vi.setSystemTime(START - 2_000);
    // Newer than the other window's page, and dated before it.
    hidden.queryClient.setQueryData(QUERY_KEY, page("newer"), {
      updatedAt: START - 1_000,
    });

    await vi.advanceTimersByTimeAsync(2_500);
    await hidden.refreshSince(START);

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("does not hand on a page when the clock was set back while it was read", async () => {
    const other = await openWindow(false);
    const hidden = await openWindow(false);
    other.serve.mockImplementation(() => {
      vi.setSystemTime(START - 100);
      return Promise.resolve(page("older"));
    });
    await other.refreshSince(START);
    hidden.queryClient.setQueryData(QUERY_KEY, page("newer"), {
      updatedAt: START - 50,
    });

    await vi.advanceTimersByTimeAsync(200);
    await hidden.refreshSince(START);

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("does not broadcast a read that finished after the shared-age limit", async () => {
    const first = await openWindow(false);
    const second = await openWindow(false);
    const delayed = Promise.withResolvers<ListTasksResponse>();
    first.serve.mockReturnValue(delayed.promise);

    const slowRead = first.refreshSince(START);
    await vi.advanceTimersByTimeAsync(6_000);
    delayed.resolve(page("too-late"));
    await slowRead;

    await second.refreshSince(START);
    expect(second.serve).toHaveBeenCalledTimes(1);
  });

  it("does not wait for ever behind a read that never ends", async () => {
    const stuck = await openWindow(false);
    const hidden = await openWindow(false);
    stuck.serve.mockReturnValue(new Promise(() => undefined));
    void stuck.refreshSince(START);

    const read = hidden.refreshSince(START);
    await vi.advanceTimersByTimeAsync(5_250);
    await read;

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("reads at once when it is shown while it waits", async () => {
    const stuck = await openWindow(false);
    const hidden = await openWindow(false);
    stuck.serve.mockReturnValue(new Promise(() => undefined));
    void stuck.refreshSince(START);
    const read = hidden.refreshSince(START);

    hidden.show();
    await read;

    expect(hidden.serve).toHaveBeenCalledTimes(1);
  });

  it("first-page-refresh helper holds a synchronously accepted page until renewal", async () => {
    const {
      checkFirstPageCommit,
      completeFirstPageRefresh,
      firstPageHeld,
      holdFirstPage,
      requestedFirstPage,
    } = await import("@/lib/cloud-epic-tasks-query/first-page-refresh");
    const queryClient = new QueryClient();
    queryClient.setQueryData(QUERY_KEY, page("before"));
    let release: (() => void) | undefined;
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success") {
        release = holdFirstPage(IDENTITY, "selection");
      }
    });

    queryClient.setQueryData(QUERY_KEY, page("accepted"));
    const query = queryClient.getQueryCache().find({
      queryKey: QUERY_KEY,
      exact: true,
    });
    if (!query) throw new Error("Expected the accepted query");
    expect(
      queryClient.getQueryData<ListTasksResponse>(QUERY_KEY)?.tasks[0]?.epic
        ?.light?.id,
    ).toBe("accepted");
    expect(firstPageHeld(IDENTITY, true)).toBe(true);
    expect(() => checkFirstPageCommit(IDENTITY, query, false)).toThrow();
    expect(requestedFirstPage(IDENTITY, query, "resume", 0)).toBeNull();

    release?.();
    expect(firstPageHeld(IDENTITY, true)).toBe(false);
    expect(requestedFirstPage(IDENTITY, query, "resume", 0)).toBe("list");
    completeFirstPageRefresh(query);
    expect(requestedFirstPage(IDENTITY, query, "resume", 0)).toBeNull();
  });

  it("overlaps cursor and selection holds and wakes only the current observer", async () => {
    const {
      checkFirstPageCommit,
      completeFirstPageRefresh,
      firstPageHeld,
      holdFirstPage,
      observeFirstPage,
      requestedFirstPage,
    } = await import("@/lib/cloud-epic-tasks-query/first-page-refresh");
    const queryClient = new QueryClient();
    queryClient.setQueryData(QUERY_KEY, page("held"));
    const query = queryClient.getQueryCache().find({
      queryKey: QUERY_KEY,
      exact: true,
    });
    const otherKey = ["other-task-list"];
    queryClient.setQueryData(otherKey, page("other"));
    const otherQuery = queryClient.getQueryCache().find({
      queryKey: otherKey,
      exact: true,
    });
    if (!query || !otherQuery) throw new Error("Expected both cached queries");
    const releaseCursor = holdFirstPage(IDENTITY, "cursor");
    const releaseSelection = holdFirstPage(IDENTITY, "selection");
    expect(() => checkFirstPageCommit(IDENTITY, query, true)).toThrow();

    const oldObserver = vi.fn();
    const currentObserver = vi.fn();
    const otherWake = Promise.withResolvers<void>();
    const wake = Promise.withResolvers<void>();
    const events: string[] = [];
    oldObserver.mockImplementation(() => events.push("old"));
    currentObserver.mockImplementation(() => {
      events.push("current");
      wake.resolve();
    });
    const otherObserver = vi.fn(() => {
      events.push("other");
      otherWake.resolve();
    });
    const stopOld = observeFirstPage(IDENTITY, oldObserver);
    stopOld();
    const stopCurrent = observeFirstPage(IDENTITY, currentObserver);
    const releaseOther = holdFirstPage("other", "cursor");
    const stopOther = observeFirstPage("other", otherObserver);
    releaseCursor();
    expect(firstPageHeld(IDENTITY, true)).toBe(true);
    expect(currentObserver).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(requestedFirstPage(IDENTITY, otherQuery, "resume", 0)).toBeNull();

    releaseOther();
    await otherWake.promise;
    expect(events).toEqual(["other"]);
    expect(currentObserver).not.toHaveBeenCalled();

    releaseSelection();
    await wake.promise;
    expect(oldObserver).not.toHaveBeenCalled();
    expect(currentObserver).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["other", "current"]);
    expect(requestedFirstPage(IDENTITY, query, "resume", 0)).toBe("list");
    expect(requestedFirstPage(IDENTITY, otherQuery, "resume", 0)).toBeNull();
    completeFirstPageRefresh(query);
    expect(requestedFirstPage(IDENTITY, query, "resume", 0)).toBeNull();
    stopCurrent();
    stopOther();
  });
});
