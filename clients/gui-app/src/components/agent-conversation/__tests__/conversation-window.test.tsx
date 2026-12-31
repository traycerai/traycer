import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { act, renderHook } from "@testing-library/react";
import { useEffect, useEffectEvent } from "react";
import { expect, it, vi } from "vitest";
import type { CommGraphFeedReads } from "@/lib/comm-graph/comm-graph-feed-reads";
import type { HostCommunicationGraphPairPageResponseV21 } from "@traycer/protocol/host/epic/communication-graph";
import { openedPages, withStep, type PairStep } from "../conversation-source";
import {
  useConversationWindow,
  type WindowReader,
  type ConversationWindowView,
} from "../conversation-window";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
  type PairPosition,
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
      result.current.rows?.events.map(({ eventId }) => eventId),
      `seed ${seed}`,
    ).toEqual([32, 44].map((id) => pairCursor(id).eventId));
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

it.each([
  { finish: "Newest", completed: false },
  { finish: "a completed handoff", completed: true },
])("releases retained rows after $finish", async ({ completed }) => {
  const { read } = openedPages(
    {
      readId: 1,
      sidesKey: "launch-peer",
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
  const anchor = pairPosition(32);
  const around = vi.fn(() =>
    Promise.resolve({ ...page([[32, 0]], 20, 50, 100), anchor }),
  );
  const client: NonNullable<WindowReader["client"]> = {
    pairPage: () => Promise.resolve(null),
    pairWindow: (request) =>
      request.after
        ? Promise.resolve({
            result: "unavailable",
            reason: "server-unsupported",
          })
        : around(),
  };
  const saved = { id: 0, anchor: { kind: "position" as const, ...anchor } };
  const { result, rerender } = renderHook(
    ({ current }) =>
      useConversationWindow({
        ask: saved,
        readers: [{ id: null, read: current, client }],
        pending: false,
        failed: false,
        join: () => {
          throw new Error("The window never reached ordinary history");
        },
      }),
    { initialProps: { current: newest } },
  );
  await act(() => Promise.resolve());
  expect(result.current.showing).toBe(true);
  await act(() => {
    result.current.newer();
    return Promise.resolve();
  });
  expect(result.current.exit).toBe(true);
  expect(result.current.kept?.map(({ eventId }) => eventId)).toEqual([
    anchor.eventId,
  ]);
  const ordinary = completed
    ? withStep(
        newest,
        {
          type: "older",
          asked: newest.reads[0],
          page: page([[32, 0]], null, null, 100),
        },
        null,
      )
    : newest;
  rerender({ current: ordinary });

  act(() => result.current.drop());
  rerender({
    current: withStep(
      ordinary,
      {
        type: "rows",
        events: [{ ...row(45, 0), ingestVersion: 101 }],
      },
      null,
    ),
  });
  await act(() => Promise.resolve());
  expect(result.current).toMatchObject({
    exit: false,
    kept: null,
    asking: false,
    showing: false,
  });
  expect(around).toHaveBeenCalledTimes(1);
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
  expect(result.current.pause).toBe(false);
  expect(result.current.rows).toBeNull();
  rerender({ person: personal, pending: false });
  await act(() => Promise.resolve());
  expect(result.current.pause).toBe(false);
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

it.each([1, 2, 3, 4])(
  "finds window invariant %i in generated histories",
  async (fault) => {
    for (let seed = 0; seed < 12; seed += 1) {
      const id = 32 + seed;
      const before = id - 8;
      const end = id + 10;
      const old = id - 10;
      const middle = id + 1;
      const newTarget = 95;
      const edge = deferred<Page>();
      const replacement = deferred<Page>();
      const edgeReads: Array<{
        before: PairPosition | null;
        b: ReadonlyArray<string>;
      }> = [];
      const anchors: Array<number | string> = [];
      const tail = historyBeforeLink();
      const reader: WindowReader = {
        id: null,
        read: tail,
        client: {
          pairPage: (request) => {
            edgeReads.push({ before: request.before, b: request.sides.b });
            return edge.promise;
          },
          pairWindow: (request) => {
            if (request.after) throw new Error("unexpected forward page");
            const { around } = request;
            if (around.kind === "receipt") {
              anchors.push(around.messageId);
              return replacement.promise;
            }
            const second = request.sides.b.includes("peer-32");
            anchors.push(around.capturedAt / 1000);
            if (around.eventId === pairCursor(newTarget).eventId)
              return replacement.promise;
            return Promise.resolve({
              ...page(
                second
                  ? []
                  : [
                      [old, 0],
                      [id, 0],
                    ],
                second ? before + 1 : before - 2,
                end,
                100,
              ),
              anchor: pairPosition(id),
            });
          },
        },
      };
      const initial = {
        id: 1,
        anchor: { kind: "position" as const, ...pairPosition(id) },
      };
      const { result, rerender, unmount } = renderHook<
        ConversationWindowView,
        {
          ask: Parameters<typeof useConversationWindow>[0]["ask"];
          current: WindowReader;
        }
      >(
        ({
          ask,
          current,
        }: {
          ask: Parameters<typeof useConversationWindow>[0]["ask"];
          current: WindowReader;
        }) =>
          useConversationWindow({
            ask,
            readers: [current],
            pending: false,
            failed: false,
            join: () => {
              throw new Error("joined before covering the newest page");
            },
          }),
        { initialProps: { ask: initial, current: reader } },
      );
      await act(() => Promise.resolve());
      expect(result.current.showing, `seed ${seed}`).toBe(true);
      if (fault <= 2) {
        act(() => result.current.older());
        expect(edgeReads, `seed ${seed}`).toEqual([
          { before: pairPosition(before + 1), b: ["peer-32"] },
        ]);
        if (fault === 1) {
          await act(async () => {
            edge.reject(new Error("relay interrupted"));
            await edge.promise.catch(() => undefined);
          });
          expect(result.current.showing, `seed ${seed}`).toBe(true);
          expect(result.current.loadingOlder).toBe(false);
        } else {
          // These are ordered by capture time, then by event id. The live
          // message shares the target's capture time and arrives much later.
          const live = {
            ...row(middle, 0),
            capturedAt: pairPosition(id).capturedAt,
            ingestVersion: 130,
          };
          const current = {
            ...reader,
            read: withStep(tail, { type: "rows", events: [live] }, null),
          };
          rerender({ ask: initial, current });
          await act(async () => {
            edge.resolve(page([[before, 32]], before - 3, null, 120));
            await edge.promise;
          });
          const server = [old, before, id, middle];
          expect(
            result.current.rows?.events.map(({ eventId }) => eventId),
            `seed ${seed}`,
          ).toEqual(
            server
              .filter((value) => value >= before - 2)
              .map((value) => pairCursor(value).eventId),
          );
        }
      } else if (fault === 3) {
        rerender({
          ask: {
            id: 2,
            anchor: { kind: "position", ...pairPosition(newTarget) },
          },
          current: reader,
        });
        rerender({ ask: null, current: reader });
        expect(result.current.showing, `seed ${seed}`).toBe(false);
        expect(result.current.pause, `seed ${seed}`).toBe(false);
      } else {
        rerender({
          ask: {
            id: 2,
            anchor: {
              kind: "receipt",
              messageId: `receipt-${old}`,
              senderAgentId: "launch",
              receiverAgentId: "peer-0",
            },
          },
          current: reader,
        });
        expect(anchors, `seed ${seed}`).toContain(`receipt-${old}`);
        expect(result.current.showing).toBe(false);
      }
      unmount();
    }
  },
);

it("runs the main walk when a listed reader has no usable client (5)", () => {
  const read = historyBeforeLink();
  const { result } = renderHook(() =>
    useConversationWindow({
      ask: { id: 1, anchor: { kind: "position", ...pairPosition(32) } },
      readers: [{ id: "team", read, client: null }],
      pending: false,
      failed: false,
      join: () => undefined,
    }),
  );
  expect(result.current.pause).toBe(false);
});

it.each([8, 9, 10])(
  "handles a page or reader constraint (%i)",
  async (fault) => {
    const tail = historyBeforeLink();
    const read =
      fault === 10
        ? withStep(
            tail,
            {
              type: "newest",
              pages: [
                page([[65, 0]], 60, null, 100),
                page([[95, 32]], 90, null, 105),
              ],
            },
            null,
          )
        : tail;
    const asks: PairPosition[] = [];
    const joins: PairStep[] = [];
    const reader: WindowReader = {
      id: null,
      read,
      client: {
        pairPage: (request) => {
          if (request.before !== null) asks.push(request.before);
          return Promise.resolve(page([[19, 32]], 18, null, 99));
        },
        pairWindow: (request) => {
          const second = request.sides.b.includes("peer-32");
          return Promise.resolve({
            ...page(
              second ? [] : [[32, 0]],
              second ? 25 : 20,
              fault === 10 ? 95 : 50,
              105,
            ),
            anchor: pairPosition(32),
          });
        },
      },
    };
    const losing: WindowReader = {
      id: "empty",
      read: {
        ...tail,
        events: new Map(),
        reads: tail.reads.map((share) => ({ ...share, before: null })),
      },
      client: {
        pairPage: () => Promise.resolve(null),
        pairWindow: () =>
          Promise.reject(
            new HostRpcError({
              code: "DOWNGRADE_UNSUPPORTED",
              message: "older peer",
              method: "host.communicationGraph.readPairPage",
              requestId: "older",
              fatalDetails: null,
            }),
          ),
      },
    };
    const ask = {
      id: 6,
      anchor: { kind: "position" as const, ...pairPosition(32) },
    };
    const readers = fault === 9 ? [reader, losing] : [reader];
    const { result, rerender } = renderHook(
      ({ current }) =>
        useConversationWindow({
          ask,
          readers: current,
          pending: false,
          failed: false,
          join: (_, step) => {
            joins.push(step);
          },
        }),
      { initialProps: { current: readers } },
    );
    await act(() => Promise.resolve());
    expect(result.current.showing).toBe(true);
    if (fault === 8) {
      await act(() => {
        result.current.older();
        return Promise.resolve();
      });
      expect(asks).toEqual([pairPosition(25)]);
      expect(result.current.rows?.before).toEqual(pairPosition(25));
    } else if (fault === 10) {
      expect(joins).toHaveLength(0);
      const caughtUp = withStep(read, { type: "caughtUp", version: 105 }, null);
      rerender({ current: [{ ...reader, read: caughtUp }] });
      expect(joins).toHaveLength(1);
    }
  },
);

it("keeps the stretch across a failed edge and a hidden reader (1)", async () => {
  const read = historyBeforeLink();
  const controller = new AbortController();
  const before: Array<PairPosition | null> = [];
  const client: NonNullable<WindowReader["client"]> = {
    pairPage: (request) => {
      before.push(request.before);
      return before.length === 1
        ? Promise.reject(new Error("connection lost"))
        : Promise.resolve(page([], null, null, 120));
    },
    pairWindow: (request) =>
      Promise.resolve({
        ...page(
          request.sides.b.includes("peer-32") ? [] : [[32, 0]],
          20,
          45,
          100,
        ),
        anchor: pairPosition(32),
      }),
  };
  const reader = { id: null, read, client, ended: controller.signal };
  const ask = {
    id: 2,
    anchor: { kind: "position" as const, ...pairPosition(32) },
  };
  const { result, rerender, unmount } = renderHook<
    ConversationWindowView,
    { current: WindowReader }
  >(
    ({ current }) =>
      useConversationWindow({
        ask,
        readers: [current],
        pending: false,
        failed: false,
        join: () => undefined,
      }),
    { initialProps: { current: reader } },
  );
  await act(() => Promise.resolve());
  await act(() => {
    result.current.older();
    return Promise.resolve();
  });
  expect(before).toEqual([pairPosition(20)]);
  expect(result.current.loadingOlder).toBe(false);
  act(() => result.current.older());
  expect(before).toHaveLength(1);
  act(() => controller.abort());
  rerender({ current: { id: null, read, client: null } });
  expect(result.current.rows?.events.map(({ eventId }) => eventId)).toEqual([
    pairCursor(32).eventId,
  ]);
  act(() => result.current.older());
  expect(before).toHaveLength(1);
  rerender({ current: { id: null, read, client } });
  await act(() => {
    result.current.older();
    return Promise.resolve();
  });
  expect(before).toEqual([pairPosition(20), pairPosition(20)]);
  expect(result.current.showing).toBe(true);
  unmount();
});

it.each(["before", "newer"] as const)(
  "rechecks a wanted %s edge when the old team's request settles",
  async (edge) => {
    const read = historyBeforeLink();
    const held = deferred<Page>();
    const oldPage = vi.fn(() => held.promise);
    const newPage = vi.fn(() => Promise.reject(new Error("still offline")));
    const opening = {
      ...page([[32, 0]], 20, 45, 100),
      anchor: pairPosition(32),
    };
    const oldClient = {
      pairPage: oldPage,
      pairWindow: (request: Parameters<CommGraphFeedReads["pairWindow"]>[0]) =>
        request.after ? oldPage() : Promise.resolve(opening),
    };
    const reader = { id: "team", read, client: oldClient, turn: {} };
    const ask = {
      id: 1,
      anchor: { kind: "position" as const, ...pairPosition(32) },
    };
    const { result, rerender } = renderHook<
      ConversationWindowView,
      {
        current: WindowReader;
        wanted: boolean;
      }
    >(
      ({ current, wanted }) => {
        const window = useConversationWindow({
          ask,
          readers: [current],
          pending: false,
          failed: false,
          join: () => undefined,
        });
        const checkEdge = useEffectEvent(() => {
          if (wanted) {
            if (edge === "before") window.older();
            else window.newer();
          }
        });
        const { turn, showing, edgeRecheck } = window;
        useEffect(() => {
          checkEdge();
        }, [turn, showing, edgeRecheck, wanted]);
        return window;
      },
      { initialProps: { current: reader, wanted: true } },
    );
    await act(() => Promise.resolve());
    expect(result.current.showing).toBe(true);
    expect(oldPage).toHaveBeenCalledTimes(1);

    const replacement = {
      ...reader,
      turn: {},
      client: { pairPage: newPage, pairWindow: newPage },
    };
    rerender({ current: replacement, wanted: true });
    expect(newPage).toHaveBeenCalledTimes(0);
    await act(async () => {
      held.reject(new Error("old team client closed"));
      await held.promise.catch(() => undefined);
    });
    expect(newPage).toHaveBeenCalledTimes(1);
  },
);

it("resumes the ordinary walk when the probing computer loses its turn (5)", async () => {
  const controller = new AbortController();
  const pageOut = deferred<Page>();
  const { result } = renderHook(() =>
    useConversationWindow({
      ask: { id: 1, anchor: { kind: "position", ...pairPosition(32) } },
      readers: [
        {
          id: null,
          read: historyBeforeLink(),
          ended: controller.signal,
          client: {
            pairPage: () => Promise.resolve(null),
            pairWindow: () => pageOut.promise,
          },
        },
      ],
      pending: false,
      failed: false,
      join: () => undefined,
    }),
  );
  expect(result.current.pause).toBe(true);
  act(() => controller.abort());
  expect(result.current.pause).toBe(false);
  await act(async () => {
    pageOut.resolve({
      ...page([[32, 0]], 20, 50, 100),
      anchor: pairPosition(32),
    });
    await pageOut.promise;
  });
  expect(result.current.showing).toBe(false);
});

it("keeps one probe when the renderer replays effects and the directory changes", async () => {
  const reply = deferred<Page>();
  const pairWindow = vi.fn(() => reply.promise);
  const reader: WindowReader = {
    id: null,
    read: historyBeforeLink(),
    client: { pairWindow, pairPage: () => Promise.resolve(null) },
  };
  const { result, rerender } = renderHook(
    ({ pending }: { pending: boolean }) =>
      useConversationWindow({
        ask: {
          id: 1,
          anchor: {
            kind: "receipt",
            messageId: "receipt-32",
            senderAgentId: "launch",
            receiverAgentId: "peer-0",
          },
        },
        readers: [reader],
        pending,
        failed: false,
        join: () => undefined,
      }),
    { initialProps: { pending: false }, reactStrictMode: true },
  );
  rerender({ pending: true });
  rerender({ pending: false });
  expect(pairWindow).toHaveBeenCalledTimes(1);
  await act(async () => {
    reply.resolve({
      ...page([[32, 0]], 20, 50, 100),
      anchor: pairPosition(32),
    });
    await reply.promise;
  });
  expect(result.current.rows?.events.map(({ eventId }) => eventId)).toEqual([
    pairCursor(32).eventId,
  ]);
});

it.each(["probe", "placement", "edge"])(
  "reports a cloud refusal from the active %s",
  async (phase) => {
    const refusal = new HostRpcError({
      code: "FORBIDDEN",
      message: "Cloud denied conversation access",
      requestId: "window-denial",
      method: "host.communicationGraph.readPairPage",
      fatalDetails: null,
    });
    const onDenied = vi.fn();
    const read = historyBeforeLink();
    const ask = {
      id: 1,
      anchor: {
        kind: "receipt" as const,
        messageId: "receipt-32",
        senderAgentId: "launch",
        receiverAgentId: "peer-0",
      },
    };
    const reader: WindowReader = {
      id: null,
      read,
      client: {
        pairPage: () => Promise.reject(refusal),
        pairWindow: (request) => {
          if (
            phase ===
            (request.around?.kind === "receipt" ? "probe" : "placement")
          )
            return Promise.reject(refusal);
          return Promise.resolve({
            ...page(
              request.sides.b.includes("peer-32") ? [] : [[32, 0]],
              20,
              50,
              100,
            ),
            anchor: pairPosition(32),
          });
        },
      },
    };
    const options = {
      ask,
      readers: [reader],
      pending: false,
      failed: false,
      join: () => undefined,
      onDenied,
    };
    const { result } = renderHook(() => useConversationWindow(options));
    await act(() => Promise.resolve());
    if (phase === "edge") {
      expect(result.current.showing).toBe(true);
      await act(() => {
        result.current.older();
        return Promise.resolve();
      });
    }
    expect(onDenied).toHaveBeenCalledWith(reader);
    expect(result.current.rows).toBeNull();
    expect(result.current.kept).toBeNull();
  },
);

it("cannot draw a withdrawn team's window after the team is listed again", async () => {
  const read = historyBeforeLink();
  const client: NonNullable<WindowReader["client"]> = {
    pairPage: () => Promise.resolve(null),
    pairWindow: (request) =>
      Promise.resolve({
        ...page(
          request.sides.b.includes("peer-32") ? [] : [[32, 0]],
          20,
          50,
          100,
        ),
        anchor: pairPosition(32),
      }),
  };
  const first = { id: "team", read: { ...read, feed: "team" }, client };
  const { result, rerender } = renderHook<
    ConversationWindowView,
    { readers: ReadonlyArray<WindowReader> }
  >(
    ({ readers }) =>
      useConversationWindow({
        ask: { id: 1, anchor: { kind: "position", ...pairPosition(32) } },
        readers,
        pending: false,
        failed: false,
        join: () => undefined,
      }),
    { initialProps: { readers: [first] } },
  );
  await act(() => Promise.resolve());
  expect(result.current.rows?.events.map(({ eventId }) => eventId)).toEqual([
    pairCursor(32).eventId,
  ]);
  rerender({ readers: [] });
  expect(result.current.exit).toBe(true);
  expect(result.current.kept).toBeNull();
  const replacement = {
    ...first,
    read: { ...historyBeforeLink(), feed: "team" },
  };
  rerender({ readers: [replacement] });
  expect(result.current.exit).toBe(true);
  expect(result.current.kept).toBeNull();
});

function generatedHistory(seed: number) {
  return Array.from({ length: 79 }, (_, index) => ({
    ...row(1 + ((index * (seed + 1) + seed) % 79), index % 2 === 0 ? 0 : 32),
    capturedAt: Math.floor(index / 2) * 1000,
  })).sort(
    (a, b) => a.capturedAt - b.capturedAt || a.eventId.localeCompare(b.eventId),
  );
}

it("draws the ordered intersection after each generated server answer", async () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const history = generatedHistory(seed);
    const tail = historyBeforeLink();
    const rings = [0, 1].map((share) =>
      history.filter(
        (event) =>
          event.receiverAgentId === (share === 0 ? "peer-0" : "peer-32"),
      ),
    );
    const place = ({ capturedAt, eventId }: PairPosition): PairPosition => ({
      capturedAt,
      eventId,
    });
    const makePage = (
      events: Page["events"],
      next: PairPosition | null,
      newer: PairPosition | null,
    ): Page => ({ ...page([], null, null, 100), events, next, newer });
    const target = history[39];
    const headPages = rings.map((rows) =>
      makePage(rows.slice(-4), place(rows[rows.length - 4]), null),
    );
    const read = withStep(
      openedPages(tail, null, "pair").read,
      { type: "newest", pages: headPages },
      null,
    );
    const inHistory = (position: PairPosition) =>
      history.findIndex((row) => row.eventId === position.eventId);
    const requested = vi.fn();
    const openings = rings.map(() => deferred<void>());
    const byShare = (ids: ReadonlyArray<string>) =>
      Number(ids.includes("peer-32"));
    const before = (rows: Page["events"], bound: PairPosition) =>
      rows.filter((event) => inHistory(event) < inHistory(bound)).slice(-2);
    const after = (rows: Page["events"], bound: PairPosition) =>
      rows.filter((event) => inHistory(event) > inHistory(bound)).slice(0, 2);
    const reader: WindowReader = {
      id: null,
      read,
      client: {
        pairPage: (request) => {
          if (request.before === null)
            throw new Error("unexpected newest read");
          const share = byShare(request.sides.b);
          requested("before", share, request.before);
          const events = before(rings[share], request.before);
          return Promise.resolve(makePage(events, place(events[0]), null));
        },
        pairWindow: (request) => {
          const share = byShare(request.sides.b);
          const rows = rings[share];
          if (request.after) {
            requested("newer", share, request.after);
            const events = after(rows, request.after);
            return Promise.resolve(makePage(events, null, place(events[1])));
          }
          const anchor = request.around;
          if (anchor.kind !== "position") throw new Error("unexpected receipt");
          const events = [
            ...before(rows, anchor),
            ...rows.filter((row) => row.eventId === anchor.eventId),
            ...after(rows, anchor),
          ];
          return openings[share].promise.then(() => ({
            ...makePage(
              events,
              place(events[0]),
              place(events[events.length - 1]),
            ),
            anchor,
          }));
        },
      },
    };
    const { result, unmount } = renderHook(() =>
      useConversationWindow({
        ask: { id: seed, anchor: { kind: "position", ...place(target) } },
        readers: [reader],
        pending: false,
        failed: false,
        join: () => {
          throw new Error("joined across an unread gap");
        },
      }),
    );
    const ranges = rings.map((rows) => {
      const at = rows.findIndex((event) => inHistory(event) >= 39);
      return { before: at - 2, newer: at + 1 + Number(rows[at] === target) };
    });
    const reaches = (edge: "before" | "newer") =>
      ranges.map((range, share) => inHistory(rings[share][range[edge]]));
    const check = () => {
      const first = Math.max(...reaches("before"));
      const last = Math.min(...reaches("newer"));
      expect(
        result.current.rows?.events.map((event) => event.eventId),
        `seed ${seed}`,
      ).toEqual(history.slice(first, last + 1).map((row) => row.eventId));
    };
    const first = openings[seed % 2];
    const second = openings[1 - (seed % 2)];
    await act(() => {
      first.resolve(undefined);
      return first.promise;
    });
    expect(result.current.rows).toBeNull();
    await act(() => {
      second.resolve(undefined);
      return second.promise;
    });
    check();
    for (const edge of ["before", "newer", "newer", "before"] as const) {
      const stops = reaches(edge);
      const share = stops.indexOf(
        edge === "before" ? Math.max(...stops) : Math.min(...stops),
      );
      const bound = place(history[stops[share]]);
      await act(() => {
        (edge === "before" ? result.current.older : result.current.newer)();
        return Promise.resolve();
      });
      expect(requested).toHaveBeenLastCalledWith(edge, share, bound);
      ranges[share][edge] += edge === "before" ? -2 : 2;
      check();
    }
    unmount();
  }
});
