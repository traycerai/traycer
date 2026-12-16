/**
 * What the review desk holds while the queue is replaced under the reviewer
 * (the reader waits for the whole list before it picks the next message), and
 * where a comment goes when a decision leaves some of its messages to decide.
 * Over a real `HostClient` and in-memory host (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import {
  checkboxOf,
  decideButton,
  flush,
  held,
  installHost,
  manyRows,
  nextDecisionsSettled,
  openAtBoundaryAndPushPast,
  openDeskAndRead,
  openQueue,
  openRowButton,
  pollOnce,
  queue,
  readerBody,
  readerId,
  rowIds,
  resetQueue,
  servedPage,
  setUpQueueTest,
  rowsOf,
  settle,
  loading,
  tearDownQueueTest,
} from "./a2a-review-dialog-fixture";

vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./a2a-review-dialog-state");
  return { useHostClientForHostId: () => state.hostClient.current };
});

vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const state = await import("./a2a-review-dialog-state");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments: state.environments.current },
      isError: state.environmentListFailed.current,
    }),
  };
});

beforeEach(async () => {
  await setUpQueueTest();
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  tearDownQueueTest();
  vi.useRealTimers();
});

const note = (): HTMLTextAreaElement =>
  screen.getByTestId<HTMLTextAreaElement>("a2a-review-queue-comment");

describe("the order hold", () => {
  const PAGE = 50;

  it("shows the loader, reads nothing and hides Previous and Next while the next page is parked, then takes the first survivor after it", async () => {
    const base = manyRows(PAGE * 2);
    const { page2, readsBefore } = await openAtBoundaryAndPushPast(
      base.slice(50),
    );

    expect(loading()).not.toBeNull();
    expect(readerBody()).toBeNull();
    expect(queue.read).toHaveLength(readsBefore);
    expect(screen.queryByTestId("a2a-review-queue-prev")).toBeNull();
    expect(screen.queryByTestId("a2a-review-queue-next")).toBeNull();
    expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
    expect(readerId()).not.toBe("r-001");

    page2.release(
      servedPage({
        environmentId: queue.listed[0].environmentId,
        afterReviewId: "arrival-1",
        limit: PAGE,
      }),
    );
    await settle();

    expect(loading()).toBeNull();
    expect(readerId()).toBe("r-051");
  });

  it("opens a row clicked during the hold at once", async () => {
    const base = manyRows(PAGE * 2);
    await openAtBoundaryAndPushPast(base.slice(50));

    fireEvent.click(openRowButton("r-001"));
    await settle();

    expect(readerId()).toBe("r-001");
    expect(loading()).toBeNull();
    expect(readerBody()).not.toBeNull();
  });

  it("steps back to the predecessor only once the answer is whole, when nothing is left after it", async () => {
    const { page2, readsBefore } = await openAtBoundaryAndPushPast([]);

    expect(loading()).not.toBeNull();
    expect(queue.read).toHaveLength(readsBefore);

    page2.release({
      status: "ok",
      environmentId: queue.listed[0].environmentId,
      pendingCount: queue.rows.length,
      reviews: [],
    });
    await settle();

    expect(loading()).toBeNull();
    expect(readerId()).toBe("r-049");
  });
});

describe("a comment a decision leaves to retry", () => {
  const typeNote = (text: string): void => {
    fireEvent.change(note(), { target: { value: text } });
  };

  /** A and B picked, "batch" sent for both, X picked once A settled and B is left. */
  async function decideAAndBWithXPicked(ownDraftOfB: string | null) {
    await openDeskAndRead(rowsOf("A", "B", "X"));
    if (ownDraftOfB !== null) {
      fireEvent.click(checkboxOf("B"));
      await flush();
      typeNote("scratch");
      typeNote(ownDraftOfB);
    }
    fireEvent.click(checkboxOf("A"));
    if (ownDraftOfB === null) fireEvent.click(checkboxOf("B"));
    await flush();
    typeNote("batch");
    const answer = held<A2aReviewDecideResponse>();
    queue.decide = () => answer.promise;
    fireEvent.click(decideButton("approve", 2));
    await flush();
    const settled = nextDecisionsSettled(1);
    queue.rows = rowsOf("B", "X");
    act(() => {
      // B's reply is missing: it stays to decide.
      answer.release({
        status: "ok",
        environmentId: queue.decided[0].environmentId,
        results: [{ reviewId: "A", outcome: "approved" }],
      });
    });
    await settled;
    await flush();
    // Picks are locked while a decision is out: X joins once it has landed.
    fireEvent.click(checkboxOf("X"));
    await flush();
  }

  it("shows no comment for B and X together, and gives B the comment once X is unticked", async () => {
    await decideAAndBWithXPicked(null);

    expect(decideButton("approve", 2)).toBeTruthy();
    expect(note().value).toBe("");
    expect(screen.queryByDisplayValue("batch")).toBeNull();

    fireEvent.click(checkboxOf("X"));
    await flush();

    expect(note().value).toBe("batch");
  });

  it.each(["own note", ""])(
    "keeps B's own draft %j instead of the comment of the decision",
    async (own) => {
      await decideAAndBWithXPicked(own);
      fireEvent.click(checkboxOf("X"));
      await flush();

      expect(note().value).toBe(own);
    },
  );
});

describe("Load more and the arrivals it must not reveal", () => {
  const PAGE = 50;
  const arrivals = (): string | null =>
    screen.queryByTestId("a2a-review-queue-arrivals")?.textContent ?? null;
  const loadMore = async (): Promise<void> => {
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
  };

  async function openOnFakeClock(rows: A2aReviewSummary[]): Promise<void> {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(rows);
    installHost(queue);
    openQueue();
    await settle();
  }

  /** One new message, and one decided, in page 1: its last row stays the same. */
  const withArrival = (base: A2aReviewSummary[]): A2aReviewSummary[] => [
    reviewSummary("arrival", {}),
    ...base.filter((row) => row.reviewId !== "r-010"),
  ];

  it("shows only the loaded page's rows after Load more, the arrival still behind Show, and keeps the pick and its decision", async () => {
    const base = manyRows(PAGE * 2);
    await openOnFakeClock(base);
    fireEvent.click(checkboxOf("r-001"));
    queue.rows = withArrival(base);
    await pollOnce();
    await settle();
    expect(arrivals()).toBe("1 new message · Show");

    await loadMore();

    expect(arrivals()).toBe("1 new message · Show");
    expect(rowIds()).toEqual(
      base.filter((row) => row.reviewId !== "r-010").map((row) => row.reviewId),
    );
    expect(checkboxOf("r-001").getAttribute("aria-checked")).toBe("true");
    expect(decideButton("approve", 1)).toBeTruthy();
  });

  it("does not reveal an arrival that came while the page was loading", async () => {
    const base = manyRows(PAGE * 2);
    await openOnFakeClock(base);
    const page2 = held<A2aReviewListResponse>();
    queue.list = (request) =>
      request.afterReviewId === "r-050" ? page2.promise : servedPage(request);
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    queue.rows = withArrival(base);
    await pollOnce();
    await settle();

    queue.list = null;
    page2.release(
      servedPage({
        environmentId: queue.listed[0].environmentId,
        afterReviewId: "r-050",
        limit: PAGE,
      }),
    );
    await settle();

    expect(arrivals()).toBe("1 new message · Show");
    expect(rowIds()).not.toContain("arrival");
  });

  it("does not reveal a later arrival, or the rows the failed page brings later, after Load more failed", async () => {
    const base = manyRows(PAGE * 2);
    await openOnFakeClock(base);
    queue.list = (request) => {
      if (request.afterReviewId === "r-050") throw new Error("host failed");
      return servedPage(request);
    };
    await loadMore();
    queue.list = null;
    queue.rows = withArrival(base);
    await pollOnce();
    await settle();
    // The failed page was earmarked for the reviewer's press, not for what
    // followed: its rows and the arrival wait behind Show together.
    expect(arrivals()).toBe("51 new messages · Show");
    expect(rowIds()).toEqual(
      base
        .slice(0, PAGE)
        .filter((row) => row.reviewId !== "r-010")
        .map((row) => row.reviewId),
    );
  });

  it("marks nothing seen when the loaded page lands in the render of a page-1 refresh that moved the boundary", async () => {
    const base = manyRows(PAGE * 2);
    await openOnFakeClock(base);
    const page1 = held<A2aReviewListResponse>();
    const page2 = held<A2aReviewListResponse>();
    queue.list = (request) => {
      if (request.afterReviewId === "r-050") return page2.promise;
      if (request.afterReviewId === null && queue.listed.length > 1) {
        return page1.promise;
      }
      return servedPage(request);
    };
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    await pollOnce();
    await settle();

    const moved = [
      ...base.slice(0, 39),
      reviewSummary("r-040a", {}),
      ...base.slice(39),
    ];
    queue.rows = moved;
    const environmentId = queue.listed[0].environmentId;
    await act(async () => {
      page1.release({
        status: "ok",
        environmentId,
        pendingCount: moved.length,
        reviews: moved.slice(0, PAGE),
      });
      page2.release({
        status: "ok",
        environmentId,
        pendingCount: moved.length,
        reviews: base.slice(PAGE, PAGE * 2),
      });
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(rowIds()).toEqual(base.slice(0, PAGE).map((row) => row.reviewId));
    expect(arrivals()).not.toBeNull();
  });
});

describe("the order the reader follows", () => {
  const PAGE = 50;

  /**
   * 100 rows over two pages, the reader on `r-040`; then the queue is
   * replaced by `rows`, whose page 1 ends on a row no page 2 was asked for,
   * so that request is parked and the answer is not whole.
   */
  async function replaceMidway(rows: A2aReviewSummary[]): Promise<void> {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(manyRows(PAGE * 2));
    const page2 = held<A2aReviewListResponse>();
    let parkedCursor: string | null = null;
    queue.list = (request) =>
      request.afterReviewId !== null && request.afterReviewId === parkedCursor
        ? page2.promise
        : servedPage(request);
    installHost(queue);
    openQueue();
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(openRowButton("r-040"));
    await settle();
    expect(readerId()).toBe("r-040");

    queue.rows = rows;
    parkedCursor = rows[PAGE - 1].reviewId;
    await pollOnce();
    await settle();
  }

  const swapped = (): A2aReviewSummary[] => {
    const base = manyRows(PAGE * 2);
    return [
      reviewSummary("a-1", {}),
      reviewSummary("a-2", {}),
      ...base.slice(0, 40),
      base[41],
      base[40],
      ...base.slice(42),
    ];
  };

  it("advances by the last whole order once a settle follows an answer that was not whole and ordered differently", async () => {
    await replaceMidway(swapped());
    expect(readerId()).toBe("r-040");
    expect(loading()).toBeNull();

    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await settled;
    await settle();

    // The whole order had r-041 after r-040; the partial answer put r-042 there.
    expect(readerId()).toBe("r-041");
  });

  it("holds a message that merely went missing even though a later row is listed, and shows the loader", async () => {
    const withoutIt = swapped().filter((row) => row.reviewId !== "r-040");
    await replaceMidway(withoutIt);

    expect(loading()).not.toBeNull();
    expect(readerBody()).toBeNull();
  });
});

describe("a one-item selection's own draft", () => {
  const typeNote = (text: string): void => {
    fireEvent.change(note(), { target: { value: text } });
  };
  const rest = async (): Promise<void> => {
    // The decision buttons rest for a moment after a decision lands.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
  };
  const decideLeavingB = async (count: number, settled: string[]) => {
    const done = nextDecisionsSettled(1);
    queue.decide = (request) => ({
      status: "ok",
      environmentId: request.environmentId,
      results: settled.map((reviewId) => ({ reviewId, outcome: "approved" })),
    });
    fireEvent.click(decideButton("approve", count));
    await done;
    await flush();
    await rest();
  };

  /** B, then B and C, where C settles and B is left, B's emptied or untouched. */
  async function retryBThenBWithC(emptiedFirst: boolean) {
    await openDeskAndRead(rowsOf("B", "C"));
    // B read alone: its single-message draft.
    typeNote("single");
    fireEvent.click(checkboxOf("B"));
    await flush();
    if (emptiedFirst) {
      typeNote("scratch");
      typeNote("");
      await decideLeavingB(1, []);
      const arm = screen.queryByTestId("a2a-review-queue-arm");
      if (arm !== null) fireEvent.click(arm);
      await flush();
    }
    fireEvent.click(checkboxOf("C"));
    await flush();
    typeNote("batch");
    await decideLeavingB(2, ["C"]);
    queue.rows = rowsOf("B");
  }

  it("stays empty for B after B+C is decided with a comment, and B's single-message draft is untouched", async () => {
    await retryBThenBWithC(true);

    expect(decideButton("approve", 1)).toBeTruthy();
    expect(note().value).toBe("");

    fireEvent.click(checkboxOf("B"));
    await flush();
    expect(note().value).toBe("single");
  });

  it("gives B the comment when B's one-item selection was never drafted", async () => {
    await retryBThenBWithC(false);

    expect(decideButton("approve", 1)).toBeTruthy();
    expect(note().value).toBe("batch");
  });
});
