import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  useChatTitleSearch,
  type ChatTitleSearch,
  type ChatTitleSearchRequest,
} from "@/hooks/chats/use-chat-title-search";
import {
  chatRow,
  createTitleSearchHost,
  invalidCursor,
  negotiateListChatRecords,
  pageOf,
  type PageReply,
  recordedSearches,
  retryableUnauthorized,
  rpcFailure,
  TITLE_SEARCH_HOST_ID,
  TITLE_SEARCH_VIEWER_ID,
  type TitleSearchHost,
} from "@/hooks/chats/__tests__/title-search-host-fixture";

const redials = vi.hoisted(() => ({ hostIds: [] as string[] }));
// The switch is a constant of the build; title searches are sent only with it on.
vi.mock("@/hooks/chats/unarchived-first-list-switch", () => ({
  UNARCHIVED_FIRST_LIST_ENABLED: true,
}));

vi.mock("@/lib/host/session-connectivity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/session-connectivity")>();
  return {
    ...actual,
    redialHostForRetry: (hostId: string) => {
      redials.hostIds.push(hostId);
      actual.redialHostForRetry(hostId);
    },
  };
});

let host: TitleSearchHost;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: host.queryClient },
    props.children,
  );
}

function requestFor(
  overrides: Partial<ChatTitleSearchRequest>,
): ChatTitleSearchRequest {
  return {
    client: host.client,
    epicId: "epic-1",
    viewerUserId: TITLE_SEARCH_VIEWER_ID,
    sessionFence: 1,
    text: "alpha",
    listsEmptyText: false,
    opening: 0,
    roles: ["bot"],
    scopes: ["exclude", "only"],
    limit: 2,
    ...overrides,
  };
}

function mount(initial: ChatTitleSearchRequest) {
  return renderHook(
    (request: ChatTitleSearchRequest) => useChatTitleSearch(request),
    {
      wrapper,
      initialProps: initial,
    },
  );
}

/** Moves the fake clock and lets the answers that become due land. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Past the 200 ms debounce, with the answers it asks for landed. */
async function settle(): Promise<void> {
  await advance(200);
  await advance(100);
}

function readyOf(search: ChatTitleSearch) {
  if (search.kind !== "ready") {
    throw new Error(`expected a ready search, got ${search.kind}`);
  }
  return search;
}

function ids(search: ChatTitleSearch): string[] {
  return readyOf(search).rows.map((row) => row.chatId);
}

function bots(
  count: number,
  prefix: string,
  archived: boolean,
): ChatRecordSummaryV116[] {
  return Array.from({ length: count }, (_, index) =>
    chatRow({
      chatId: `${prefix}-${String(index)}`,
      title: `alpha ${prefix} ${String(index)}`,
      archived,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  negotiateListChatRecords(17);
  host = createTitleSearchHost();
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  redials.hostIds.length = 0;
});

describe("useChatTitleSearch gating", () => {
  it("serves nothing and sends nothing to a peer below 1.17", async () => {
    negotiateListChatRecords(16);

    const { result } = mount(requestFor({}));
    await settle();

    expect(result.current).toEqual({ kind: "unserved" });
    expect(recordedSearches(host)).toEqual([]);
  });

  it("sends the select with the 1.17 floor at dispatch to a peer at 1.17", async () => {
    host.rows = bots(1, "live", false);

    const { result } = mount(requestFor({}));
    await settle();

    expect(ids(result.current)).toEqual(["live-0"]);
    const [first] = recordedSearches(host);
    expect(first.select).toEqual({
      kind: "search",
      text: "alpha",
      roles: ["bot"],
      archived: "exclude",
      after: null,
      limit: 2,
    });
    expect(first.requiredHostMethodVersion).toEqual({
      method: "epic.listChatRecords",
      version: { major: 1, minor: 17 },
    });
  });

  it("sends nothing for text over 512 characters", async () => {
    const { result } = mount(requestFor({ text: "a".repeat(513) }));
    await settle();

    expect(result.current).toEqual({ kind: "unsearchable" });
    expect(recordedSearches(host)).toEqual([]);
  });

  it("asks nothing for empty text unless the surface lists it", async () => {
    host.rows = bots(1, "live", false);

    const idle = mount(requestFor({ text: "  ", listsEmptyText: false }));
    await settle();
    expect(idle.result.current).toEqual({ kind: "idle" });
    expect(recordedSearches(host)).toEqual([]);

    const listing = mount(requestFor({ text: "  ", listsEmptyText: true }));
    await settle();
    expect(ids(listing.result.current)).toEqual(["live-0"]);
  });
});

describe("useChatTitleSearch typing", () => {
  it("drops the earlier answer at once, sends nothing before the pause, and cancels the earlier request", async () => {
    host.rows = bots(1, "live", false);
    const gate = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.text === "alpha live"
        ? { kind: "hold", promise: gate.promise }
        : null;
    const { result, rerender } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    expect(ids(result.current)).toEqual(["live-0"]);

    rerender(requestFor({ text: "alpha live", scopes: ["exclude"] }));
    expect(result.current).toEqual({ kind: "loading" });
    await advance(199);
    expect(recordedSearches(host)).toHaveLength(1);

    await advance(1);
    const searches = recordedSearches(host);
    expect(searches).toHaveLength(2);
    expect(searches[1].select.text).toBe("alpha live");
    expect(searches[1].signal.aborted).toBe(false);

    rerender(requestFor({ text: "alpha live 2", scopes: ["exclude"] }));
    expect(result.current).toEqual({ kind: "loading" });
    await advance(0);
    expect(searches[1].signal.aborted).toBe(true);
    expect(recordedSearches(host)).toHaveLength(2);
  });

  it("cancels the request in flight when the surface closes", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    const view = mount(requestFor({}));
    await settle();
    const [pending] = recordedSearches(host);
    expect(pending.signal.aborted).toBe(false);

    view.unmount();
    await advance(0);

    expect(pending.signal.aborted).toBe(true);
  });
});

describe("useChatTitleSearch session replacement", () => {
  it("never shows the answer to a session that was replaced on the same host", async () => {
    const stale = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.after === null && staleHeld
        ? { kind: "hold", promise: stale.promise }
        : null;
    let staleHeld = true;
    host.rows = [chatRow({ chatId: "fresh", title: "alpha fresh" })];
    const { result, rerender } = mount(requestFor({ sessionFence: 1 }));
    await settle();
    expect(result.current).toEqual({ kind: "loading" });

    staleHeld = false;
    rerender(requestFor({ sessionFence: 2 }));
    await settle();
    stale.resolve(
      pageOf([chatRow({ chatId: "old", title: "alpha old" })], null),
    );
    await advance(0);

    expect(ids(result.current)).toEqual(["fresh"]);
  });
});

describe("useChatTitleSearch scopes and pages", () => {
  it("reads the next scope's first page when a scope ends, and a later page of a scope only on load", async () => {
    host.pageSize = 2;
    host.rows = [...bots(3, "live", false), ...bots(1, "old", true)];

    const { result } = mount(requestFor({}));
    await settle();

    const afterFirst = readyOf(result.current);
    expect(afterFirst.rows.map((row) => row.chatId)).toEqual([
      "live-0",
      "live-1",
    ]);
    expect(afterFirst.more.kind).toBe("available");
    expect(recordedSearches(host)).toHaveLength(1);

    if (afterFirst.more.kind !== "available") return;
    const more = afterFirst.more;
    act(() => {
      more.load();
    });
    await advance(0);

    const afterLoad = readyOf(result.current);
    expect(afterLoad.rows.map((row) => row.chatId)).toEqual([
      "live-0",
      "live-1",
      "live-2",
      "old-0",
    ]);
    expect(afterLoad.more).toEqual({ kind: "none" });
    expect(
      recordedSearches(host).map((search) => [
        search.select.archived,
        search.select.after,
      ]),
    ).toEqual([
      ["exclude", null],
      ["exclude", "o2"],
      ["only", null],
    ]);
  });

  it("lists each chat once, in the order the host answered", async () => {
    host.script = (select) => {
      if (select.archived === "only") return null;
      return select.after === null
        ? {
            kind: "page",
            page: pageOf(
              [
                chatRow({ chatId: "b", title: "alpha b" }),
                chatRow({ chatId: "a", title: "alpha a" }),
              ],
              "o2",
            ),
          }
        : {
            kind: "page",
            page: pageOf(
              [
                chatRow({ chatId: "a", title: "alpha a" }),
                chatRow({ chatId: "c", title: "alpha c" }),
              ],
              null,
            ),
          };
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const first = readyOf(result.current);
    if (first.more.kind !== "available") throw new Error("no second page");
    const more = first.more;
    act(() => {
      more.load();
    });
    await advance(0);

    expect(ids(result.current)).toEqual(["b", "a", "c"]);
  });
});

describe("useChatTitleSearch failures", () => {
  function twoPageHost(): void {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
  }

  async function loadSecondPage(result: {
    readonly current: ChatTitleSearch;
  }): Promise<void> {
    const first = readyOf(result.current);
    if (first.more.kind !== "available") throw new Error("no second page");
    const more = first.more;
    act(() => {
      more.load();
    });
    await advance(0);
  }

  it("starts over once on a stale cursor, with no loop", async () => {
    twoPageHost();
    let refused = 0;
    host.script = (select) => {
      if (select.after === null) return null;
      refused += 1;
      return refused === 1 ? { kind: "throw", error: invalidCursor() } : null;
    };
    const shown: ChatTitleSearch[] = [];
    const { result } = renderHook(
      (request: ChatTitleSearchRequest) => {
        const search = useChatTitleSearch(request);
        shown.push(search);
        return search;
      },
      {
        wrapper,
        initialProps: requestFor({ scopes: ["exclude"] }),
      },
    );
    await settle();

    await loadSecondPage(result);
    await advance(10_000);

    expect(
      shown.filter(
        (search) =>
          search.kind === "failed" ||
          (search.kind === "ready" && search.more.kind === "failed"),
      ),
    ).toEqual([]);
    expect(recordedSearches(host).map((search) => search.select.after)).toEqual(
      [null, "o1", null],
    );
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
  });

  it("fails after a second stale cursor, and its retry starts over from the top", async () => {
    twoPageHost();
    host.script = (select) =>
      select.after === null ? null : { kind: "throw", error: invalidCursor() };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    await loadSecondPage(result);
    await advance(10_000);
    await loadSecondPage(result);
    await advance(10_000);

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0"]);
    if (failed.more.kind !== "failed") throw new Error("not failed");
    const before = recordedSearches(host).length;

    host.script = null;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(0);

    const searches = recordedSearches(host);
    expect(searches.slice(before).map((search) => search.select.after)).toEqual(
      [null],
    );
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
  });

  it("keeps earlier pages when a later page fails, and retries that page", async () => {
    twoPageHost();
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    await loadSecondPage(result);
    await advance(10_000);

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0"]);
    if (failed.more.kind !== "failed") throw new Error("not failed");
    expect(
      recordedSearches(host).filter((search) => search.select.after === "o1"),
    ).toHaveLength(3);

    host.script = null;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(0);

    expect(redials.hostIds).toEqual([TITLE_SEARCH_HOST_ID]);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);
  });

  it("does not retry a refusal that the same request meets again", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });

    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await advance(10_000);

    expect(result.current.kind).toBe("failed");
    expect(recordedSearches(host)).toHaveLength(1);
  });
});

describe("useChatTitleSearch restarts and returns", () => {
  async function loadMore(result: {
    readonly current: ChatTitleSearch;
  }): Promise<void> {
    const shown = readyOf(result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);
  }

  it("restarts from the top once when a refetch of a page is refused and its earlier data is retained", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await loadMore(result);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);

    host.script = (select) =>
      select.after === "o1" ? { kind: "throw", error: invalidCursor() } : null;
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes('"o1"'),
      });
    });
    await advance(10_000);

    expect(recordedSearches(host).map((search) => search.select.after)).toEqual(
      [null, "o1", "o1", null],
    );
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
  });

  it("keeps the rows shown through a restart, and when the first page then fails, keeps them with a retry", async () => {
    host.pageSize = 1;
    host.rows = bots(4, "live", false);
    let restarted = false;
    const reopened = Promise.withResolvers<PageReply>();
    host.script = (select) => {
      if (select.after === "o2" && !restarted) {
        restarted = true;
        return { kind: "throw", error: invalidCursor() };
      }
      if (restarted && select.after === null) {
        return { kind: "hold", promise: reopened.promise };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await loadMore(result);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);

    await loadMore(result);
    await advance(0);

    const restarting = readyOf(result.current);
    expect(restarting.rows.map((row) => row.chatId)).toEqual([
      "live-0",
      "live-1",
    ]);
    expect(restarting.more).toEqual({ kind: "loading" });

    reopened.reject(rpcFailure("RPC_ERROR"));
    await advance(10_000);

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0", "live-1"]);
    if (failed.more.kind !== "failed") throw new Error("not failed");
    const before = recordedSearches(host).length;

    host.script = null;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(0);

    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual([null]);
    expect(ids(result.current)).toEqual(["live-0"]);
  });

  it("does not take up the pages a search had when its text is returned to", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    const { result, rerender } = mount(
      requestFor({ text: "alpha", scopes: ["exclude"] }),
    );
    await settle();
    await loadMore(result);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);
    const before = recordedSearches(host).length;

    rerender(requestFor({ text: "alphax", scopes: ["exclude"] }));
    rerender(requestFor({ text: "alpha", scopes: ["exclude"] }));
    await settle();

    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
    expect(recordedSearches(host)).toHaveLength(before);
  });

  it("drops the further pages of an earlier opening, and takes the first page from the cache", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    const { result, rerender } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const shown = readyOf(result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);
    const before = recordedSearches(host).length;

    rerender(requestFor({ scopes: ["exclude"], opening: 1 }));
    await settle();

    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
    expect(recordedSearches(host)).toHaveLength(before);
  });

  it("asks again in a later opening though the host refused the viewer in the earlier one", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    const { result, rerender } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await advance(10_000);
    expect(result.current.kind).toBe("failed");
    expect(recordedSearches(host)).toHaveLength(1);

    host.script = () => null;
    host.rows = bots(1, "live", false);
    rerender(requestFor({ scopes: ["exclude"], opening: 1 }));
    await settle();

    expect(ids(result.current)).toEqual(["live-0"]);
    expect(recordedSearches(host)).toHaveLength(2);
  });
});

describe("useChatTitleSearch access refusals", () => {
  async function loadMore(result: {
    readonly current: ChatTitleSearch;
  }): Promise<void> {
    const shown = readyOf(result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);
  }

  it.each([{ code: "FORBIDDEN" }, { code: "UNAUTHORIZED" }] as const)(
    "takes back every row when a later page is refused with $code",
    async ({ code }) => {
      host.pageSize = 1;
      host.rows = bots(3, "live", false);
      let revoked = false;
      host.script = (select) =>
        revoked || select.after !== null
          ? { kind: "throw", error: rpcFailure(code) }
          : null;
      const { result } = mount(requestFor({ scopes: ["exclude"] }));
      await settle();
      expect(ids(result.current)).toEqual(["live-0"]);
      revoked = true;

      await loadMore(result);
      await advance(10_000);

      expect(result.current.kind).toBe("failed");
    },
  );

  it("takes back the rows carried through a restart when the restarted first page is refused", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    let restarted = false;
    host.script = (select) => {
      if (select.after === "o1" && !restarted) {
        restarted = true;
        return { kind: "throw", error: invalidCursor() };
      }
      if (restarted && select.after === null) {
        return { kind: "throw", error: rpcFailure("FORBIDDEN") };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    await loadMore(result);
    await advance(10_000);

    expect(result.current.kind).toBe("failed");
  });

  it("takes back the rows when a refetch of a page keeping its old data is refused", async () => {
    host.rows = bots(1, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    expect(ids(result.current)).toEqual(["live-0"]);

    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);

    expect(result.current.kind).toBe("failed");
  });
});

describe("useChatTitleSearch carried rows", () => {
  it("does not bring back rows from an older attempt once the first page has answered", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    let refused = 0;
    host.script = (select) => {
      if (select.after === "o2" && refused === 0) {
        refused = 1;
        return { kind: "throw", error: invalidCursor() };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    for (let page = 0; page < 2; page += 1) {
      const shown = readyOf(result.current);
      if (shown.more.kind !== "available") throw new Error("no further page");
      const more = shown.more;
      act(() => {
        more.load();
      });
      await advance(0);
    }
    await advance(10_000);
    expect(ids(result.current)).toEqual(["live-0"]);
    const again = readyOf(result.current);
    if (again.more.kind !== "available") throw new Error("no further page");
    const againMore = again.more;
    act(() => {
      againMore.load();
    });
    await advance(0);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);

    const reopened = Promise.withResolvers<PageReply>();
    host.script = (select) => {
      if (select.after === "o1") {
        return { kind: "throw", error: invalidCursor() };
      }
      return select.after === null && refreshed
        ? { kind: "hold", promise: reopened.promise }
        : { kind: "page", page: pageOf([], null) };
    };
    let refreshed = false;
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);
    const failed = readyOf(result.current);
    if (failed.more.kind !== "failed") throw new Error("not failed");

    refreshed = true;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(0);

    expect(result.current).toEqual({ kind: "loading" });
  });
});

describe("useChatTitleSearch reading a kept page again", () => {
  /** Reads the pages asked after `after` again, past the query's retries. */
  async function readAgain(after: string | null): Promise<void> {
    const cursor = `"after":${JSON.stringify(after)}`;
    act(() => {
      void host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes(cursor),
      });
    });
    await advance(10_000);
  }

  it("fails, not answers no rows, when an empty page cannot be read again", async () => {
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    expect(ids(result.current)).toEqual([]);

    host.script = () => ({ kind: "throw", error: rpcFailure("RPC_ERROR") });
    await readAgain(null);

    const failed = result.current;
    if (failed.kind !== "failed") throw new Error(`got ${failed.kind}`);
    const before = recordedSearches(host).length;

    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    act(() => {
      failed.retry();
    });
    await advance(0);
    expect(recordedSearches(host)).toHaveLength(before + 1);
    expect(result.current).toEqual({ kind: "loading" });

    gate.resolve(pageOf(bots(1, "live", false), null));
    await advance(0);
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more).toEqual({ kind: "none" });
  });

  it("keeps the rows when a page cannot be read again, and its retry asks for that page", async () => {
    host.pageSize = 1;
    host.rows = bots(2, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const first = readyOf(result.current);
    if (first.more.kind !== "available") throw new Error("no second page");
    const next = first.more;
    act(() => {
      next.load();
    });
    await advance(0);

    host.script = () => ({ kind: "throw", error: rpcFailure("RPC_ERROR") });
    await readAgain("o1");

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0", "live-1"]);
    if (failed.more.kind !== "failed") throw new Error("not failed");
    const before = recordedSearches(host).length;

    host.script = null;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(0);

    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual(["o1"]);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);
    expect(readyOf(result.current).more).toEqual({ kind: "none" });
  });

  it("drops a refused page's rows though an earlier page cannot be read again, and starts over on retry", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    let refusedOnce = false;
    host.script = (select) => {
      if (select.after === "o1" && !refusedOnce) {
        refusedOnce = true;
        return { kind: "throw", error: invalidCursor() };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const loadMore = async (): Promise<void> => {
      const shown = readyOf(result.current);
      if (shown.more.kind !== "available") throw new Error("no further page");
      const more = shown.more;
      act(() => {
        more.load();
      });
      await advance(0);
    };
    // Spends the one restart a refused cursor gets, then loads two pages.
    await loadMore();
    await advance(10_000);
    await loadMore();
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);

    host.script = (select) => ({
      kind: "throw",
      error: select.after === null ? rpcFailure("RPC_ERROR") : invalidCursor(),
    });
    const beforeRefetch = recordedSearches(host).length;
    act(() => {
      void host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);
    expect(
      recordedSearches(host)
        .slice(beforeRefetch)
        .map((search) => search.select.after),
    ).toContain("o1");

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0"]);
    if (failed.more.kind !== "failed") throw new Error("not failed");
    const before = recordedSearches(host).length;

    host.script = null;
    const more = failed.more;
    act(() => {
      more.retry();
    });
    await advance(10_000);

    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual([null]);
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(readyOf(result.current).more.kind).toBe("available");
  });
});

describe("useChatTitleSearch quiet period", () => {
  it("asks nothing until the debounce after the last edit, though an edit was undone", async () => {
    const gate = Promise.withResolvers<PageReply>();
    let first = true;
    host.script = () => {
      if (!first) return null;
      first = false;
      return { kind: "hold", promise: gate.promise };
    };
    host.rows = [chatRow({ chatId: "m", title: "map" })];
    const { result, rerender } = mount(
      requestFor({ text: "map", scopes: ["exclude"] }),
    );
    await settle();
    const [inFlight] = recordedSearches(host);
    expect(inFlight.signal.aborted).toBe(false);

    rerender(requestFor({ text: "maps", scopes: ["exclude"] }));
    await advance(0);
    expect(inFlight.signal.aborted).toBe(true);

    rerender(requestFor({ text: "map", scopes: ["exclude"] }));
    await advance(199);
    expect(result.current).toEqual({ kind: "loading" });
    expect(recordedSearches(host)).toHaveLength(1);

    await advance(1);
    await advance(100);
    expect(recordedSearches(host)).toHaveLength(2);
    expect(ids(result.current)).toEqual(["m"]);
  });
});

describe("useChatTitleSearch refusals and the first edit", () => {
  async function loadMore(result: {
    readonly current: ChatTitleSearch;
  }): Promise<void> {
    const shown = readyOf(result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);
  }

  const searchQueries = {
    predicate: (query: { readonly queryKey: readonly unknown[] }) =>
      JSON.stringify(query.queryKey).includes("search"),
  };

  it("asks nothing for text present at mount until the debounce, and asks at once for no text", async () => {
    host.rows = bots(1, "live", false);
    mount(requestFor({ scopes: ["exclude"] }));

    await advance(199);
    expect(recordedSearches(host)).toHaveLength(0);
    await advance(1);
    expect(recordedSearches(host)).toHaveLength(1);

    mount(requestFor({ text: "", listsEmptyText: true, scopes: ["exclude"] }));
    await advance(0);
    expect(recordedSearches(host)).toHaveLength(2);
  });

  it("does not bring carried rows back when a refusal is followed by a refetch of its pending page", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    let mode: "restart" | "refuse" | "hold" = "restart";
    const gate = Promise.withResolvers<PageReply>();
    host.script = (select) => {
      if (mode === "restart" && select.after === "o1") {
        mode = "refuse";
        return { kind: "throw", error: invalidCursor() };
      }
      if (mode === "refuse" && select.after === null) {
        return { kind: "throw", error: rpcFailure("FORBIDDEN") };
      }
      if (mode === "hold" && select.after === null) {
        return { kind: "hold", promise: gate.promise };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await loadMore(result);
    await advance(10_000);
    expect(result.current.kind).toBe("failed");

    mode = "hold";
    if (result.current.kind !== "failed") return;
    const { retry } = result.current;
    act(() => {
      retry();
    });
    await advance(0);

    expect(result.current).toEqual({ kind: "loading" });
  });

  it("neither restarts nor carries nor advances when a refused first page sits beside a continuation refused as stale", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await loadMore(result);
    const before = recordedSearches(host).length;

    host.script = (select) =>
      select.after === null
        ? { kind: "throw", error: rpcFailure("FORBIDDEN") }
        : { kind: "throw", error: invalidCursor() };
    await act(async () => {
      await host.queryClient.refetchQueries(searchQueries);
    });
    await advance(10_000);

    expect(result.current.kind).toBe("failed");
    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual([null, "o1"]);
  });

  it("keeps the earlier rows and retries on its own when a continuation meets a retryable UNAUTHORIZED", async () => {
    host.pageSize = 1;
    host.rows = bots(2, "live", false);
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: retryableUnauthorized() };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    await loadMore(result);
    await advance(10_000);

    const failed = readyOf(result.current);
    expect(failed.rows.map((row) => row.chatId)).toEqual(["live-0"]);
    expect(failed.more.kind).toBe("failed");
    expect(
      recordedSearches(host).filter((search) => search.select.after === "o1"),
    ).toHaveLength(3);
  });
});

describe("useChatTitleSearch refusal state", () => {
  async function loadMore(result: {
    readonly current: ChatTitleSearch;
  }): Promise<void> {
    const shown = readyOf(result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);
  }

  const refetchSearches = async (): Promise<void> => {
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);
  };

  it("fails with no rows when a page past a stale cursor is refused, and its retry starts again at the first page", async () => {
    host.pageSize = 1;
    host.rows = bots(4, "live", false);
    let refusedOnce = false;
    host.script = (select) => {
      if (select.after === "o1" && !refusedOnce) {
        refusedOnce = true;
        return { kind: "throw", error: invalidCursor() };
      }
      return null;
    };
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    await loadMore(result);
    await advance(10_000);
    await loadMore(result);
    await loadMore(result);
    expect(ids(result.current)).toEqual(["live-0", "live-1", "live-2"]);

    host.script = (select) => {
      if (select.after === "o1") {
        return { kind: "throw", error: invalidCursor() };
      }
      return select.after === "o2"
        ? { kind: "throw", error: rpcFailure("FORBIDDEN") }
        : null;
    };
    const beforeRefetch = recordedSearches(host).length;
    await refetchSearches();
    expect(
      recordedSearches(host)
        .slice(beforeRefetch)
        .some((search) => search.select.after === "o2"),
    ).toBe(true);
    expect(result.current.kind).toBe("failed");
    const before = recordedSearches(host).length;
    if (result.current.kind !== "failed") return;
    const { retry } = result.current;

    act(() => {
      retry();
    });
    await advance(10_000);

    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual([null]);
    expect(ids(result.current)).toEqual(["live-0"]);
  });

  async function refusedSecondPage(): Promise<{
    readonly result: { readonly current: ChatTitleSearch };
  }> {
    host.pageSize = 1;
    host.rows = bots(2, "live", false);
    let revoked = false;
    host.script = (select) =>
      revoked || select.after !== null
        ? { kind: "throw", error: rpcFailure("FORBIDDEN") }
        : null;
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    revoked = true;
    await loadMore(result);
    await advance(10_000);
    expect(result.current.kind).toBe("failed");
    return { result };
  }

  it("shows no rows while the refused page is asked again, and shows them when it answers", async () => {
    const { result } = await refusedSecondPage();
    await advance(1000);
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    if (result.current.kind !== "failed") throw new Error("not failed");
    const { retry } = result.current;

    act(() => {
      retry();
    });
    await advance(0);
    expect(result.current).toEqual({ kind: "loading" });

    gate.resolve(
      pageOf([chatRow({ chatId: "live-0", title: "alpha live 0" })], "o1"),
    );
    await advance(100);
    expect(ids(result.current)).toEqual(["live-0"]);
  });

  it("fails again when the asked-again page is refused again", async () => {
    const { result } = await refusedSecondPage();
    await advance(1000);
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    if (result.current.kind !== "failed") throw new Error("not failed");
    const { retry } = result.current;
    act(() => {
      retry();
    });
    await advance(0);
    expect(result.current).toEqual({ kind: "loading" });

    gate.reject(rpcFailure("FORBIDDEN"));
    await advance(100);

    expect(result.current.kind).toBe("failed");
  });

  it("shows rows again when a refetch of the first page succeeds after a refusal", async () => {
    host.rows = bots(1, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    await refetchSearches();
    expect(result.current.kind).toBe("failed");
    await advance(1000);

    host.script = null;
    if (result.current.kind !== "failed") return;
    const { retry } = result.current;
    act(() => {
      retry();
    });
    await advance(10_000);

    expect(ids(result.current)).toEqual(["live-0"]);
  });

  it("keeps the carried rows through a restart that follows a lifted refusal", async () => {
    host.pageSize = 1;
    host.rows = bots(4, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    await refetchSearches();
    expect(result.current.kind).toBe("failed");
    await advance(1000);
    host.script = null;
    if (result.current.kind !== "failed") return;
    const { retry } = result.current;
    act(() => {
      retry();
    });
    await advance(10_000);
    await loadMore(result);
    expect(ids(result.current)).toEqual(["live-0", "live-1"]);

    let refused = false;
    const reopened = Promise.withResolvers<PageReply>();
    host.script = (select) => {
      if (select.after === "o2" && !refused) {
        refused = true;
        return { kind: "throw", error: invalidCursor() };
      }
      return refused && select.after === null
        ? { kind: "hold", promise: reopened.promise }
        : null;
    };
    await loadMore(result);
    await advance(0);

    const restarting = readyOf(result.current);
    expect(restarting.rows.map((row) => row.chatId)).toEqual([
      "live-0",
      "live-1",
    ]);
    expect(restarting.more).toEqual({ kind: "loading" });
  });
});

describe("useChatTitleSearch access latch", () => {
  const refuse = () => ({
    kind: "throw" as const,
    error: rpcFailure("FORBIDDEN"),
  });

  it("asks again, and never shows cached rows, when a text is returned to after a refusal", async () => {
    host.rows = [chatRow({ chatId: "old", title: "alpha old" })];
    host.script = (select) => (select.text === "beta" ? refuse() : null);
    const { result, rerender } = mount(
      requestFor({ text: "alpha", scopes: ["exclude"] }),
    );
    await settle();
    expect(ids(result.current)).toEqual(["old"]);

    rerender(requestFor({ text: "beta", scopes: ["exclude"] }));
    await settle();
    expect(result.current.kind).toBe("failed");

    host.rows = [chatRow({ chatId: "new", title: "alpha new" })];
    const before = recordedSearches(host).length;
    rerender(requestFor({ text: "alpha", scopes: ["exclude"] }));
    expect(result.current).toEqual({ kind: "loading" });
    await settle();

    expect(recordedSearches(host).length).toBeGreaterThan(before);
    expect(ids(result.current)).toEqual(["new"]);
  });

  it("neither lifts the refusal nor shows rows when a request asked before it answers late", async () => {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const first = readyOf(result.current);
    if (first.more.kind !== "available") throw new Error("no further page");
    const more = first.more;
    act(() => {
      more.load();
    });
    await advance(0);

    const late = Promise.withResolvers<PageReply>();
    let nulls = 0;
    host.script = (select) => {
      if (select.after !== null) return refuse();
      nulls += 1;
      return nulls === 1 ? { kind: "hold", promise: late.promise } : refuse();
    };
    await act(async () => {
      void host.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes('"after":null'),
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes('"o1"'),
      });
    });
    await advance(10_000);
    expect(result.current.kind).toBe("failed");

    late.resolve(
      pageOf([chatRow({ chatId: "live-0", title: "alpha live 0" })], null),
    );
    await advance(100);

    expect(result.current.kind).toBe("failed");
  });

  it("refuses every surface searching the task, and asks again only once a retry succeeds", async () => {
    host.pageSize = 1;
    host.rows = bots(2, "live", false);
    const surface = () => mount(requestFor({ scopes: ["exclude"] }));
    const a = surface();
    const b = surface();
    await settle();
    expect(ids(b.result.current)).toEqual(["live-0"]);

    host.script = refuse;
    const shown = readyOf(a.result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(10_000);
    expect(a.result.current.kind).toBe("failed");
    expect(b.result.current.kind).toBe("failed");
    const afterRefusal = recordedSearches(host).length;
    await advance(60_000);
    expect(recordedSearches(host)).toHaveLength(afterRefusal);

    host.script = null;
    if (a.result.current.kind !== "failed") return;
    const { retry } = a.result.current;
    act(() => {
      retry();
    });
    await advance(10_000);

    expect(ids(a.result.current)).toEqual(["live-0"]);
    expect(ids(b.result.current)).toEqual(["live-0"]);
  });

  it("starts a further generation when a refusal follows a lift", async () => {
    host.rows = bots(1, "live", false);
    const { result } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    host.script = refuse;
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);
    expect(result.current.kind).toBe("failed");
    await advance(1000);

    host.script = null;
    if (result.current.kind !== "failed") return;
    const { retry } = result.current;
    const beforeRetry = recordedSearches(host).length;
    act(() => {
      retry();
    });
    await advance(10_000);
    expect(ids(result.current)).toEqual(["live-0"]);
    expect(recordedSearches(host)).toHaveLength(beforeRetry + 1);

    host.script = refuse;
    const before = recordedSearches(host).length;
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(10_000);

    expect(result.current.kind).toBe("failed");
    expect(recordedSearches(host).length).toBeGreaterThan(before + 1);
  });

  it("lets a surface still on the old generation neither lift nor undo a refusal another surface just met", async () => {
    host.pageSize = 1;
    host.rows = bots(2, "live", false);
    const { result, rerender } = renderHook(
      (props: { readonly second: boolean }) => ({
        first: useChatTitleSearch(requestFor({ scopes: ["exclude"] })),
        second: useChatTitleSearch(
          requestFor({
            text: props.second ? "alpha live" : "",
            scopes: ["exclude"],
          }),
        ),
      }),
      { wrapper, initialProps: { second: false } },
    );
    await settle();
    const shown = readyOf(result.current.first);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(0);

    const secondGate = Promise.withResolvers<PageReply>();
    const firstGate = Promise.withResolvers<PageReply>();
    host.script = (select) => {
      if (select.text === "alpha live") {
        return { kind: "hold", promise: secondGate.promise };
      }
      return select.after === "o1"
        ? { kind: "hold", promise: firstGate.promise }
        : refuse();
    };
    await act(async () => {
      void host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes('"o1"'),
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender({ second: true });
    await advance(300);

    await act(async () => {
      secondGate.resolve(
        pageOf([chatRow({ chatId: "s", title: "alpha live s" })], null),
      );
      firstGate.reject(rpcFailure("FORBIDDEN"));
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(10_000);

    expect(result.current.first.kind).toBe("failed");
  });
});

describe("useChatTitleSearch refusal hold and settling", () => {
  const refuse = () => ({
    kind: "throw" as const,
    error: rpcFailure("FORBIDDEN"),
  });

  async function refusedSurface() {
    host.pageSize = 1;
    host.rows = bots(3, "live", false);
    let revoked = false;
    host.script = () => (revoked ? refuse() : null);
    const view = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    revoked = true;
    const shown = readyOf(view.result.current);
    if (shown.more.kind !== "available") throw new Error("no further page");
    const more = shown.more;
    act(() => {
      more.load();
    });
    await advance(10_000);
    expect(view.result.current.kind).toBe("failed");
    const asked = recordedSearches(host).length;
    await advance(60_000);
    expect(recordedSearches(host)).toHaveLength(asked);
    return { view, asked };
  }

  it("asks again when the person uses retry", async () => {
    const { view, asked } = await refusedSurface();
    if (view.result.current.kind !== "failed") return;
    const { retry } = view.result.current;

    act(() => {
      retry();
    });
    await advance(0);

    expect(recordedSearches(host)).toHaveLength(asked + 1);
    expect(redials.hostIds).toEqual([TITLE_SEARCH_HOST_ID]);
  });

  it("retries the first page, and a success lifts the refusal, after a retry fails for a passing reason", async () => {
    const { view } = await refusedSurface();
    host.script = () => ({ kind: "throw", error: rpcFailure("RPC_ERROR") });
    if (view.result.current.kind !== "failed") return;
    const first = view.result.current;
    act(() => {
      first.retry();
    });
    await advance(10_000);
    expect(view.result.current.kind).toBe("failed");
    const before = recordedSearches(host).length;

    host.script = null;
    const second = view.result.current;
    act(() => {
      second.retry();
    });
    await advance(10_000);

    expect(
      recordedSearches(host)
        .slice(before)
        .map((search) => search.select.after),
    ).toEqual([null]);
    expect(ids(view.result.current)).toEqual(["live-0"]);
  });

  it("asks again when the query changes", async () => {
    const { view, asked } = await refusedSurface();

    view.rerender(requestFor({ text: "alphax", scopes: ["exclude"] }));
    await settle();

    expect(recordedSearches(host)).toHaveLength(asked + 1);
  });

  it("asks when a surface is newly mounted", async () => {
    const { asked } = await refusedSurface();

    mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    expect(recordedSearches(host)).toHaveLength(asked + 1);
  });

  it("settles with a bounded number of requests when one surface is always refused and another always answered", async () => {
    host.rows = bots(2, "live", false);
    host.script = (select) => (select.text === "alpha" ? refuse() : null);
    renderHook(
      () => ({
        refused: useChatTitleSearch(
          requestFor({ text: "alpha", scopes: ["exclude"] }),
        ),
        answered: useChatTitleSearch(
          requestFor({ text: "beta", scopes: ["exclude"] }),
        ),
      }),
      { wrapper },
    );

    await settle();
    await advance(60_000);
    const settled = recordedSearches(host).length;
    await advance(60_000);

    expect(settled).toBeLessThanOrEqual(6);
    expect(recordedSearches(host)).toHaveLength(settled);
  });

  it("settles with a bounded number of requests when a later scope is refused", async () => {
    host.rows = bots(2, "live", false);
    host.script = (select) => (select.archived === "only" ? refuse() : null);
    const { result } = mount(requestFor({}));

    await settle();
    await advance(60_000);
    const settled = recordedSearches(host).length;
    await advance(60_000);

    expect(settled).toBeLessThanOrEqual(4);
    expect(recordedSearches(host)).toHaveLength(settled);
    expect(result.current.kind).toBe("failed");
  });

  it("refuses the task when an inactive search query is refused, and shows no cached rows afterwards", async () => {
    host.rows = bots(1, "live", false);
    const first = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    expect(ids(first.result.current)).toEqual(["live-0"]);
    first.unmount();

    host.script = refuse;
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    const second = mount(requestFor({ scopes: ["exclude"] }));
    await settle();

    expect(second.result.current).toEqual({ kind: "loading" });
  });

  it("refuses a surface whose text changed after an earlier text's query was refused", async () => {
    host.rows = bots(1, "live", false);
    const { result, rerender } = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    rerender(requestFor({ text: "alpha live", scopes: ["exclude"] }));
    await settle();
    expect(ids(result.current)).toEqual(["live-0"]);

    host.script = (select) => (select.text === "alpha" ? refuse() : null);
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes('"text":"alpha"'),
      });
    });
    await advance(100);

    expect(result.current.kind).toBe("failed");
  });

  it("does not lift a refusal with a success whose fetch began before the latest refusal", async () => {
    host.rows = bots(3, "live", false);
    const surface = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const idle = mount(requestFor({ text: "gamma", scopes: ["exclude"] }));
    await settle();
    idle.unmount();
    const late = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.text === "beta"
        ? refuse()
        : { kind: "hold", promise: late.promise };
    await act(async () => {
      void host.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes('"text":"gamma"'),
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    mount(requestFor({ text: "beta", scopes: ["exclude"] }));
    await settle();
    expect(surface.result.current.kind).toBe("failed");
    const asked = recordedSearches(host).length;

    late.resolve(
      pageOf([chatRow({ chatId: "live-0", title: "gamma live 0" })], null),
    );
    await advance(60_000);

    expect(surface.result.current.kind).toBe("failed");
    expect(recordedSearches(host)).toHaveLength(asked);
  });

  it("does not lift a refusal with a success under an old key, even one fetched after the refusal", async () => {
    host.rows = bots(3, "live", false);
    const surface = mount(requestFor({ scopes: ["exclude"] }));
    await settle();
    const idle = mount(requestFor({ text: "gamma", scopes: ["exclude"] }));
    await settle();
    idle.unmount();
    host.script = (select) => (select.text === "beta" ? refuse() : null);
    mount(requestFor({ text: "beta", scopes: ["exclude"] }));
    await settle();
    expect(surface.result.current.kind).toBe("failed");
    const asked = recordedSearches(host).length;

    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes('"text":"gamma"'),
      });
    });
    await advance(60_000);

    expect(surface.result.current.kind).toBe("failed");
    expect(recordedSearches(host)).toHaveLength(asked + 1);
  });
});
