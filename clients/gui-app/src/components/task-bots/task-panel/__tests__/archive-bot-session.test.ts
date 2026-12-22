import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ArchivedBotPreviewRow,
  PreviewArchivedBotsRequest,
} from "@traycer/protocol/host/epic/archived-bot-preview";
import type {
  ArchivedThreadPreviewParent,
  ArchivedThreadPreviewRow,
  PreviewArchivedThreadsRequest,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createArchiveThreadSession,
  previewParentKey,
  type ArchiveThreadSession,
  type ThreadPreviewSurface,
} from "../archive-thread-session";

/**
 * The archived bot roots and the archived threads under them, through the one
 * session. Roots page in a view of their own (`root-view-N`); a root's threads
 * page in the task's thread view (`thread-view-N`). A test settles every read
 * itself and waits for the event-loop boundary after each step.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["queueMicrotask"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const EPIC_ID = "epic-1";
const VIEWER = "viewer-1";
const SERVING = "host-serving";

async function quiet(): Promise<void> {
  await vi.runAllTimersAsync();
}

interface Call<Request> {
  readonly request: Request;
  readonly signal: AbortSignal;
  settle(reply: unknown): void;
  fail(error: Error): void;
}

function recorder<Request>() {
  const calls: Call<Request>[] = [];
  const read = vi.fn(
    (request: Request, signal: AbortSignal) =>
      new Promise<unknown>((resolve, reject) => {
        calls.push({ request, signal, settle: resolve, fail: reject });
      }),
  );
  return { calls, read };
}

function nth<Request>(calls: readonly Call<Request>[], index: number) {
  const call = calls.at(index);
  if (call === undefined) throw new Error(`no read #${String(index)}`);
  return call;
}

function harness() {
  const roots = recorder<PreviewArchivedBotsRequest>();
  const threads = recorder<PreviewArchivedThreadsRequest>();
  const membership = { roots: true, threads: true };
  const session = createArchiveThreadSession({
    epicId: EPIC_ID,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    read: threads.read,
    current: () => membership.threads,
    bots: {
      read: roots.read,
      current: () => membership.roots,
    },
  });
  return {
    session,
    membership,
    rootCalls: roots.calls,
    rootRead: roots.read,
    threadCalls: threads.calls,
    threadRead: threads.read,
  };
}

/** A surface subscribed as a pane does, with its roots surface subscribed too. */
function pane(session: ArchiveThreadSession) {
  const surface = session.createSurface();
  surface.subscribe(() => undefined);
  const roots = surface.bots;
  if (roots === null) throw new Error("the surface has no roots");
  roots.subscribe(() => undefined);
  return { surface, roots };
}

/** The `index`th archived bot; a higher index was archived earlier. */
function rootRow(index: number): ArchivedBotPreviewRow {
  return {
    chatId: `root-${String(index).padStart(2, "0")}`,
    ownerUserId: "owner-1",
    originHostId: "host-a",
    title: `Root ${String(index)}`,
    archivedAt: 1_000 - index,
    updatedAt: 1,
    appearance: null,
    archivedThreadCount: 2,
  };
}

function rootRows(from: number, count: number): ArchivedBotPreviewRow[] {
  return Array.from({ length: count }, (_, index) => rootRow(from + index));
}

function asParent(row: ArchivedBotPreviewRow): ArchivedThreadPreviewParent {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    originHostId: row.originHostId,
  };
}

interface RootWire {
  readonly view: string;
  readonly transition: "bootstrap" | "stable" | "reset";
}

function rootScope(request: PreviewArchivedBotsRequest) {
  return {
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    previousView: request.view,
    after: request.kind === "continue" ? request.cursor : null,
  };
}

function rootPage(
  request: PreviewArchivedBotsRequest,
  wire: RootWire,
  rows: readonly ArchivedBotPreviewRow[],
  next: string | null,
) {
  return {
    ...rootScope(request),
    kind: "page" as const,
    view: wire.view,
    transition: wire.transition,
    rows,
    next,
  };
}

function rootExpired(request: PreviewArchivedBotsRequest) {
  return { ...rootScope(request), kind: "expired" as const };
}

const ROOT_BOOTSTRAP: RootWire = {
  view: "root-view-1",
  transition: "bootstrap",
};
const ROOT_STABLE: RootWire = { view: "root-view-1", transition: "stable" };

/** The first root page: 3 bots and `cursor-1`, or fewer and none. */
function firstRoots(request: PreviewArchivedBotsRequest, total: number) {
  return rootPage(
    request,
    ROOT_BOOTSTRAP,
    rootRows(0, Math.min(total, 3)),
    total > 3 ? "cursor-1" : null,
  );
}

function threadOf(
  parent: ArchivedThreadPreviewParent,
  n: number,
): ArchivedThreadPreviewRow {
  return {
    kind: "archive-thread-preview",
    chatId: `${parent.chatId}-t${String(n).padStart(2, "0")}`,
    ownerUserId: parent.ownerUserId,
    originHostId: parent.originHostId,
    title: `Thread ${String(n)}`,
    createdAt: 1_000 - n,
    updatedAt: 1_000 - n,
    archived: true,
    archivedAt: 5,
    threadOf: parent.chatId,
    chatKind: "thread",
    pendingMove: false,
  };
}

function threadsOf(parent: ArchivedThreadPreviewParent, count: number) {
  return Array.from({ length: count }, (_, index) => threadOf(parent, index));
}

interface ThreadWire {
  readonly view: string;
  readonly transition:
    | { readonly kind: "bootstrap" }
    | { readonly kind: "reset" }
    | {
        readonly kind: "delta";
        readonly invalidatedParents: ArchivedThreadPreviewParent[];
      };
}

const THREAD_BOOTSTRAP: ThreadWire = {
  view: "thread-view-1",
  transition: { kind: "bootstrap" },
};

function threadPages(
  request: PreviewArchivedThreadsRequest,
  wire: ThreadWire,
  rowsFor: (parent: ArchivedThreadPreviewParent) => ArchivedThreadPreviewRow[],
) {
  const asked =
    request.kind === "first"
      ? request.parents.map((parent) => ({ parent, after: null }))
      : [{ parent: request.parent, after: request.cursor }];
  return {
    kind: "pages" as const,
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    previousView: request.view,
    view: wire.view,
    transition: wire.transition,
    groups: asked.map(({ parent, after }) => ({
      kind: "page" as const,
      parent,
      after,
      rows: rowsFor(parent),
      next: null,
    })),
  };
}

/** The same reply with its groups' continuation set. */
function withNext<Reply extends { groups: readonly object[] }>(
  reply: Reply,
  next: string | null,
) {
  return {
    ...reply,
    groups: reply.groups.map((group) => ({ ...group, next })),
  };
}

function ids(rows: readonly { readonly chatId: string }[]): string[] {
  return rows.map((row) => row.chatId);
}

function threadEntry(
  surface: ThreadPreviewSurface,
  row: ArchivedBotPreviewRow,
) {
  return surface.getSnapshot().get(previewParentKey(asParent(row)));
}

function loadMore(roots: { getSnapshot(): { loadMore: (() => void) | null } }) {
  const press = roots.getSnapshot().loadMore;
  if (press === null) throw new Error("no loadMore");
  press();
}

/** A pane with its first 3 roots shown and the root view held. */
async function withFirstRoots() {
  const made = harness();
  const one = pane(made.session);
  one.surface.setDemand([]);
  await quiet();
  const first = nth(made.rootCalls, 0);
  first.settle(firstRoots(first.request, 9));
  await quiet();
  return { ...made, ...one };
}

describe("the archive session's roots", () => {
  it("reads the first root page when a pane is visible, not while it is suspended, and never continues by itself", async () => {
    const { session, rootCalls, rootRead } = harness();
    const { surface, roots } = pane(session);

    surface.setDemand(null);
    await quiet();
    expect(rootRead).not.toHaveBeenCalled();

    surface.setDemand([]);
    expect(rootRead).not.toHaveBeenCalled();
    expect(roots.getSnapshot().status).toBe("loading");
    await quiet();
    expect(rootRead).toHaveBeenCalledTimes(1);
    const first = nth(rootCalls, 0);
    expect(first.request).toMatchObject({ kind: "first", view: null });

    first.settle(firstRoots(first.request, 9));
    await quiet();
    expect(roots.getSnapshot()).toMatchObject({ status: "ready" });
    expect(ids(roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));
    expect(roots.getSnapshot().loadMore).not.toBeNull();
    expect(roots.getSnapshot().retry).toBeNull();
    expect(rootRead).toHaveBeenCalledTimes(1);
  });

  it("joins two panes on one root read, gives each its own depth, and answers a second pane's press from the retained rows", async () => {
    const { session, rootCalls, rootRead } = harness();
    const left = pane(session);
    const right = pane(session);
    left.surface.setDemand([]);
    right.surface.setDemand([]);
    await quiet();
    expect(rootRead).toHaveBeenCalledTimes(1);
    const first = nth(rootCalls, 0);
    first.settle(firstRoots(first.request, 9));
    await quiet();

    loadMore(left.roots);
    await quiet();
    const more = nth(rootCalls, 1);
    expect(more.request).toMatchObject({
      kind: "continue",
      view: "root-view-1",
      cursor: "cursor-1",
    });
    more.settle(
      rootPage(more.request, ROOT_STABLE, rootRows(3, 3), "cursor-2"),
    );
    await quiet();
    expect(ids(left.roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 6)));
    expect(ids(right.roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));

    loadMore(right.roots);
    await quiet();
    expect(rootRead).toHaveBeenCalledTimes(2);
    expect(ids(right.roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 6)));
    expect(left.roots.getSnapshot().loadMore).not.toBeNull();
    expect(rootRead).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a suffix that repeats a held bot",
      () => rootRows(1, 1).concat(rootRows(6, 2)),
    ],
    [
      "a suffix that does not follow the last row",
      () => rootRows(0, 1).concat(rootRows(7, 2)),
    ],
    ["an empty suffix after a cursor", () => []],
  ])(
    "holds %s as retry, keeps the shown roots, and retries the same cursor only on its retry",
    async (_name, suffix) => {
      const { roots, rootCalls, rootRead } = await withFirstRoots();
      loadMore(roots);
      await quiet();
      const more = nth(rootCalls, 1);
      more.settle(rootPage(more.request, ROOT_STABLE, suffix(), null));
      await quiet();

      expect(roots.getSnapshot().status).toBe("retry");
      expect(ids(roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));
      expect(rootRead).toHaveBeenCalledTimes(2);

      const retry = roots.getSnapshot().retry;
      if (retry === null) throw new Error("no retry");
      retry();
      await quiet();
      expect(nth(rootCalls, 2).request).toMatchObject({
        kind: "continue",
        view: "root-view-1",
        cursor: "cursor-1",
      });
    },
  );

  it("holds a cursor that comes back to an earlier one (A, B, A) as retry and keeps the 6 shown", async () => {
    const { roots, rootCalls, rootRead } = await withFirstRoots();
    loadMore(roots);
    await quiet();
    const second = nth(rootCalls, 1);
    second.settle(
      rootPage(second.request, ROOT_STABLE, rootRows(3, 3), "cursor-2"),
    );
    await quiet();
    loadMore(roots);
    await quiet();
    const third = nth(rootCalls, 2);
    third.settle(
      rootPage(third.request, ROOT_STABLE, rootRows(6, 3), "cursor-1"),
    );
    await quiet();

    expect(roots.getSnapshot().status).toBe("retry");
    expect(ids(roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 6)));
    expect(rootRead).toHaveBeenCalledTimes(3);
  });

  it("reads the first roots again under the held view when a pane resumes while another stays visible, and keeps the rows and cursor on a stable answer", async () => {
    const { session, rootCalls } = harness();
    const resuming = pane(session);
    const staying = pane(session);
    resuming.surface.setDemand([]);
    staying.surface.setDemand([]);
    await quiet();
    const first = nth(rootCalls, 0);
    first.settle(firstRoots(first.request, 9));
    await quiet();

    resuming.surface.setDemand(null);
    await quiet();
    resuming.surface.setDemand([]);
    await quiet();
    const again = nth(rootCalls, 1);
    expect(again.request).toMatchObject({
      kind: "first",
      view: "root-view-1",
    });
    expect(resuming.roots.getSnapshot().rows).toEqual([]);
    expect(resuming.roots.getSnapshot().status).toBe("loading");
    expect(ids(staying.roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));

    again.settle(
      rootPage(again.request, ROOT_STABLE, rootRows(0, 3), "cursor-1"),
    );
    await quiet();
    expect(ids(resuming.roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));
    expect(resuming.roots.getSnapshot().status).toBe("ready");
    expect(resuming.roots.getSnapshot().loadMore).not.toBeNull();
    expect(rootCalls).toHaveLength(2);
  });

  it("retires the root view when every pane is suspended, so the first pane back reads under none", async () => {
    const { session, rootCalls } = harness();
    const left = pane(session);
    const right = pane(session);
    left.surface.setDemand([]);
    right.surface.setDemand([]);
    await quiet();
    const first = nth(rootCalls, 0);
    first.settle(firstRoots(first.request, 9));
    await quiet();

    left.surface.setDemand(null);
    right.surface.setDemand(null);
    await quiet();
    left.surface.setDemand([]);
    await quiet();

    expect(nth(rootCalls, 1).request).toMatchObject({
      kind: "first",
      view: null,
    });
    expect(left.roots.getSnapshot().rows).toEqual([]);
  });

  it("holds a late root reply as nothing when its pane left before it settled", async () => {
    const { session, rootCalls } = harness();
    const { surface, roots } = pane(session);
    surface.setDemand([]);
    await quiet();
    const first = nth(rootCalls, 0);
    surface.setDemand(null);
    await quiet();
    expect(first.signal.aborted).toBe(true);

    first.settle(firstRoots(first.request, 9));
    await quiet();
    expect(roots.getSnapshot().rows).toEqual([]);
  });
});

describe("the archive session's threads under an archived bot", () => {
  /** Roots shown, and the first root's threads read under `thread-view-1`. */
  async function withRootThreads() {
    const made = await withFirstRoots();
    const row = made.roots.getSnapshot().rows[0];
    made.surface.setDemand([{ root: row }]);
    await quiet();
    const first = nth(made.threadCalls, 0);
    first.settle(
      threadPages(first.request, THREAD_BOOTSTRAP, (parent) =>
        threadsOf(parent, 2),
      ),
    );
    await quiet();
    return { ...made, row };
  }

  it("reads an archived bot's threads for an exact root row, in a view of its own", async () => {
    const { surface, row, threadCalls, rootCalls } = await withRootThreads();

    expect(nth(threadCalls, 0).request).toMatchObject({
      kind: "first",
      view: null,
      parents: [asParent(row)],
    });
    expect(nth(rootCalls, 0).request).toMatchObject({ view: null });
    expect(threadEntry(surface, row)).toMatchObject({ status: "ready" });
    expect(ids(threadEntry(surface, row)?.rows ?? [])).toEqual(
      ids(threadsOf(asParent(row), 2)),
    );
  });

  it("retires the roots and their threads on an expired continuation, then reads the first roots again", async () => {
    const { surface, roots, row, rootCalls, threadCalls } =
      await withRootThreads();

    loadMore(roots);
    await quiet();
    const more = nth(rootCalls, 1);
    more.settle(rootExpired(more.request));
    await quiet();

    expect(threadEntry(surface, row)?.rows ?? []).toEqual([]);
    expect(threadEntry(surface, row)?.status).not.toBe("ready");
    expect(roots.getSnapshot().status).toBe("loading");
    expect(nth(rootCalls, 2).request.kind).toBe("first");
    expect(threadCalls).toHaveLength(1);
    expect(roots.getSnapshot().loadMore).toBeNull();
  });

  it("retires the whole root view and its threads when the roots are reconciled, reads none for it again until a new accepted row is demanded", async () => {
    const { session, surface, roots, row, rootCalls, threadCalls } =
      await withRootThreads();

    session.reconcile(new Set([row.chatId]));
    await quiet();

    expect(roots.getSnapshot().status).toBe("loading");
    expect(threadEntry(surface, row)?.rows ?? []).toEqual([]);
    const again = nth(rootCalls, 1);
    expect(again.request).toMatchObject({ kind: "first", view: null });
    again.settle(
      rootPage(
        again.request,
        { view: "root-view-2", transition: "bootstrap" },
        rootRows(0, 3),
        null,
      ),
    );
    await quiet();
    expect(roots.getSnapshot().status).toBe("ready");
    expect(ids(roots.getSnapshot().rows)).toEqual(ids(rootRows(0, 3)));
    expect(roots.getSnapshot().loadMore).toBeNull();
    expect(threadCalls).toHaveLength(1);

    const accepted = roots.getSnapshot().rows[0];
    expect(accepted).not.toBe(row);
    surface.setDemand([{ root: accepted }]);
    await quiet();
    expect(threadCalls).toHaveLength(2);
    const fresh = nth(threadCalls, 1);
    expect(fresh.request).toMatchObject({
      kind: "first",
      parents: [asParent(accepted)],
    });
    fresh.settle(
      threadPages(
        fresh.request,
        {
          view: "thread-view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (parent) => [threadOf(parent, 5), threadOf(parent, 6)],
      ),
    );
    await quiet();
    expect(ids(threadEntry(surface, accepted)?.rows ?? [])).toEqual([
      `${accepted.chatId}-t05`,
      `${accepted.chatId}-t06`,
    ]);
  });

  it("starts both views again from none on a restart", async () => {
    const { session, surface, roots, row, rootCalls, threadCalls } =
      await withRootThreads();

    session.restart();
    await quiet();

    expect(roots.getSnapshot().rows).toEqual([]);
    expect(threadEntry(surface, row)?.rows ?? []).toEqual([]);
    expect(nth(rootCalls, 1).request).toMatchObject({
      kind: "first",
      view: null,
    });
    expect(threadCalls).toHaveLength(1);
  });

  it("retires a root a thread delta invalidates, and drops a root continuation that was pending", async () => {
    const { surface, roots, row, rootCalls, threadCalls } =
      await withRootThreads();
    loadMore(roots);
    await quiet();
    const pending = nth(rootCalls, 1);

    surface.setDemand([{ root: row }, { root: roots.getSnapshot().rows[1] }]);
    await quiet();
    const second = nth(threadCalls, 1);
    second.settle(
      threadPages(
        second.request,
        {
          view: "thread-view-2",
          transition: {
            kind: "delta",
            invalidatedParents: [asParent(row)],
          },
        },
        (parent) => threadsOf(parent, 1),
      ),
    );
    await quiet();

    pending.settle(
      rootPage(pending.request, ROOT_STABLE, rootRows(3, 3), null),
    );
    await quiet();
    expect(ids(roots.getSnapshot().rows)).not.toContain("root-03");
    expect(roots.getSnapshot().status).not.toBe("ready");
    expect(nth(rootCalls, 2).request).toMatchObject({
      kind: "first",
      view: null,
    });
  });

  it("retires the whole root view on a thread delta that invalidates a retained root even at an unchanged count, and reads new threads only after the accepted row is demanded", async () => {
    const { surface, roots, row, rootCalls, threadCalls } =
      await withRootThreads();
    const other = roots.getSnapshot().rows[1];

    surface.setDemand([{ root: row }, { root: other }]);
    await quiet();
    const batch = nth(threadCalls, 1);
    batch.settle(
      threadPages(
        batch.request,
        {
          view: "thread-view-2",
          transition: { kind: "delta", invalidatedParents: [asParent(row)] },
        },
        (parent) => threadsOf(parent, 2),
      ),
    );
    await quiet();

    expect(roots.getSnapshot().status).toBe("loading");
    expect(threadEntry(surface, row)?.rows ?? []).toEqual([]);
    const again = nth(rootCalls, 1);
    expect(again.request).toMatchObject({ kind: "first", view: null });
    expect(threadCalls).toHaveLength(2);
    again.settle(
      rootPage(
        again.request,
        { view: "root-view-2", transition: "bootstrap" },
        rootRows(0, 3),
        null,
      ),
    );
    await quiet();
    expect(threadCalls).toHaveLength(2);

    const accepted = roots.getSnapshot().rows[0];
    expect(accepted).not.toBe(row);
    surface.setDemand([{ root: accepted }]);
    await quiet();
    const fresh = nth(threadCalls, 2);
    expect(fresh.request).toMatchObject({
      kind: "first",
      parents: [asParent(accepted)],
    });
    fresh.settle(
      threadPages(
        fresh.request,
        {
          view: "thread-view-2",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (parent) => [threadOf(parent, 5), threadOf(parent, 6)],
      ),
    );
    await quiet();
    expect(threadEntry(surface, accepted)).toMatchObject({ status: "ready" });
    expect(ids(threadEntry(surface, accepted)?.rows ?? [])).toEqual([
      `${accepted.chatId}-t05`,
      `${accepted.chatId}-t06`,
    ]);
    expect(threadCalls.every(({ request }) => request.kind === "first")).toBe(
      true,
    );
  });

  it.each([
    ["more threads than its count", 3, null],
    ["a page that continues past its count", 3, "thread-cursor-1"],
    ["fewer threads than its count", 1, null],
  ])(
    "retires the root and reads it again when its threads are %s",
    async (_name, count, next) => {
      const made = await withFirstRoots();
      const row = made.roots.getSnapshot().rows[0];
      made.surface.setDemand([{ root: row }]);
      await quiet();
      const first = nth(made.threadCalls, 0);
      const page = threadPages(first.request, THREAD_BOOTSTRAP, (parent) =>
        threadsOf(parent, count),
      );
      first.settle({
        ...page,
        groups: page.groups.map((group) => ({ ...group, next })),
      });
      await quiet();

      expect(made.roots.getSnapshot().status).toBe("loading");
      expect(nth(made.rootCalls, 1).request.kind).toBe("first");
      expect(threadEntry(made.surface, row)?.status).not.toBe("ready");
    },
  );

  it("drops a late thread reply for a root that was retired, and a late root reply that a thread delta superseded, whichever settles last", async () => {
    const made = await withFirstRoots();
    const row = made.roots.getSnapshot().rows[0];
    made.surface.setDemand([{ root: row }]);
    await quiet();
    const thread = nth(made.threadCalls, 0);

    made.session.reconcile(new Set([row.chatId]));
    await quiet();
    expect(thread.signal.aborted).toBe(true);
    thread.settle(
      threadPages(thread.request, THREAD_BOOTSTRAP, (parent) =>
        threadsOf(parent, 2),
      ),
    );
    await quiet();
    expect(threadEntry(made.surface, row)?.rows ?? []).toEqual([]);

    const refill = nth(made.rootCalls, 1);
    expect(refill.request).toMatchObject({ kind: "first", view: null });
    refill.settle(
      rootPage(
        refill.request,
        { view: "root-view-2", transition: "bootstrap" },
        rootRows(0, 3),
        null,
      ),
    );
    await quiet();
    made.surface.setDemand([{ root: made.roots.getSnapshot().rows[0] }]);
    await quiet();
    const again = nth(made.threadCalls, made.threadCalls.length - 1);
    expect(again).not.toBe(thread);
    expect(again.request).toMatchObject({ kind: "first" });
  });

  it("keeps all five threads of a returning expanded root and no more, after a stable roots read and a stable first thread page", async () => {
    const made = harness();
    const left = pane(made.session);
    const right = pane(made.session);
    left.surface.setDemand([]);
    right.surface.setDemand([]);
    await quiet();
    const five = { ...rootRow(0), archivedThreadCount: 5 };
    const shown = [five, rootRow(1), rootRow(2)];
    const first = nth(made.rootCalls, 0);
    first.settle(rootPage(first.request, ROOT_BOOTSTRAP, shown, null));
    await quiet();
    const accepted = left.roots.getSnapshot().rows[0];

    left.surface.setDemand([{ root: accepted }]);
    await quiet();
    const firstThreads = nth(made.threadCalls, 0);
    firstThreads.settle(
      withNext(
        threadPages(firstThreads.request, THREAD_BOOTSTRAP, (parent) =>
          threadsOf(parent, 3),
        ),
        "thread-cursor-1",
      ),
    );
    await quiet();
    expect(threadEntry(left.surface, accepted)).toMatchObject({
      status: "ready",
      more: true,
    });
    threadEntry(left.surface, accepted)?.read();
    await quiet();
    const last = nth(made.threadCalls, 1);
    expect(last.request).toMatchObject({
      kind: "continue",
      view: "thread-view-1",
      cursor: "thread-cursor-1",
    });
    last.settle(
      threadPages(
        last.request,
        {
          view: "thread-view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (parent) => [threadOf(parent, 3), threadOf(parent, 4)],
      ),
    );
    await quiet();
    expect(threadEntry(left.surface, accepted)?.rows).toHaveLength(5);
    expect(threadEntry(left.surface, accepted)?.more).toBe(false);

    left.surface.setDemand(null);
    await quiet();
    left.surface.setDemand([]);
    await quiet();
    const stableRoots = nth(made.rootCalls, 1);
    expect(stableRoots.request).toMatchObject({
      kind: "first",
      view: "root-view-1",
    });
    stableRoots.settle(rootPage(stableRoots.request, ROOT_STABLE, shown, null));
    await quiet();
    expect(made.threadCalls).toHaveLength(2);

    left.surface.setDemand([{ root: accepted }]);
    await quiet();
    const stableThreads = nth(made.threadCalls, 2);
    expect(stableThreads.request).toMatchObject({
      kind: "first",
      view: "thread-view-1",
      parents: [asParent(accepted)],
    });
    stableThreads.settle(
      withNext(
        threadPages(
          stableThreads.request,
          {
            view: "thread-view-1",
            transition: { kind: "delta", invalidatedParents: [] },
          },
          (parent) => threadsOf(parent, 3),
        ),
        "thread-cursor-1",
      ),
    );
    await quiet();

    expect(threadEntry(left.surface, accepted)).toMatchObject({
      status: "ready",
      more: false,
    });
    expect(threadEntry(left.surface, accepted)?.rows).toHaveLength(5);
    expect(made.threadCalls).toHaveLength(3);
  });

  describe("a chat that both a root and an active parent's thread claim", () => {
    const ACTIVE: ArchivedThreadPreviewParent = {
      chatId: "active-1",
      ownerUserId: "owner-1",
      originHostId: "host-a",
    };
    const claimed = { ...rootRow(1), chatId: "chat-x" };
    const claimingRoots = [rootRow(0), claimed, rootRow(2)];
    const claimingThread = { ...threadOf(ACTIVE, 0), chatId: "chat-x" };

    it.each(["reset", "delta"])(
      "publishes a former root as a thread immediately when a %s retires its root view",
      async (kind) => {
        const { surface, roots, row, threadCalls, rootCalls } =
          await withRootThreads();
        expect(threadEntry(surface, row)).toMatchObject({ status: "ready" });
        surface.setDemand([{ root: row }, ACTIVE]);
        await quiet();
        const batch = nth(threadCalls, 1);
        expect(batch.request).toMatchObject({
          kind: "first",
          view: "thread-view-1",
          parents: [ACTIVE],
        });
        const transition: ThreadWire["transition"] =
          kind === "reset"
            ? { kind: "reset" }
            : { kind: "delta", invalidatedParents: [asParent(row)] };
        batch.settle(
          threadPages(
            batch.request,
            { view: "thread-view-2", transition },
            (parent) => [{ ...threadOf(parent, 0), chatId: row.chatId }],
          ),
        );
        await quiet();

        expect(
          surface.getSnapshot().get(previewParentKey(ACTIVE)),
        ).toMatchObject({
          status: "ready",
          rows: [{ chatId: row.chatId }],
        });
        expect(roots.getSnapshot()).toMatchObject({
          rows: [],
          status: "loading",
        });
        expect(threadEntry(surface, row)).toBeUndefined();
        expect(rootCalls).toHaveLength(2);
        expect(nth(rootCalls, 1).request).toMatchObject({
          kind: "first",
          view: null,
        });
        expect(threadCalls).toHaveLength(2);
      },
    );

    it("withholds both conflicting groups in one batch and serves the third through a single root refill", async () => {
      const made = harness();
      const { surface, roots } = pane(made.session);
      const a = ACTIVE;
      const b = { ...ACTIVE, chatId: "active-2" };
      const c = { ...ACTIVE, chatId: "active-3" };
      const heldRoots = [claimed, { ...rootRow(2), chatId: "chat-y" }];

      surface.setDemand([]);
      await quiet();
      const first = nth(made.rootCalls, 0);
      first.settle(rootPage(first.request, ROOT_BOOTSTRAP, heldRoots, null));
      await quiet();
      expect(ids(roots.getSnapshot().rows)).toEqual(ids(heldRoots));

      surface.setDemand([a, b, c]);
      await quiet();
      const batch = nth(made.threadCalls, 0);
      expect(batch.request).toMatchObject({
        kind: "first",
        parents: [a, b, c],
      });
      batch.settle(
        threadPages(batch.request, THREAD_BOOTSTRAP, (parent) => {
          if (parent.chatId === a.chatId) return [claimingThread];
          const chatId = parent.chatId === b.chatId ? "chat-y" : "chat-z";
          return [{ ...threadOf(parent, 0), chatId }];
        }),
      );
      await quiet();

      const held = (parent: ArchivedThreadPreviewParent) =>
        surface.getSnapshot().get(previewParentKey(parent));
      for (const parent of [a, b]) {
        expect(held(parent)).toMatchObject({ rows: [], status: "retry" });
      }
      expect(held(c)).toMatchObject({
        status: "ready",
        rows: [{ chatId: "chat-z" }],
      });
      expect(roots.getSnapshot().rows).toEqual([]);
      const fresh = nth(made.rootCalls, 1);
      expect(fresh.request).toMatchObject({ kind: "first", view: null });
      fresh.settle(
        rootPage(
          fresh.request,
          { view: "root-view-2", transition: "bootstrap" },
          heldRoots,
          null,
        ),
      );
      await quiet();

      expect(roots.getSnapshot().status).toBe("ready");
      expect(ids(roots.getSnapshot().rows)).toEqual(ids(heldRoots));
      expect(made.rootCalls).toHaveLength(2);
      expect(made.threadCalls).toHaveLength(1);
      expect(ids(held(c)?.rows ?? [])).toEqual(["chat-z"]);
    });

    it.each([["the roots first"], ["the threads first"]])(
      "withholds both results and reads one fresh root page under none, once, when it arrives with %s",
      async (order) => {
        const made = harness();
        const { surface, roots } = pane(made.session);
        surface.setDemand([ACTIVE]);
        await quiet();
        const rootCall = nth(made.rootCalls, 0);
        const threadCall = nth(made.threadCalls, 0);
        const settleRoots = () =>
          rootCall.settle(
            rootPage(rootCall.request, ROOT_BOOTSTRAP, claimingRoots, null),
          );
        const settleThreads = () =>
          threadCall.settle(
            threadPages(threadCall.request, THREAD_BOOTSTRAP, () => [
              claimingThread,
            ]),
          );
        if (order === "the roots first") {
          settleRoots();
          await quiet();
          settleThreads();
        } else {
          settleThreads();
          await quiet();
          settleRoots();
        }
        await quiet();

        expect(ids(roots.getSnapshot().rows)).not.toContain("chat-x");
        expect(roots.getSnapshot().status).not.toBe("ready");
        const held = surface.getSnapshot().get(previewParentKey(ACTIVE));
        expect(held?.rows ?? []).toEqual([]);
        expect(held?.status).not.toBe("ready");
        expect(made.rootCalls).toHaveLength(2);
        const fresh = nth(made.rootCalls, 1);
        expect(fresh.request).toMatchObject({ kind: "first", view: null });

        fresh.settle(
          rootPage(
            fresh.request,
            { view: "root-view-2", transition: "bootstrap" },
            claimingRoots,
            null,
          ),
        );
        await quiet();
        expect(made.rootCalls).toHaveLength(2);
        expect(made.threadCalls).toHaveLength(1);
        expect(roots.getSnapshot().status).toBe("ready");
        expect(ids(roots.getSnapshot().rows)).toContain("chat-x");
        const active = surface.getSnapshot().get(previewParentKey(ACTIVE));
        expect(active?.rows).toEqual([]);
        expect(active?.status).toBe("retry");
      },
    );
  });

  it("reads nothing more after the host lastingly refuses the thread method, once a pane suspends or the session restarts", async () => {
    const made = await withFirstRoots();
    const row = made.roots.getSnapshot().rows[0];
    made.surface.setDemand([{ root: row }]);
    await quiet();
    nth(made.threadCalls, 0).fail(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "unsupported",
        requestId: "req-unsupported",
        method: "epic.previewArchivedThreads",
        fatalDetails: null,
      }),
    );
    await quiet();
    const roots = made.rootRead.mock.calls.length;
    const threads = made.threadRead.mock.calls.length;

    made.surface.setDemand(null);
    await quiet();
    made.session.restart();
    await quiet();

    expect(made.rootRead).toHaveBeenCalledTimes(roots);
    expect(made.threadRead).toHaveBeenCalledTimes(threads);
  });
});
