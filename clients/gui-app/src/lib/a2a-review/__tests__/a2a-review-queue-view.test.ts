import { describe, expect, it } from "vitest";
import type { A2aReviewRefusal } from "@traycer/protocol/host/a2a-review/schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  a2aReviewMethodsSupported,
  assignA2aReviewPages,
  confirmedA2aReviewRowIds,
  contiguousA2aReviewCursors,
  FIRST_A2A_REVIEW_PAGES,
  deriveA2aReviewQueueView,
  firstA2aReviewRefusal,
  type A2aReviewListPageState,
  type A2aReviewQueueView,
  type A2aReviewQueueViewInput,
} from "@/lib/a2a-review/a2a-review-queue-view";
import { A2A_REVIEW_QUEUE_PAGE_LIMIT } from "@/lib/a2a-review/a2a-review-rows";
import { REVIEW_ENVIRONMENT_ID, reviewSummary } from "./a2a-review-fixtures";

const okPage = (
  ids: readonly string[],
  pendingCount: number,
): A2aReviewListPageState => ({
  data: {
    status: "ok",
    environmentId: REVIEW_ENVIRONMENT_ID,
    pendingCount,
    reviews: ids.map((id) => reviewSummary(id, {})),
  },
  error: null,
  fetchStatus: "idle",
  dataUpdatedAt: 1,
});

const refusedList = (
  reason: "not_admin" | "not_personal_host",
): A2aReviewRefusal => ({ status: "refused", reason });

const failure = (
  code: "E_HOST_UNSUPPORTED" | "E_COMPUTER_NEEDED" | "RPC_ERROR",
) =>
  new HostRpcError({
    code,
    message: "failed",
    requestId: "req-1",
    method: "a2aReview.list",
    fatalDetails: null,
  });

/** A queue that is ready; each test breaks one thing in it. */
function input(
  overrides: Partial<A2aReviewQueueViewInput>,
): A2aReviewQueueViewInput {
  return {
    clientBound: true,
    viewerVerified: true,
    pagesContiguous: true,
    computerNeeded: false,
    methodsSupported: true,
    firstPage: okPage(["a"], 1),
    laterPages: [],
    reads: [],
    decide: undefined,
    ...overrides,
  };
}

function rowIds(view: A2aReviewQueueView): string[] {
  if (view.kind !== "ready")
    throw new Error(`expected ready, got ${view.kind}`);
  return view.rows.map((row) => row.reviewId);
}

describe("deriveA2aReviewQueueView", () => {
  it("names what a ready queue shows", () => {
    const view = deriveA2aReviewQueueView(
      input({ firstPage: okPage(["a", "b"], 2) }),
    );

    expect(view).toMatchObject({
      kind: "ready",
      pendingCount: 2,
      hasMore: false,
      loadingMore: false,
      refreshFailed: false,
    });
    expect(rowIds(view)).toEqual(["a", "b"]);
  });

  describe("precedence", () => {
    const everythingWrong = input({
      computerNeeded: true,
      clientBound: false,
      methodsSupported: false,
      decide: refusedList("not_admin"),
      firstPage: {
        data: undefined,
        error: failure("RPC_ERROR"),
        fetchStatus: "idle",
        dataUpdatedAt: 0,
      },
    });

    it("answers computer-needed ahead of everything", () => {
      expect(deriveA2aReviewQueueView(everythingWrong)).toEqual({
        kind: "computer-needed",
      });
    });

    it("answers no-host before unsupported", () => {
      expect(
        deriveA2aReviewQueueView({ ...everythingWrong, computerNeeded: false }),
      ).toEqual({ kind: "no-host" });
    });

    it("answers unsupported before a refusal", () => {
      expect(
        deriveA2aReviewQueueView({
          ...everythingWrong,
          computerNeeded: false,
          clientBound: true,
        }),
      ).toEqual({ kind: "unsupported" });
    });

    it("answers a refusal before an error", () => {
      expect(
        deriveA2aReviewQueueView({
          ...everythingWrong,
          computerNeeded: false,
          clientBound: true,
          methodsSupported: true,
        }),
      ).toEqual({ kind: "refused", reason: "not_admin" });
    });
  });

  describe("a refusal from any call stands for the whole queue", () => {
    it.each([
      ["a decision", { decide: refusedList("not_admin") }],
      [
        "the first page",
        { firstPage: { ...okPage(["a"], 1), data: refusedList("not_admin") } },
      ],
      [
        "a later page",
        {
          laterPages: [{ ...okPage([], 1), data: refusedList("not_admin") }],
        },
      ],
      ["a read", { reads: [refusedList("not_admin")] }],
    ])("from %s", (_name, overrides) => {
      expect(deriveA2aReviewQueueView(input(overrides))).toEqual({
        kind: "refused",
        reason: "not_admin",
      });
    });

    it("keeps the reason a team host's refusal names", () => {
      expect(
        deriveA2aReviewQueueView(
          input({ decide: refusedList("not_personal_host") }),
        ),
      ).toEqual({ kind: "refused", reason: "not_personal_host" });
    });
  });

  describe("a first page with no answer", () => {
    const unanswered = (
      error: HostRpcError | null,
      fetchStatus: "idle" | "fetching",
    ) =>
      input({
        firstPage: { data: undefined, error, fetchStatus, dataUpdatedAt: 0 },
      });

    it("is an error for a failed call", () => {
      expect(
        deriveA2aReviewQueueView(unanswered(failure("RPC_ERROR"), "idle")),
      ).toEqual({ kind: "error" });
    });

    it("is computer-needed or unsupported for the codes that say so", () => {
      expect(
        deriveA2aReviewQueueView(
          unanswered(failure("E_COMPUTER_NEEDED"), "idle"),
        ),
      ).toEqual({ kind: "computer-needed" });
      expect(
        deriveA2aReviewQueueView(
          unanswered(failure("E_HOST_UNSUPPORTED"), "idle"),
        ),
      ).toEqual({ kind: "unsupported" });
    });

    it("is loading while it fetches, and no-host when it is held back", () => {
      expect(deriveA2aReviewQueueView(unanswered(null, "fetching"))).toEqual({
        kind: "loading",
      });
      expect(deriveA2aReviewQueueView(unanswered(null, "idle"))).toEqual({
        kind: "no-host",
      });
    });
  });

  describe("a ready queue", () => {
    const PAGE = A2A_REVIEW_QUEUE_PAGE_LIMIT;
    const ids = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => `p-${from + index}`);

    it("has more when the last page is full and fewer rows are loaded than are pending", () => {
      expect(
        deriveA2aReviewQueueView(
          input({ firstPage: okPage(ids(0, PAGE), PAGE + 20) }),
        ),
      ).toMatchObject({ hasMore: true, loadingMore: false });
    });

    it("has no more when the last page is short, though fewer rows are loaded than are pending", () => {
      expect(
        deriveA2aReviewQueueView(
          input({ firstPage: okPage(ids(0, PAGE - 1), PAGE + 20) }),
        ),
      ).toMatchObject({ hasMore: false });
    });

    it("is loading more, not having more, while a later page loads", () => {
      expect(
        deriveA2aReviewQueueView(
          input({
            firstPage: okPage(ids(0, PAGE), PAGE + 20),
            laterPages: [
              {
                data: undefined,
                error: null,
                fetchStatus: "fetching",
                dataUpdatedAt: 0,
              },
            ],
          }),
        ),
      ).toMatchObject({ hasMore: false, loadingMore: true });
    });

    it("merges later pages, and has no more once every pending row is loaded", () => {
      const view = deriveA2aReviewQueueView(
        input({
          firstPage: okPage(ids(0, PAGE), PAGE + 1),
          laterPages: [okPage(ids(PAGE - 1, 2), PAGE + 1)],
        }),
      );

      expect(view).toMatchObject({ kind: "ready", hasMore: false });
      expect(rowIds(view)).toEqual(ids(0, PAGE + 1));
    });

    it("keeps its rows and flags a failed refresh of a loaded page", () => {
      const view = deriveA2aReviewQueueView(
        input({
          firstPage: { ...okPage(["a"], 1), error: failure("RPC_ERROR") },
        }),
      );

      expect(view).toMatchObject({ kind: "ready", refreshFailed: true });
      expect(rowIds(view)).toEqual(["a"]);
    });

    it("is loading while the viewer is not verified, after the host checks", () => {
      expect(
        deriveA2aReviewQueueView(input({ viewerVerified: false })),
      ).toEqual({ kind: "loading" });
      expect(
        deriveA2aReviewQueueView(
          input({ viewerVerified: false, clientBound: false }),
        ),
      ).toEqual({ kind: "no-host" });
    });
  });

  describe("when the rows may drop a selection", () => {
    it("is authoritative only when every page answered, none is being read again, and the pages are contiguous", () => {
      const settled = okPage(["a"], 1);
      expect(
        deriveA2aReviewQueueView(input({ firstPage: settled })),
      ).toMatchObject({ authoritative: true });
      expect(
        deriveA2aReviewQueueView(
          input({ firstPage: { ...settled, fetchStatus: "fetching" } }),
        ),
      ).toMatchObject({ authoritative: false });
      expect(
        deriveA2aReviewQueueView(
          input({ firstPage: { ...settled, error: failure("RPC_ERROR") } }),
        ),
      ).toMatchObject({ authoritative: false });
      expect(
        deriveA2aReviewQueueView(
          input({ firstPage: settled, pagesContiguous: false }),
        ),
      ).toMatchObject({ authoritative: false });
    });

    it("changes its revision whenever any page is answered again", () => {
      const revisionOf = (first: number, later: number) => {
        const view = deriveA2aReviewQueueView(
          input({
            firstPage: { ...okPage(["a"], 2), dataUpdatedAt: first },
            laterPages: [{ ...okPage(["b"], 2), dataUpdatedAt: later }],
          }),
        );
        if (view.kind !== "ready") throw new Error("expected ready");
        return view.revision;
      };

      expect(revisionOf(1, 2)).toBe(revisionOf(1, 2));
      expect(revisionOf(1, 2)).not.toBe(revisionOf(1, 3));
      expect(revisionOf(1, 2)).not.toBe(revisionOf(4, 2));
    });
  });
});

describe("firstA2aReviewRefusal", () => {
  const quiet = {
    firstPage: okPage(["a"], 1),
    laterPages: [],
    reads: [],
    decide: undefined,
  };

  it("is null when nothing was refused", () => {
    expect(firstA2aReviewRefusal(quiet)).toBeNull();
  });

  it("names the reason of the first call that was refused", () => {
    expect(
      firstA2aReviewRefusal({
        ...quiet,
        reads: [undefined, refusedList("not_personal_host")],
        decide: refusedList("not_admin"),
      }),
    ).toBe("not_admin");
  });
});

describe("contiguousA2aReviewCursors", () => {
  const PAGE = A2A_REVIEW_QUEUE_PAGE_LIMIT;
  const full = (prefix: string): A2aReviewListPageState =>
    okPage(
      Array.from({ length: PAGE }, (_, index) => `${prefix}-${index}`),
      PAGE * 3,
    );

  it("starts each page right after the last row of the page before it, as that page last answered", () => {
    expect(
      contiguousA2aReviewCursors(
        3,
        [full("a"), full("b"), full("c")],
        [null, `a-${PAGE - 1}`, `b-${PAGE - 1}`],
      ),
    ).toEqual([null, `a-${PAGE - 1}`, `b-${PAGE - 1}`]);
  });

  it("moves the next page's cursor when a refreshed page now ends on another row, and asks no page after it until that page answers for it", () => {
    const refreshed = okPage(
      [
        "a-0",
        "new-arrival",
        ...Array.from({ length: PAGE - 2 }, (_, index) => `a-${index + 1}`),
      ],
      PAGE * 2,
    );

    expect(
      contiguousA2aReviewCursors(
        3,
        [refreshed, full("b")],
        [null, `a-${PAGE - 1}`],
      ),
    ).toEqual([null, `a-${PAGE - 2}`]);
  });

  it.each([
    ["is still loading", { ...full("a"), data: undefined }],
    ["failed", { ...full("a"), data: undefined, error: failure("RPC_ERROR") }],
    ["was refused", { ...full("a"), data: refusedList("not_admin") }],
    ["is short, ending the queue", okPage(["a-0"], 1)],
  ])("asks for no page after one that %s", (_name, first) => {
    expect(
      contiguousA2aReviewCursors(3, [first, full("b")], [null, "a-0"]),
    ).toEqual([null]);
  });

  it("asks for no more pages than were requested", () => {
    expect(contiguousA2aReviewCursors(1, [full("a")], [null])).toEqual([null]);
  });
});

describe("confirmedA2aReviewRowIds", () => {
  const first = okPage(["a", "b"], 4);
  const second = okPage(["c", "d"], 4);

  it("is the rows of the leading pages that are current, contiguous and answered ok", () => {
    expect([
      ...confirmedA2aReviewRowIds([first, second], [null, "b"], [null, "b"]),
    ]).toEqual(["a", "b", "c", "d"]);
  });

  it("stops at the first page assigned a cursor the list no longer names", () => {
    expect([
      ...confirmedA2aReviewRowIds(
        [first, second],
        [null, "stale"],
        [null, "b"],
      ),
    ]).toEqual(["a", "b"]);
  });

  it("stops at a page the list is still moving, past the end of the contiguous run", () => {
    expect([
      ...confirmedA2aReviewRowIds([first, second], [null, "b"], [null]),
    ]).toEqual(["a", "b"]);
  });

  it("stops at a page with no answer yet, or a refusal", () => {
    const unanswered: A2aReviewListPageState = {
      ...okPage([], 0),
      data: undefined,
    };
    const refused: A2aReviewListPageState = {
      ...okPage([], 0),
      data: refusedList("not_admin"),
    };

    expect([
      ...confirmedA2aReviewRowIds(
        [first, unanswered, second],
        [null, "b", "d"],
        [null, "b", "d"],
      ),
    ]).toEqual(["a", "b"]);
    expect([
      ...confirmedA2aReviewRowIds(
        [first, refused, second],
        [null, "b", "d"],
        [null, "b", "d"],
      ),
    ]).toEqual(["a", "b"]);
  });

  it("confirms nothing while the list is not contiguous", () => {
    expect(
      confirmedA2aReviewRowIds([first, second], [null, "b"], []).size,
    ).toBe(0);
    expect(
      confirmedA2aReviewRowIds([first, second], ["moved", "b"], [null, "b"])
        .size,
    ).toBe(0);
  });
});

describe("assignA2aReviewPages", () => {
  it("keeps the assignment of a page that keeps its cursor", () => {
    const previous = {
      pages: [
        { cursor: null, generation: 0 },
        { cursor: "x", generation: 3 },
      ],
      nextGeneration: 4,
    };

    expect(assignA2aReviewPages(previous, [null, "x"])).toEqual(previous);
  });

  it("gives every page that takes a new cursor a new generation, one that moved from another page included", () => {
    const previous = {
      pages: [
        { cursor: null, generation: 0 },
        { cursor: "x", generation: 1 },
        { cursor: "y", generation: 2 },
      ],
      nextGeneration: 3,
    };

    expect(assignA2aReviewPages(previous, [null, "y", "z"])).toEqual({
      pages: [
        { cursor: null, generation: 0 },
        { cursor: "y", generation: 3 },
        { cursor: "z", generation: 4 },
      ],
      nextGeneration: 5,
    });
  });

  it("never gives a generation twice, though a cursor comes back", () => {
    const first = assignA2aReviewPages(FIRST_A2A_REVIEW_PAGES, [null, "x"]);
    const moved = assignA2aReviewPages(first, [null, "y"]);
    const back = assignA2aReviewPages(moved, [null, "x"]);

    const generations = [first, moved, back].map(
      (assigned) => assigned.pages[1].generation,
    );
    expect(new Set(generations).size).toBe(3);
  });
});

describe("a2aReviewMethodsSupported", () => {
  it("is false when any method is absent, true when all are present, null while one is unknown", () => {
    expect(a2aReviewMethodsSupported([true, false, null])).toBe(false);
    expect(a2aReviewMethodsSupported([true, true, true])).toBe(true);
    expect(a2aReviewMethodsSupported([true, null, true])).toBeNull();
  });
});
