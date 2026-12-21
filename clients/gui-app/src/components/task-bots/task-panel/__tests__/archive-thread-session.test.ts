import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  type ArchivedThreadPreviewParent,
  type ArchivedThreadPreviewRow,
  type PreviewArchivedThreadsRequest,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import {
  createArchiveThreadSession,
  previewParentKey,
  type ThreadPreviewSurface,
} from "../archive-thread-session";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["queueMicrotask"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const EPIC_ID = "epic-1";
const VIEWER = "viewer-1";
const SERVING = "host-serving";

function parent(index: number): ArchivedThreadPreviewParent {
  return {
    chatId: `bot-${String(index).padStart(3, "0")}`,
    ownerUserId: "owner-1",
    originHostId: "host-a",
  };
}

function parents(count: number): ArchivedThreadPreviewParent[] {
  return Array.from({ length: count }, (_, index) => parent(index));
}

/** The `n`th archived thread of a parent; a higher `n` was started earlier. */
function threadOf(
  of: ArchivedThreadPreviewParent,
  n: number,
): ArchivedThreadPreviewRow {
  return {
    kind: "archive-thread-preview",
    chatId: `${of.chatId}-t${String(n).padStart(2, "0")}`,
    ownerUserId: of.ownerUserId,
    originHostId: of.originHostId,
    title: `Thread ${String(n)}`,
    createdAt: 1_000 - n,
    updatedAt: 1_000 - n,
    archived: true,
    archivedAt: 5,
    threadOf: of.chatId,
    chatKind: "thread",
    pendingMove: false,
  };
}

function threadsOf(
  of: ArchivedThreadPreviewParent,
  from: number,
  count: number,
): ArchivedThreadPreviewRow[] {
  return Array.from({ length: count }, (_, index) =>
    threadOf(of, from + index),
  );
}

interface Call {
  readonly request: PreviewArchivedThreadsRequest;
  readonly signal: AbortSignal;
  settle(reply: unknown): void;
  fail(error: Error): void;
}

function harness() {
  const calls: Call[] = [];
  const membership = { current: true };
  const read = vi.fn(
    (request: PreviewArchivedThreadsRequest, signal: AbortSignal) =>
      new Promise<unknown>((resolve, reject) => {
        calls.push({
          request,
          signal,
          settle: resolve,
          fail: reject,
        });
      }),
  );
  const session = createArchiveThreadSession({
    epicId: EPIC_ID,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    read,
    current: () => membership.current,
  });
  return { calls, read, session, membership };
}

// Drive the session’s queued dispatches and any settled transport promises.
async function quiet(): Promise<void> {
  await vi.runAllTimersAsync();
}

type Answer =
  | {
      readonly kind: "page";
      readonly rows: ArchivedThreadPreviewRow[];
      readonly next: string | null;
    }
  | { readonly kind: "expired" }
  | { readonly kind: "incomplete" };

interface Wire {
  readonly view: string;
  readonly transition:
    | { readonly kind: "bootstrap" }
    | { readonly kind: "reset" }
    | {
        readonly kind: "delta";
        readonly invalidatedParents: ArchivedThreadPreviewParent[];
      };
}

function requested(
  request: PreviewArchivedThreadsRequest,
): { parent: ArchivedThreadPreviewParent; after: string | null }[] {
  return request.kind === "first"
    ? request.parents.map((of) => ({ parent: of, after: null }))
    : [{ parent: request.parent, after: request.cursor }];
}

/** A protocol-valid `pages` reply to `request`, one answer per asked group. */
function pagesReply(
  request: PreviewArchivedThreadsRequest,
  wire: Wire,
  answers: (of: ArchivedThreadPreviewParent) => Answer,
) {
  return {
    kind: "pages" as const,
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    previousView: request.view,
    view: wire.view,
    transition: wire.transition,
    groups: requested(request).map(({ parent: of, after }) => {
      const answer = answers(of);
      if (answer.kind === "page")
        return {
          kind: "page" as const,
          parent: of,
          after,
          rows: answer.rows,
          next: answer.next,
        };
      if (answer.kind === "incomplete")
        return { kind: "incomplete" as const, parent: of, after };
      return { kind: "expired" as const, parent: of, after: after ?? "gone" };
    }),
  };
}

/** The first answer: 3 threads and a continuation, or fewer and none. */
function firstPage(count: number): (of: ArchivedThreadPreviewParent) => Answer {
  return (of) => ({
    kind: "page",
    rows: threadsOf(of, 0, Math.min(count, 3)),
    next: count > 3 ? "cursor-1" : null,
  });
}

const BOOTSTRAP: Wire = { view: "view-1", transition: { kind: "bootstrap" } };

function unavailable(
  request: PreviewArchivedThreadsRequest,
  reason: "transient" | "incomplete" | "byte-limit",
) {
  return {
    kind: "unavailable" as const,
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: VIEWER,
    servingHostId: SERVING,
    previousView: request.view,
    reason,
    groups: requested(request),
  };
}

function entry(surface: ThreadPreviewSurface, of: ArchivedThreadPreviewParent) {
  const found = surface.getSnapshot().get(previewParentKey(of));
  if (found === undefined) throw new Error(`no entry for ${of.chatId}`);
  return found;
}

function ids(rows: readonly ArchivedThreadPreviewRow[]): string[] {
  return rows.map((row) => row.chatId);
}

function onlyCall(calls: readonly Call[], index: number): Call {
  const call = calls.at(index);
  if (call === undefined) throw new Error(`no read #${String(index)}`);
  return call;
}

describe("the archive thread session sends demand", () => {
  it("sends one first request from a microtask, never synchronously, and does not continue by itself", async () => {
    const { calls, read, session } = harness();
    const surface = session.createSurface();
    const listener = vi.fn();
    surface.subscribe(listener);

    surface.setDemand([parent(0)]);
    expect(read).not.toHaveBeenCalled();
    expect(entry(surface, parent(0)).status).toBe("loading");
    expect(listener).toHaveBeenCalled();

    await quiet();
    expect(read).toHaveBeenCalledTimes(1);
    const first = onlyCall(calls, 0);
    expect(first.request).toMatchObject({
      kind: "first",
      epicId: EPIC_ID,
      view: null,
      parents: [parent(0)],
    });

    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(5)));
    await quiet();
    const settled = entry(surface, parent(0));
    expect(settled.status).toBe("ready");
    expect(ids(settled.rows)).toEqual(ids(threadsOf(parent(0), 0, 3)));
    expect(settled.more).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("asks for 8 parents a request, one request at a time, each under the view the last answered", async () => {
    const { calls, read, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand(parents(20));
    await quiet();

    expect(read).toHaveBeenCalledTimes(1);
    const first = onlyCall(calls, 0);
    expect(
      first.request.kind === "first" && first.request.parents,
    ).toHaveLength(8);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(1)));
    await quiet();

    expect(read).toHaveBeenCalledTimes(2);
    const second = onlyCall(calls, 1);
    expect(second.request.kind === "first" && second.request.view).toBe(
      "view-1",
    );
    expect(
      second.request.kind === "first" && second.request.parents,
    ).toHaveLength(8);
    second.settle(
      pagesReply(
        second.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        firstPage(1),
      ),
    );
    await quiet();

    const third = onlyCall(calls, 2);
    expect(
      third.request.kind === "first" && third.request.parents,
    ).toHaveLength(4);
    const askedParents = calls.flatMap(({ request }) =>
      request.kind === "first" ? request.parents.map(previewParentKey) : [],
    );
    expect(new Set(askedParents).size).toBe(askedParents.length);
  });

  it("asks for no more than 64 visible parents, then the next ones once demand moves", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    const all = parents(70);
    surface.setDemand(all);
    await quiet();

    let answered = 0;
    while (calls.length > answered) {
      const call = onlyCall(calls, answered);
      answered += 1;
      call.settle(
        pagesReply(
          call.request,
          answered === 1
            ? BOOTSTRAP
            : {
                view: "view-1",
                transition: { kind: "delta", invalidatedParents: [] },
              },
          firstPage(1),
        ),
      );
      await quiet();
    }
    const asked = (): string[] =>
      calls.flatMap(({ request }) =>
        request.kind === "first" ? request.parents.map(previewParentKey) : [],
      );
    expect(asked()).toHaveLength(64);
    expect(asked()).not.toContain(previewParentKey(parent(69)));

    surface.setDemand(all.slice(6));
    await quiet();

    const next = onlyCall(calls, answered);
    expect(
      next.request.kind === "first" &&
        next.request.parents.map(previewParentKey),
    ).toEqual(all.slice(64).map(previewParentKey));
  });
});

describe("the archive thread session shares across surfaces", () => {
  it("joins two tabs on one request, keeps each tab's own reveal depth, and answers a second press from what is retained", async () => {
    const { calls, read, session } = harness();
    const left = session.createSurface();
    const right = session.createSurface();
    left.subscribe(() => undefined);
    right.subscribe(() => undefined);

    left.setDemand([parent(0)]);
    right.setDemand([parent(0)]);
    await quiet();
    expect(read).toHaveBeenCalledTimes(1);
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(9)));
    await quiet();
    expect(ids(entry(left, parent(0)).rows)).toHaveLength(3);
    expect(ids(entry(right, parent(0)).rows)).toHaveLength(3);

    entry(left, parent(0)).read();
    await quiet();
    expect(read).toHaveBeenCalledTimes(2);
    const more = onlyCall(calls, 1);
    expect(more.request).toMatchObject({
      kind: "continue",
      view: "view-1",
      cursor: "cursor-1",
      parent: parent(0),
    });
    more.settle(
      pagesReply(
        more.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (of) => ({ kind: "page", rows: threadsOf(of, 3, 3), next: null }),
      ),
    );
    await quiet();
    expect(ids(entry(left, parent(0)).rows)).toEqual(
      ids(threadsOf(parent(0), 0, 6)),
    );
    expect(ids(entry(right, parent(0)).rows)).toHaveLength(3);
    expect(entry(left, parent(0)).more).toBe(false);

    entry(right, parent(0)).read();
    await quiet();
    expect(read).toHaveBeenCalledTimes(2);
    expect(ids(entry(right, parent(0)).rows)).toEqual(
      ids(threadsOf(parent(0), 0, 6)),
    );
  });

  it("cancels a request only when its last waiter loses demand", async () => {
    const { calls, session } = harness();
    const left = session.createSurface();
    const right = session.createSurface();
    left.subscribe(() => undefined);
    right.subscribe(() => undefined);
    left.setDemand([parent(0)]);
    right.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);

    left.setDemand([]);
    await quiet();
    expect(first.signal.aborted).toBe(false);

    right.setDemand(null);
    await quiet();
    expect(first.signal.aborted).toBe(true);
  });

  it("drops cancelled first reads and keeps certified empty and terminal groups while another pane still shows them", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    const sibling = session.createSurface();
    const listener = vi.fn();
    surface.subscribe(listener);
    sibling.subscribe(() => undefined);
    const empty = parent(0);
    const terminal = parent(1);
    const cancelled = parent(2);
    surface.setDemand([empty, terminal]);
    sibling.setDemand([empty, terminal]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        firstPage(of.chatId === empty.chatId ? 0 : 2)(of),
      ),
    );
    await quiet();
    surface.setDemand([empty, terminal, cancelled]);
    await quiet();
    const inflight = onlyCall(calls, 1);
    surface.setDemand([]);
    await quiet();
    expect(inflight.signal.aborted).toBe(true);
    listener.mockClear();
    inflight.settle(
      pagesReply(
        inflight.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        firstPage(2),
      ),
    );
    await quiet();
    expect(listener).not.toHaveBeenCalled();
    expect(surface.getSnapshot().has(previewParentKey(cancelled))).toBe(false);
    surface.setDemand([empty, terminal, cancelled]);
    await quiet();
    expect(entry(surface, empty)).toMatchObject({
      status: "ready",
      rows: [],
      more: false,
    });
    expect(entry(surface, terminal).rows).toEqual(threadsOf(terminal, 0, 2));
    expect(onlyCall(calls, 2).request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [cancelled],
    });
    expect(calls).toHaveLength(3);
  });

  it("releases pending demand but keeps cached pages for a visible viewport between anchors", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    const cached = parent(0);
    const pending = parent(1);
    surface.setDemand([cached]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(2)));
    await quiet();
    surface.setDemand([cached, pending]);
    await quiet();
    const inflight = onlyCall(calls, 1);

    surface.setDemand([]);
    await quiet();

    expect(inflight.signal.aborted).toBe(true);
    expect(ids(entry(surface, cached).rows)).toEqual(
      ids(threadsOf(cached, 0, 2)),
    );
    expect(surface.getSnapshot().has(previewParentKey(pending))).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("reads fresh first pages under the retained view for the groups only a suspended pane showed, and not again for a group both panes kept showing", async () => {
    const { calls, session } = harness();
    const suspending = session.createSurface();
    const staying = session.createSurface();
    suspending.subscribe(() => undefined);
    staying.subscribe(() => undefined);
    const empty = parent(0);
    const terminal = parent(1);
    const shared = parent(2);
    const unrelated = parent(3);
    suspending.setDemand([empty, terminal, shared]);
    staying.setDemand([unrelated, shared]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        firstPage(of.chatId === empty.chatId ? 0 : 2)(of),
      ),
    );
    await quiet();
    const sharedBefore = ids(entry(staying, shared).rows);

    suspending.setDemand(null);
    await quiet();
    expect(calls).toHaveLength(1);
    suspending.setDemand([empty, terminal, shared]);
    await quiet();

    expect(calls).toHaveLength(2);
    const fresh = onlyCall(calls, 1);
    expect(fresh.request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [empty, terminal],
    });
    fresh.settle(
      pagesReply(
        fresh.request,
        {
          view: "view-2",
          transition: { kind: "delta", invalidatedParents: [empty, terminal] },
        },
        (of) => ({
          kind: "page",
          rows:
            of.chatId === empty.chatId
              ? threadsOf(of, 0, 1)
              : threadsOf(of, 5, 2),
          next: null,
        }),
      ),
    );
    await quiet();

    expect(ids(entry(suspending, empty).rows)).toEqual(
      ids(threadsOf(empty, 0, 1)),
    );
    expect(ids(entry(suspending, terminal).rows)).toEqual(
      ids(threadsOf(terminal, 5, 2)),
    );
    expect(ids(entry(suspending, shared).rows)).toEqual(sharedBefore);
    expect(ids(entry(staying, shared).rows)).toEqual(sharedBefore);
    expect(entry(staying, unrelated).status).toBe("ready");
    expect(calls).toHaveLength(2);
  });

  it("reads a terminal group again under the held view when a resuming pane returns to it after the other pane left it, and shows no stale rows meanwhile", async () => {
    const { calls, session } = harness();
    const suspending = session.createSurface();
    const staying = session.createSurface();
    suspending.subscribe(() => undefined);
    staying.subscribe(() => undefined);
    const shared = parent(0);
    const loaded = parent(1);
    suspending.setDemand([shared]);
    staying.setDemand([shared, loaded]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(2)));
    await quiet();

    suspending.setDemand(null);
    await quiet();
    staying.setDemand([loaded]);
    await quiet();
    expect(calls).toHaveLength(1);
    suspending.setDemand([shared]);
    await quiet();

    expect(calls).toHaveLength(2);
    const fresh = onlyCall(calls, 1);
    expect(fresh.request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [shared],
    });
    const meanwhile = suspending.getSnapshot().get(previewParentKey(shared));
    expect(meanwhile?.rows ?? []).toEqual([]);
    expect(meanwhile?.status).not.toBe("ready");

    fresh.settle(
      pagesReply(
        fresh.request,
        {
          view: "view-2",
          transition: { kind: "delta", invalidatedParents: [shared] },
        },
        (of) => ({ kind: "page", rows: threadsOf(of, 7, 2), next: null }),
      ),
    );
    await quiet();

    expect(entry(suspending, shared).status).toBe("ready");
    expect(ids(entry(suspending, shared).rows)).toEqual(
      ids(threadsOf(shared, 7, 2)),
    );
    expect(ids(entry(staying, loaded).rows)).toEqual(
      ids(threadsOf(loaded, 0, 2)),
    );
  });

  it("retires a retained group whose revalidated first page changed without an invalidation, publishes its unchanged sibling, and reads that parent fresh once", async () => {
    const { calls, session } = harness();
    const resuming = session.createSurface();
    const staying = session.createSurface();
    resuming.subscribe(() => undefined);
    staying.subscribe(() => undefined);
    const changed = parent(0);
    const sibling = parent(1);
    const loaded = parent(2);
    resuming.setDemand([changed, sibling]);
    staying.setDemand([changed, sibling, loaded]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        of.chatId === changed.chatId
          ? { kind: "page", rows: threadsOf(of, 0, 3), next: "cursor-1" }
          : { kind: "page", rows: threadsOf(of, 0, 2), next: null },
      ),
    );
    await quiet();

    resuming.setDemand(null);
    await quiet();
    staying.setDemand([loaded]);
    await quiet();
    resuming.setDemand([changed, sibling]);
    await quiet();
    const revalidation = onlyCall(calls, 1);
    expect(revalidation.request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [changed, sibling],
    });

    const edited = threadsOf(changed, 0, 3).map((row, index) =>
      index === 0 ? { ...row, updatedAt: 9_999 } : row,
    );
    revalidation.settle(
      pagesReply(
        revalidation.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (of) =>
          of.chatId === changed.chatId
            ? { kind: "page", rows: edited, next: "cursor-1" }
            : { kind: "page", rows: threadsOf(of, 0, 2), next: null },
      ),
    );
    await quiet();

    expect(calls).toHaveLength(3);
    const fresh = onlyCall(calls, 2);
    expect(fresh.request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [changed],
    });
    expect(entry(resuming, sibling).status).toBe("ready");
    expect(ids(entry(resuming, sibling).rows)).toEqual(
      ids(threadsOf(sibling, 0, 2)),
    );
    const meanwhile = resuming.getSnapshot().get(previewParentKey(changed));
    expect(meanwhile?.rows ?? []).toEqual([]);
    expect(meanwhile?.status).not.toBe("ready");

    fresh.settle(
      pagesReply(
        fresh.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        () => ({ kind: "page", rows: edited, next: "cursor-1" }),
      ),
    );
    await quiet();

    expect(entry(resuming, changed)).toMatchObject({
      status: "ready",
      more: true,
    });
    expect(entry(resuming, changed).rows).toEqual(edited);
    expect(calls).toHaveLength(3);
  });

  it("keeps a pane's offscreen expansion while the other pane suspends, confirms the first page unchanged on return without continuing, and presses from the sixth row's cursor", async () => {
    const { calls, session } = harness();
    const suspending = session.createSurface();
    const expanding = session.createSurface();
    suspending.subscribe(() => undefined);
    expanding.subscribe(() => undefined);
    const shared = parent(0);
    const loaded = parent(1);
    suspending.setDemand([shared]);
    expanding.setDemand([shared, loaded]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        of.chatId === shared.chatId
          ? { kind: "page", rows: threadsOf(of, 0, 3), next: "cursor-1" }
          : { kind: "page", rows: threadsOf(of, 0, 2), next: null },
      ),
    );
    await quiet();

    entry(expanding, shared).read();
    await quiet();
    const more = onlyCall(calls, 1);
    more.settle(
      pagesReply(
        more.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (of) => ({ kind: "page", rows: threadsOf(of, 3, 3), next: "cursor-2" }),
      ),
    );
    await quiet();
    expect(ids(entry(expanding, shared).rows)).toHaveLength(6);

    expanding.setDemand([loaded]);
    await quiet();
    suspending.setDemand(null);
    await quiet();
    expect(ids(entry(expanding, shared).rows)).toEqual(
      ids(threadsOf(shared, 0, 6)),
    );
    expect(calls).toHaveLength(2);

    expanding.setDemand([shared, loaded]);
    await quiet();
    expect(calls).toHaveLength(3);
    const confirm = onlyCall(calls, 2);
    expect(confirm.request).toMatchObject({
      kind: "first",
      view: "view-1",
      parents: [shared],
    });
    const pending = expanding.getSnapshot().get(previewParentKey(shared));
    expect(pending?.rows ?? []).toEqual([]);
    expect(pending?.status).toBe("loading");
    confirm.settle(
      pagesReply(
        confirm.request,
        {
          view: "view-1",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        (of) => ({ kind: "page", rows: threadsOf(of, 0, 3), next: "cursor-1" }),
      ),
    );
    await quiet();

    expect(entry(expanding, shared)).toMatchObject({
      status: "ready",
      more: true,
    });
    expect(ids(entry(expanding, shared).rows)).toEqual(
      ids(threadsOf(shared, 0, 6)),
    );
    expect(calls).toHaveLength(3);

    entry(expanding, shared).read();
    await quiet();
    expect(onlyCall(calls, 3).request).toMatchObject({
      kind: "continue",
      view: "view-1",
      cursor: "cursor-2",
      parent: shared,
    });
  });

  it("revalidates visible empty and terminal groups under no view once every pane has dropped demand and it returns", async () => {
    const { calls, session } = harness();
    const left = session.createSurface();
    const right = session.createSurface();
    left.subscribe(() => undefined);
    right.subscribe(() => undefined);
    const empty = parent(0);
    const terminal = parent(1);
    left.setDemand([empty, terminal]);
    right.setDemand([empty, terminal]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        firstPage(of.chatId === empty.chatId ? 0 : 2)(of),
      ),
    );
    await quiet();
    expect(entry(left, empty).rows).toEqual([]);

    left.setDemand(null);
    right.setDemand(null);
    await quiet();
    left.setDemand([empty, terminal]);
    right.setDemand([empty, terminal]);
    await quiet();

    expect(calls).toHaveLength(2);
    const again = onlyCall(calls, 1);
    expect(again.request).toMatchObject({
      kind: "first",
      view: null,
      parents: [empty, terminal],
    });
    again.settle(
      pagesReply(again.request, BOOTSTRAP, (of) => ({
        kind: "page",
        rows:
          of.chatId === empty.chatId
            ? threadsOf(of, 0, 1)
            : threadsOf(of, 5, 2),
        next: null,
      })),
    );
    await quiet();
    for (const surface of [left, right]) {
      expect(entry(surface, empty)).toMatchObject({ status: "ready" });
      expect(ids(entry(surface, empty).rows)).toEqual(
        ids(threadsOf(empty, 0, 1)),
      );
      expect(ids(entry(surface, terminal).rows)).toEqual(
        ids(threadsOf(terminal, 5, 2)),
      );
    }
  });

  it("keeps one snapshot until something changes, and stops calling an unsubscribed listener", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    const listener = vi.fn();
    const unsubscribe = surface.subscribe(listener);
    surface.setDemand([parent(0)]);
    await quiet();
    expect(surface.getSnapshot()).toBe(surface.getSnapshot());

    unsubscribe();
    listener.mockClear();
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(2)));
    await quiet();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("the archive thread session answers", () => {
  it("is ready and empty for a parent with no archived threads", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);

    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(0)));
    await quiet();

    expect(entry(surface, parent(0))).toMatchObject({
      status: "ready",
      rows: [],
      more: false,
    });
  });

  it.each([
    [
      "a reply for another task",
      (call: Call) => ({
        ...pagesReply(call.request, BOOTSTRAP, firstPage(2)),
        epicId: "epic-other",
      }),
    ],
    [
      "a reply for another viewer",
      (call: Call) => ({
        ...pagesReply(call.request, BOOTSTRAP, firstPage(2)),
        viewerUserId: "viewer-other",
      }),
    ],
    [
      "a reply from another serving host",
      (call: Call) => ({
        ...pagesReply(call.request, BOOTSTRAP, firstPage(2)),
        servingHostId: "host-other",
      }),
    ],
    [
      "a reply whose groups are not the ones asked",
      (call: Call) => {
        const reply = pagesReply(call.request, BOOTSTRAP, firstPage(2));
        return { ...reply, groups: [] };
      },
    ],
    ["a reply that is not a reply", () => ({ kind: "pages" })],
    [
      "an unavailable transient answer",
      (call: Call) => unavailable(call.request, "transient"),
    ],
    [
      "an unavailable incomplete answer",
      (call: Call) => unavailable(call.request, "incomplete"),
    ],
    [
      "an unavailable byte-limit answer",
      (call: Call) => unavailable(call.request, "byte-limit"),
    ],
    [
      "an incomplete group",
      (call: Call) =>
        pagesReply(call.request, BOOTSTRAP, () => ({ kind: "incomplete" })),
    ],
  ])(
    "holds %s as retry, sends nothing again by itself, and asks again only on its read",
    async (_name, answer) => {
      const { calls, read, session } = harness();
      const surface = session.createSurface();
      surface.subscribe(() => undefined);
      surface.setDemand([parent(0)]);
      await quiet();

      onlyCall(calls, 0).settle(answer(onlyCall(calls, 0)));
      await quiet();
      expect(entry(surface, parent(0)).status).toBe("retry");
      expect(entry(surface, parent(0)).rows).toEqual([]);
      await quiet();
      expect(read).toHaveBeenCalledTimes(1);

      entry(surface, parent(0)).read();
      await quiet();
      expect(read).toHaveBeenCalledTimes(2);
      expect(onlyCall(calls, 1).request).toMatchObject({
        kind: "first",
        parents: [parent(0)],
      });
      expect(entry(surface, parent(0)).status).toBe("loading");
    },
  );

  it("holds a failed read as retry, and a retry that succeeds is ready", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();

    onlyCall(calls, 0).fail(new Error("offline"));
    await quiet();
    expect(entry(surface, parent(0)).status).toBe("retry");

    entry(surface, parent(0)).read();
    await quiet();
    const again = onlyCall(calls, 1);
    again.settle(pagesReply(again.request, BOOTSTRAP, firstPage(2)));
    await quiet();
    expect(entry(surface, parent(0)).status).toBe("ready");
    expect(entry(surface, parent(0)).rows).toHaveLength(2);
  });

  it("sends the visible first page once, under the new view, for an expired continuation, and continues nothing", async () => {
    const { calls, read, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(9)));
    await quiet();

    entry(surface, parent(0)).read();
    await quiet();
    const more = onlyCall(calls, 1);
    more.settle(
      pagesReply(
        more.request,
        {
          view: "view-2",
          transition: { kind: "delta", invalidatedParents: [parent(0)] },
        },
        () => ({ kind: "expired" }),
      ),
    );
    await quiet();

    expect(read).toHaveBeenCalledTimes(3);
    const again = onlyCall(calls, 2);
    expect(again.request).toMatchObject({
      kind: "first",
      view: "view-2",
      parents: [parent(0)],
    });
    expect(entry(surface, parent(0)).status).toBe("loading");
    again.settle(
      pagesReply(
        again.request,
        {
          view: "view-2",
          transition: { kind: "delta", invalidatedParents: [] },
        },
        firstPage(9),
      ),
    );
    await quiet();
    expect(entry(surface, parent(0))).toMatchObject({
      status: "ready",
      more: true,
    });
    expect(ids(entry(surface, parent(0)).rows)).toHaveLength(3);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("rejects a late answer for a parent that is no longer current", async () => {
    const { calls, membership, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);

    membership.current = false;
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(2)));
    await quiet();

    expect(entry(surface, parent(0)).rows).toEqual([]);
    expect(entry(surface, parent(0)).status).not.toBe("ready");
  });

  async function twoParentsWithMore() {
    const harnessed = harness();
    const surface = harnessed.session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0), parent(1)]);
    await quiet();
    const first = onlyCall(harnessed.calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(9)));
    await quiet();
    entry(surface, parent(0)).read();
    await quiet();
    return { ...harnessed, surface, more: onlyCall(harnessed.calls, 1) };
  }

  it("drops only the invalidated parents' retained threads on a delta", async () => {
    const { surface, more } = await twoParentsWithMore();
    const kept = ids(entry(surface, parent(0)).rows);
    const dropped = ids(entry(surface, parent(1)).rows);

    more.settle(
      pagesReply(
        more.request,
        {
          view: "view-2",
          transition: { kind: "delta", invalidatedParents: [parent(1)] },
        },
        (of) => ({ kind: "page", rows: threadsOf(of, 3, 3), next: null }),
      ),
    );
    await quiet();

    expect(ids(entry(surface, parent(0)).rows)).toEqual([
      ...kept,
      ...ids(threadsOf(parent(0), 3, 3)),
    ]);
    expect(ids(entry(surface, parent(1)).rows)).not.toEqual(dropped);
    expect(entry(surface, parent(1)).status).not.toBe("ready");
  });

  it("drops every parent's retained threads on a reset", async () => {
    const { surface, more } = await twoParentsWithMore();
    const before = ids(entry(surface, parent(1)).rows);

    more.settle(
      pagesReply(
        more.request,
        { view: "view-2", transition: { kind: "reset" } },
        () => ({ kind: "expired" }),
      ),
    );
    await quiet();

    expect(ids(entry(surface, parent(1)).rows)).not.toEqual(before);
    expect(entry(surface, parent(1)).status).not.toBe("ready");
    expect(entry(surface, parent(0)).status).not.toBe("ready");
  });
});

describe("the archive thread session rejects a continuation that does not follow", () => {
  const DELTA_1: Wire = {
    view: "view-1",
    transition: { kind: "delta", invalidatedParents: [] },
  };

  /** A surface on one parent with its first page, 3 threads and `cursor-1`, shown. */
  async function withFirstPage(from: number) {
    const harnessed = harness();
    const surface = harnessed.session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(harnessed.calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) => ({
        kind: "page",
        rows: threadsOf(of, from, 3),
        next: "cursor-1",
      })),
    );
    await quiet();
    return { ...harnessed, surface };
  }

  async function press(
    harnessed: { calls: Call[] },
    surface: ThreadPreviewSurface,
    index: number,
    answers: (of: ArchivedThreadPreviewParent) => Answer,
  ): Promise<void> {
    entry(surface, parent(0)).read();
    await quiet();
    const call = onlyCall(harnessed.calls, index);
    call.settle(pagesReply(call.request, DELTA_1, answers));
    await quiet();
  }

  it.each([
    ["repeats a thread already shown", 0, 2],
    ["lists a newer thread than the last shown", 3, 0],
  ])(
    "holds a continuation that %s as retry, keeps what is shown, and asks for the same page again on its read",
    async (_name, firstFrom, nextFrom) => {
      const harnessed = await withFirstPage(firstFrom);
      const { surface, calls } = harnessed;
      const shown = ids(entry(surface, parent(0)).rows);

      await press(harnessed, surface, 1, (of) => ({
        kind: "page",
        rows: threadsOf(of, nextFrom, 3),
        next: null,
      }));

      expect(entry(surface, parent(0)).status).toBe("retry");
      expect(ids(entry(surface, parent(0)).rows)).toEqual(shown);
      await quiet();
      expect(calls).toHaveLength(2);

      entry(surface, parent(0)).read();
      await quiet();
      expect(onlyCall(calls, 2).request).toMatchObject({
        kind: "continue",
        cursor: "cursor-1",
        parent: parent(0),
      });
    },
  );

  it("holds a cursor that comes back to an earlier one (A, B, A) as retry and keeps the 6 shown", async () => {
    const harnessed = await withFirstPage(0);
    const { surface, calls } = harnessed;
    await press(harnessed, surface, 1, (of) => ({
      kind: "page",
      rows: threadsOf(of, 3, 3),
      next: "cursor-2",
    }));
    expect(ids(entry(surface, parent(0)).rows)).toHaveLength(6);

    await press(harnessed, surface, 2, (of) => ({
      kind: "page",
      rows: threadsOf(of, 6, 3),
      next: "cursor-1",
    }));

    expect(entry(surface, parent(0)).status).toBe("retry");
    expect(ids(entry(surface, parent(0)).rows)).toHaveLength(6);
    await quiet();
    expect(calls).toHaveLength(3);
  });

  it("cancels a continuation when the only tab that pressed leaves, and keeps the other tab's page", async () => {
    const { calls, session } = harness();
    const pressing = session.createSurface();
    const idle = session.createSurface();
    pressing.subscribe(() => undefined);
    idle.subscribe(() => undefined);
    pressing.setDemand([parent(0)]);
    idle.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) => ({
        kind: "page",
        rows: threadsOf(of, 0, 3),
        next: "cursor-1",
      })),
    );
    await quiet();

    entry(pressing, parent(0)).read();
    await quiet();
    const more = onlyCall(calls, 1);
    expect(more.signal.aborted).toBe(false);

    pressing.setDemand([]);
    await quiet();

    expect(more.signal.aborted).toBe(true);
    expect(first.signal.aborted).toBe(false);
    expect(entry(idle, parent(0))).toMatchObject({
      status: "ready",
      more: true,
    });
    expect(ids(entry(idle, parent(0)).rows)).toHaveLength(3);
  });

  it("holds no more after many resets than after one: one first page per expired continuation, one parent, 3 threads", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    surface.setDemand([parent(0)]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) => ({
        kind: "page",
        rows: threadsOf(of, 0, 3),
        next: "cursor-1",
      })),
    );
    await quiet();

    for (let cycle = 1; cycle <= 5; cycle += 1) {
      entry(surface, parent(0)).read();
      await quiet();
      const more = onlyCall(calls, 2 * cycle - 1);
      more.settle(
        pagesReply(
          more.request,
          { view: `view-${String(cycle + 1)}`, transition: { kind: "reset" } },
          () => ({ kind: "expired" }),
        ),
      );
      await quiet();
      const again = onlyCall(calls, 2 * cycle);
      expect(again.request.kind).toBe("first");
      again.settle(
        pagesReply(
          again.request,
          {
            view: `view-${String(cycle + 1)}`,
            transition: { kind: "delta", invalidatedParents: [] },
          },
          (of) => ({
            kind: "page",
            rows: threadsOf(of, 0, 3),
            next: "cursor-1",
          }),
        ),
      );
      await quiet();

      expect(calls).toHaveLength(2 * cycle + 1);
      expect(surface.getSnapshot().size).toBe(1);
      expect(ids(entry(surface, parent(0)).rows)).toHaveLength(3);
    }
  });
});

describe("the archive thread session reconciles with the task's records", () => {
  const DELTA: (
    view: string,
    invalidated: ArchivedThreadPreviewParent[],
  ) => Wire = (view, invalidatedParents) => ({
    view,
    transition: { kind: "delta", invalidatedParents },
  });

  it("refills a visible reconciled parent under the prior view, and stays ready and usable through repeated valid cycles", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    const shown = parent(0);
    surface.setDemand([shown]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(pagesReply(first.request, BOOTSTRAP, firstPage(2)));
    await quiet();

    for (let cycle = 1; cycle <= 3; cycle += 1) {
      session.reconcile(new Set([shown.chatId]));
      await quiet();
      const refill = onlyCall(calls, cycle);
      expect(refill.request).toMatchObject({
        kind: "first",
        view: `view-${String(cycle)}`,
        parents: [shown],
      });
      refill.settle(
        pagesReply(
          refill.request,
          DELTA(`view-${String(cycle + 1)}`, [shown]),
          (of) => ({
            kind: "page",
            rows: threadsOf(of, cycle * 10, 3),
            next: cycle === 3 ? "cursor-1" : null,
          }),
        ),
      );
      await quiet();
      expect(entry(surface, shown).status).toBe("ready");
      expect(ids(entry(surface, shown).rows)).toEqual(
        ids(threadsOf(shown, cycle * 10, 3)),
      );
    }

    expect(entry(surface, shown).more).toBe(true);
    entry(surface, shown).read();
    await quiet();
    expect(onlyCall(calls, 4).request).toMatchObject({
      kind: "continue",
      view: "view-4",
      cursor: "cursor-1",
      parent: shown,
    });
  });

  it("advances a continuation whose reply invalidates a parent scrolled off, and keeps that parent absent", async () => {
    const { calls, session } = harness();
    const surface = session.createSurface();
    surface.subscribe(() => undefined);
    const gone = parent(0);
    const kept = parent(1);
    surface.setDemand([gone, kept]);
    await quiet();
    const first = onlyCall(calls, 0);
    first.settle(
      pagesReply(first.request, BOOTSTRAP, (of) =>
        firstPage(of.chatId === gone.chatId ? 2 : 9)(of),
      ),
    );
    await quiet();
    const more = entry(surface, kept);

    surface.setDemand([kept]);
    await quiet();
    session.reconcile(new Set([gone.chatId]));
    await quiet();
    expect(surface.getSnapshot().has(previewParentKey(gone))).toBe(false);

    more.read();
    await quiet();
    const next = onlyCall(calls, 1);
    expect(next.request).toMatchObject({
      kind: "continue",
      view: "view-1",
      parent: kept,
    });
    next.settle(
      pagesReply(next.request, DELTA("view-2", [gone]), (of) => ({
        kind: "page",
        rows: threadsOf(of, 3, 3),
        next: null,
      })),
    );
    await quiet();

    expect(entry(surface, kept)).toMatchObject({
      status: "ready",
      more: false,
    });
    expect(ids(entry(surface, kept).rows)).toEqual(ids(threadsOf(kept, 0, 6)));
    expect(surface.getSnapshot().has(previewParentKey(gone))).toBe(false);
  });

  it("keeps a first batch in flight when one parent loses its readers and another still has one, and never shows the lost parent's rows", async () => {
    const { calls, session } = harness();
    const left = session.createSurface();
    const right = session.createSurface();
    left.subscribe(() => undefined);
    right.subscribe(() => undefined);
    const lost = parent(0);
    const shared = parent(1);
    left.setDemand([lost, shared]);
    right.setDemand([shared]);
    await quiet();
    const batch = onlyCall(calls, 0);
    expect(batch.request).toMatchObject({
      kind: "first",
      parents: [lost, shared],
    });

    left.setDemand([shared]);
    await quiet();
    expect(batch.signal.aborted).toBe(false);
    expect(calls).toHaveLength(1);

    batch.settle(pagesReply(batch.request, BOOTSTRAP, firstPage(2)));
    await quiet();

    for (const surface of [left, right]) {
      expect(surface.getSnapshot().has(previewParentKey(lost))).toBe(false);
      expect(entry(surface, shared)).toMatchObject({ status: "ready" });
      expect(ids(entry(surface, shared).rows)).toEqual(
        ids(threadsOf(shared, 0, 2)),
      );
    }
    expect(calls).toHaveLength(1);
  });
});
