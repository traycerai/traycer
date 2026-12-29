import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { CommGraphFeedReads } from "@/lib/comm-graph/comm-graph-feed-reads";
import type { HostCommunicationGraphPairPageResponseV21 } from "@traycer/protocol/host/epic/communication-graph";
import { openedPages, withStep, type PairStep } from "../conversation-source";
import {
  useConversationWindow,
  type WindowReader,
} from "../conversation-window";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
} from "./pair-read-fixtures";

type Page = Extract<
  HostCommunicationGraphPairPageResponseV21,
  { result: "page" }
>;

function row(id: number, peer: number) {
  return pairEvent({
    id,
    from: "launch",
    to: `peer-${peer}`,
    messageText: `row ${id}`,
    originRefId: `receipt-${id}`,
  });
}

function page(
  ids: ReadonlyArray<readonly [number, number]>,
  before: number | null,
  newer: number | null,
  cursor: number,
): Page {
  return {
    result: "page",
    events: ids.map(([id, peer]) => row(id, peer)),
    next: before === null ? null : pairPosition(before),
    newer: newer === null ? null : pairPosition(newer),
    anchor: null,
    resumeCursor: pairCursor(cursor),
  };
}

function historyBeforeLink() {
  const { read } = openedPages(
    {
      readId: 1,
      sidesKey: "launch-peer",
      sides: {
        a: new Set(["launch"]),
        b: new Set(Array.from({ length: 33 }, (_, n) => `peer-${n}`)),
      },
      feed: "personal",
    },
    null,
    "pair",
  );
  return withStep(
    read,
    {
      type: "newest",
      pages: [page([[65, 0]], 60, null, 100), page([[95, 32]], 90, null, 100)],
    },
    null,
  );
}

it("retries an old snapshot and waits for every share to meet main", async () => {
  for (let seed = 1; seed <= 32; seed += 1) {
    const tail = historyBeforeLink();
    const old = (Math.imul(seed, 1103515245) >>> 16) % 2 === 0;
    const first = deferred<Page>();
    const second = deferred<Page>();
    let firstRequests = 0;
    let secondRequests = 0;
    const anchored = (answer: Page): Page => ({
      ...answer,
      anchor: pairPosition(32),
    });
    const client: Pick<CommGraphFeedReads, "pairPage" | "pairWindow"> = {
      pairPage: () => Promise.resolve(null),
      pairWindow: async (request) => {
        if (request.after) return page([[85, 32]], null, 95, 105);
        if (request.sides.b.includes("peer-32")) {
          secondRequests += 1;
          return second.promise;
        }
        firstRequests += 1;
        return firstRequests === 1
          ? first.promise
          : anchored(page([[32, 0]], 20, 70, 101));
      },
    };
    const reader: WindowReader = { id: null, read: tail, client };
    const joins: Array<Extract<PairStep, { type: "stretch" }>> = [];
    const ask = {
      id: seed,
      anchor: { kind: "position" as const, ...pairPosition(32) },
    };
    const { result, unmount } = renderHook(() =>
      useConversationWindow({
        ask,
        readers: [reader],
        pending: false,
        failed: false,
        join: (_, step) => {
          joins.push(step);
        },
      }),
    );
    expect([firstRequests, secondRequests], `seed ${seed}`).toEqual([1, 1]);
    const resolveFirst = () =>
      first.resolve(anchored(page([[32, 0]], 20, 70, old ? 99 : 101)));
    const resolveSecond = () => second.resolve(anchored(page([], 25, 80, 100)));
    await act(async () => {
      if (seed % 2 === 0) {
        resolveSecond();
        resolveFirst();
      } else {
        resolveFirst();
        resolveSecond();
      }
      await Promise.all([first.promise, second.promise]);
    });
    expect(firstRequests, `seed ${seed}`).toBe(old ? 2 : 1);
    expect(result.current.showing).toBe(true);
    expect(joins).toHaveLength(0);
    await act(() => {
      result.current.newer();
      return Promise.resolve();
    });
    expect(joins, `seed ${seed}`).toHaveLength(1);
    const joined = withStep(tail, joins[0], null);
    expect(joined.reads.map(({ before }) => before)).toEqual([
      pairPosition(20),
      pairPosition(25),
    ]);
    expect([...joined.events.keys()].toSorted()).toEqual(
      [32, 65, 85, 95].map((id) => pairCursor(id).eventId).toSorted(),
    );
    unmount();
  }
});

it("retires both issued edges when a new link or Newest wins", async () => {
  for (let seed = 1; seed <= 36; seed += 1) {
    const { read } = openedPages(
      {
        readId: 1,
        sidesKey: "personal",
        sides: { a: new Set(["launch"]), b: new Set(["peer-0"]) },
        feed: "personal",
      },
      null,
      "pair",
    );
    const newest = withStep(
      read,
      { type: "newest", pages: [page([[100, 0]], 90, null, 100)] },
      null,
    );
    const late = {
      ...row(44, 0),
      capturedAt: pairPosition(32).capturedAt,
      ingestVersion: 115,
    };
    const withLiveRow = withStep(
      newest,
      { type: "rows", events: [late] },
      null,
    );
    const asked = {
      before: deferred<Page>(),
      after: deferred<HostCommunicationGraphPairPageResponseV21>(),
    };
    const signals: AbortSignal[] = [];
    const address = (id: number) => ({
      kind: "position" as const,
      ...pairPosition(id),
    });
    const client: Pick<CommGraphFeedReads, "pairPage" | "pairWindow"> = {
      pairPage: (_, signal) => {
        signals.push(signal);
        return asked.before.promise;
      },
      pairWindow: (request, signal) => {
        if (request.after) {
          signals.push(signal);
          return asked.after.promise;
        }
        const id =
          request.around.kind === "position" &&
          request.around.eventId === pairCursor(70).eventId
            ? 70
            : 32;
        return Promise.resolve({
          ...page([[id, 0]], id - 10, id + 10, 115),
          anchor: pairPosition(id),
        });
      },
    };
    const reader: WindowReader = { id: null, read: withLiveRow, client };
    const { result, rerender, unmount } = renderHook(
      ({ id }) =>
        useConversationWindow({
          ask: { id, anchor: address(id) },
          readers: [reader],
          pending: false,
          failed: false,
          join: () => {
            throw new Error(`seed ${seed} joined across an uncovered gap`);
          },
        }),
      { initialProps: { id: 32 } },
    );

    await act(() => Promise.resolve());
    expect(
      result.current.rows?.events.map(({ eventId }) => eventId).toSorted(),
      `seed ${seed}`,
    ).toEqual([32, 44].map((id) => pairCursor(id).eventId).toSorted());
    act(() => {
      result.current.older();
      result.current.newer();
      result.current.older();
    });
    expect(signals).toHaveLength(2);
    if (seed % 2 === 0) {
      rerender({ id: 70 });
    } else {
      act(() => result.current.drop());
    }
    await act(async () => {
      const reply = () => {
        if (seed % 3 === 0) asked.after.reject(new Error("relay lost"));
        else if (seed % 3 === 1)
          asked.after.resolve({
            result: "unavailable",
            reason: "server-unsupported",
          });
        else asked.after.resolve(page([[45, 0]], null, 50, 116));
      };
      if (seed % 4 < 2) reply();
      asked.before.resolve(page([[20, 0]], null, null, 118));
      if (seed % 4 >= 2) reply();
      await Promise.allSettled([asked.before.promise, asked.after.promise]);
    });
    expect(signals.every(({ aborted }) => aborted)).toBe(true);
    if (seed % 2 === 0) {
      expect(result.current.rows?.events.map(({ eventId }) => eventId)).toEqual(
        [pairCursor(70).eventId],
      );
    } else {
      expect(result.current.rows).toBeNull();
    }
    unmount();
  }
});

it("waits for an older peer’s empty newest page and leaves if that feed gets a row", async () => {
  const { read } = openedPages(
    {
      readId: 1,
      sidesKey: "launch-peer",
      sides: { a: new Set(["launch"]), b: new Set(["peer-0"]) },
      feed: "team",
    },
    null,
    "pair",
  );
  const newest = withStep(
    read,
    { type: "newest", pages: [page([[100, 0]], 90, null, 100)] },
    null,
  );
  const team: WindowReader = {
    id: "team",
    read: newest,
    client: {
      pairPage: () => Promise.resolve(null),
      pairWindow: () =>
        Promise.resolve({
          ...page([[32, 0]], 20, 50, 100),
          anchor: pairPosition(32),
        }),
    },
  };
  const personal: WindowReader = {
    id: null,
    read: { ...read, feed: "personal" },
    client: {
      pairPage: () => Promise.resolve(null),
      pairWindow: () =>
        Promise.resolve({
          result: "unavailable",
          reason: "server-unsupported",
        }),
    },
  };
  const ask = {
    id: 1,
    anchor: { kind: "position" as const, ...pairPosition(32) },
  };
  const { result, rerender } = renderHook(
    ({ person, pending }) =>
      useConversationWindow({
        ask,
        readers: [person, team],
        pending,
        failed: false,
        join: () => {
          throw new Error("joined across a gap");
        },
      }),
    { initialProps: { person: personal, pending: true } },
  );
  await act(() => Promise.resolve());
  expect(result.current.pause).toBe(true);
  expect(result.current.rows).toBeNull();
  rerender({ person: personal, pending: false });
  await act(() => Promise.resolve());
  expect(result.current.pause).toBe(true);
  expect(result.current.rows).toBeNull();

  const empty = withStep(
    personal.read,
    {
      type: "newest",
      pages: [page([], null, null, 100)],
    },
    null,
  );
  rerender({ person: { ...personal, read: empty }, pending: false });
  await act(() => Promise.resolve());
  expect(result.current.rows?.events.map(({ eventId }) => eventId)).toEqual([
    pairCursor(32).eventId,
  ]);

  const shared = withStep(empty, { type: "rows", events: [row(40, 0)] }, null);
  rerender({ person: { ...personal, read: shared }, pending: false });
  expect(result.current.exit).toBe(true);
  expect(result.current.pause).toBe(false);
  expect(result.current.rows).toBeNull();
});
