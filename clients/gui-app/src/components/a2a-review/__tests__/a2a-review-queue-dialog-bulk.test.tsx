/**
 * The dialog cases that load several pages of rows: a decision across more
 * than 100 messages (each case loads 205 rows, more than two decide calls
 * take, to prove a decision split across calls), and a page whose cursor moves
 * as rows arrive. The call rules themselves are covered in
 * `a2a-review-selection.test.ts`.
 */
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { A2A_REVIEW_QUEUE_PAGE_LIMIT } from "@/lib/a2a-review/a2a-review-rows";
import {
  approvedFor,
  cachedQueueAnswers,
  checkboxOf,
  decideButton,
  isDisabled,
  flush,
  closeQueue,
  dialogText,
  held,
  installHost,
  loadRows,
  nextAnswer,
  nextDecisionsSettled,
  receiptText,
  manyRows,
  openQueue,
  openRow,
  pressLoadMore,
  pollOnce,
  refreshListPages,
  queue,
  resetQueue,
  rowCount,
  rowElement,
  rowIds,
  selectAllShown,
  signInAs,
  servedPage,
  setUpQueueTest,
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
    }),
  };
});

beforeEach(async () => {
  await setUpQueueTest();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  focusManager.setFocused(undefined);
  tearDownQueueTest();
});

describe("deciding more than 100 messages", () => {
  /**
   * `total` rows loaded and all selected. 101 rows are two calls (100 and 1),
   * the fewest that cross the batch; 201 and 202 are three, the fewest where a
   * case needs a third call to exist.
   */
  async function selectEverything(total: number): Promise<string[]> {
    const ids = manyRows(total).map((row) => row.reviewId);
    resetQueue(manyRows(total));
    installHost(queue);
    const firstPage = nextAnswer("a2aReview.list", null);
    openQueue();
    await firstPage;
    await flush();
    expect(rowCount()).toBe(A2A_REVIEW_QUEUE_PAGE_LIMIT);
    await loadRows(total);
    selectAllShown();
    await flush();
    decideButton("approve", total);
    return ids;
  }

  const failSecondCall = (): void => {
    let calls = 0;
    queue.decide = (request) => {
      calls += 1;
      if (calls === 2) throw new Error("socket hang up");
      return approvedFor(request);
    };
  };

  const present = (testId: string): boolean =>
    document.querySelector(`[data-testid="${testId}"]`) !== null;

  /** The ids whose rows in the list carry the mark (the selection panel carries it too). */
  const markedRows = (mark: "unconfirmed" | "unsent"): string[] =>
    [
      ...document.querySelectorAll(
        `[data-testid="a2a-review-queue-row"] [data-testid="a2a-review-queue-row-${mark}"]`,
      ),
    ].map(
      (badge) =>
        badge
          .closest('[data-testid="a2a-review-queue-row"]')
          ?.getAttribute("data-review-id") ?? "",
    );

  it("keeps the first call's results when the second call throws, and a retry sends only the 101 it left", async () => {
    const ids = await selectEverything(201);
    fireEvent.change(screen.getByTestId("a2a-review-queue-comment"), {
      target: { value: "my note" },
    });
    vi.useFakeTimers();
    failSecondCall();
    const run = nextDecisionsSettled(2);
    fireEvent.click(decideButton("approve", 201));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      await run;
    });

    expect(queue.decided).toHaveLength(2);
    expect(receiptText()).toBe(
      "100 messages · Approved and queued for delivery · 100 not confirmed · 1 not sent",
    );
    expect(markedRows("unconfirmed")).toEqual(ids.slice(100, 200));
    expect(markedRows("unsent")).toEqual(ids.slice(200));
    // The first call's rows are settled and gone; what is left is selected,
    // and keeps the comment.
    expect(rowCount()).toBe(101);
    expect(decideButton("approve", 101)).toBeTruthy();
    expect(
      screen.getByTestId<HTMLTextAreaElement>("a2a-review-queue-comment").value,
    ).toBe("my note");

    // The decision buttons rest for a moment after a decision lands.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    vi.useRealTimers();
    queue.decide = approvedFor;
    // The selection shrank under the reviewer: the decision waits for Continue.
    expect(isDisabled(decideButton("approve", 101))).toBe(true);
    fireEvent.click(screen.getByTestId("a2a-review-queue-arm"));
    await flush();
    const retry = nextDecisionsSettled(2);
    fireEvent.click(decideButton("approve", 101));
    await retry;
    await flush();

    expect(queue.decided).toHaveLength(4);
    expect(queue.decided.slice(2).map((r) => r.reviewIds.length)).toEqual([
      100, 1,
    ]);
    expect(queue.decided.slice(2).flatMap((r) => r.reviewIds)).toEqual(
      ids.slice(100),
    );
  });

  it("never selects again a submitted row a refresh dropped while the second call was held, though its row returned and the call failed", async () => {
    await selectEverything(202);
    const second = Promise.withResolvers<A2aReviewDecideResponse>();
    const secondSent = Promise.withResolvers<void>();
    let calls = 0;
    queue.decide = (request) => {
      calls += 1;
      if (calls !== 2) return approvedFor(request);
      secondSent.resolve();
      return second.promise;
    };
    fireEvent.click(decideButton("approve", 202));
    await secondSent.promise;

    // A row of the last page leaves the queue, then comes back, while the second call is held.
    const dropped = queue.rows.find((row) => row.reviewId === "r-202");
    if (dropped === undefined) throw new Error("expected r-202");
    const everyRow = queue.rows;
    queue.rows = everyRow.filter((row) => row !== dropped);
    await refreshListPages();
    await flush();
    expect(rowElement("r-202")).toBeNull();
    queue.rows = everyRow;
    await refreshListPages();
    await flush();
    expect(rowElement("r-202")).not.toBeNull();
    const failed = nextDecisionsSettled(1);
    second.reject(new Error("socket hang up"));
    await failed;
    await flush();

    expect(present("a2a-review-queue-row-unsent")).toBe(true);
    expect(checkboxOf("r-202").getAttribute("aria-checked")).toBe("false");
    expect(checkboxOf("r-120").getAttribute("aria-checked")).toBe("true");
    expect(checkboxOf("r-201").getAttribute("aria-checked")).toBe("true");
    // The 100 rows of the failed call, and the one never sent that stayed selected.
    decideButton("approve", 101);
  });

  it("never sends a chunk not yet sent once the sign-in moves, and the held first call lands for nothing", async () => {
    await selectEverything(101);
    const first = held<A2aReviewDecideResponse>();
    const firstSent = Promise.withResolvers<void>();
    queue.decide = () => {
      firstSent.resolve();
      return first.promise;
    };
    fireEvent.click(decideButton("approve", 101));
    await firstSent.promise;

    // Armed first: the call in flight may be abandoned the moment the queue ends.
    const settled = nextDecisionsSettled(1);
    await act(async () => {
      await signInAs("viewer-B", "family-b", "1");
    });
    expect(screen.queryByTestId("a2a-review-queue-dialog")).toBeNull();
    await act(async () => {
      first.release(approvedFor(queue.decided[0]));
      await settled;
    });

    expect(queue.decided).toHaveLength(1);
  });

  it("keeps a lost reply in Decided once its row leaves the queue, and shows the rows still there their mark", async () => {
    await selectEverything(202);
    failSecondCall();
    const run = nextDecisionsSettled(2);
    fireEvent.click(decideButton("approve", 202));
    await run;
    await flush();
    expect(present("a2a-review-queue-row-unsent")).toBe(true);
    const gone = ["r-105", "r-106", "r-107", "r-202"];

    // The server decided some of them: their rows leave the queue.
    queue.rows = queue.rows.filter((row) => !gone.includes(row.reviewId));
    await refreshListPages();
    await flush();
    expect(rowIds().some((id) => gone.includes(id))).toBe(false);
    expect(markedRows("unconfirmed")).toHaveLength(97);
    expect(markedRows("unsent")).toEqual(["r-201"]);

    fireEvent.click(screen.getByTestId("a2a-review-queue-tab-decided"));
    await flush();
    const entries = [
      ...document.querySelectorAll(
        '[data-testid="a2a-review-queue-decided-entry"]',
      ),
    ];
    const byId = new Map(
      entries.map((entry) => [
        entry.getAttribute("data-review-id") ?? "",
        entry,
      ]),
    );
    // One entry for each message the run named, once, and the gone ones have
    // no Try again.
    expect(byId.size).toBe(entries.length);
    expect(entries).toHaveLength(202);
    for (const id of gone) {
      expect(byId.get(id)?.getAttribute("data-mark")).not.toBeNull();
      expect(
        byId
          .get(id)
          ?.querySelector('[data-testid="a2a-review-queue-decided-retry"]'),
      ).toBeNull();
    }
  });

  it("ends in the refused state alone when the second call is refused: no third call, and nothing of the queue is left", async () => {
    queue.bodies = { "r-001": "SECRET-BODY" };
    await selectEverything(201);
    queue.bodies = { "r-001": "SECRET-BODY" };
    fireEvent.change(screen.getByTestId("a2a-review-queue-comment"), {
      target: { value: "my note" },
    });
    let calls = 0;
    queue.decide = (request) => {
      calls += 1;
      return calls === 2
        ? { status: "refused", reason: "not_admin" }
        : approvedFor(request);
    };

    const run = nextDecisionsSettled(2);
    fireEvent.click(decideButton("approve", 201));
    await run;
    await flush();

    expect(
      screen.getByTestId("a2a-review-queue-session-summary").textContent,
    ).toBe("Before access ended: 100 approved.");
    expect(queue.decided).toHaveLength(2);
    expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    expect(screen.queryByTestId("a2a-review-queue-receipt")).toBeNull();
    expect(screen.queryByTestId("a2a-review-queue-comment")).toBeNull();
    expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
    expect(dialogText()).toContain("You're not an admin of this environment.");
    expect(dialogText()).not.toMatch(
      /SECRET-BODY|my note|r-\d{3}|user-r-|agent-r-|task-r-|bot-r-|env_sender/,
    );
    expect(cachedQueueAnswers()).toEqual([]);
  });

  it("sends nothing more once the dialog closes while the second call is out", async () => {
    await selectEverything(201);
    const second = held<A2aReviewDecideResponse>();
    const secondSent = Promise.withResolvers<void>();
    let calls = 0;
    queue.decide = (request) => {
      calls += 1;
      if (calls !== 2) return approvedFor(request);
      secondSent.resolve();
      return second.promise;
    };
    fireEvent.click(decideButton("approve", 201));
    await secondSent.promise;

    const settled = nextDecisionsSettled(1);
    closeQueue();
    await act(async () => {
      second.release(approvedFor(queue.decided[1]));
      await settled;
    });

    expect(queue.decided).toHaveLength(2);
  });
});

describe("a page that takes a cursor back", () => {
  const PAGE = A2A_REVIEW_QUEUE_PAGE_LIMIT;
  /** The cursor page 2 starts at while no arrival sorts before page 1's end. */
  const X = "r-050";
  const arrival = reviewSummary("r-040a", {});
  const late = reviewSummary("r-075a", {});

  /** Two loaded pages of a queue holding `late`, with `r-075a` selected. */
  async function openTwoPagesWithLateRowSelected() {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const base = manyRows(PAGE * 2);
    const withLate = [...base.slice(0, 74), late, ...base.slice(74)];
    resetQueue(base);
    const requests: Array<string | null> = [];
    const heldX = held<A2aReviewListResponse>();
    let xRequests = 0;
    queue.list = (request) => {
      requests.push(request.afterReviewId);
      if (request.afterReviewId === X) {
        xRequests += 1;
        if (xRequests === 2) return heldX.promise;
      }
      return servedPage(request);
    };
    installHost(queue);
    openQueue();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    pressLoadMore();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // Page 1 now ends on r-049: page 2 takes that cursor and sees `late`.
    queue.rows = [...withLate.slice(0, 39), arrival, ...withLate.slice(39)];
    await pollOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // The two new rows wait behind "Show".
    fireEvent.click(screen.getByTestId("a2a-review-queue-arrivals"));
    fireEvent.click(checkboxOf("r-075a"));
    expect(decideButton("approve", 1)).toBeTruthy();
    return { requests, heldX, withLate };
  }

  it("fetches the page again for the returning cursor, and prunes nothing from the stale answer while it is held", async () => {
    const { requests, heldX, withLate } =
      await openTwoPagesWithLateRowSelected();
    const before = requests.filter((cursor) => cursor === X).length;

    // The arrival is decided: page 1 ends on r-050 again, within the cache's staleTime.
    queue.rows = withLate;
    await pollOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(requests.filter((cursor) => cursor === X).length).toBe(before + 1);
    // The cached answer for that cursor lacks `late`; it is not read as the queue.
    expect(rowIds()).not.toContain("r-075a");

    act(() => {
      heldX.release(
        servedPage({
          environmentId: REVIEW_ENVIRONMENT_ID,
          afterReviewId: X,
          limit: PAGE,
        }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(rowIds()).toContain("r-075a");
    expect(checkboxOf("r-075a").getAttribute("aria-checked")).toBe("true");
    expect(decideButton("approve", 1)).toBeTruthy();
  });

  it("does not count an answer that was in flight when the page took another cursor", async () => {
    const { heldX, withLate } = await openTwoPagesWithLateRowSelected();
    queue.rows = withLate;
    await pollOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // The page moves on to r-049 again while its request for r-050 is out.
    queue.rows = [...withLate.slice(0, 39), arrival, ...withLate.slice(39)];
    await pollOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    act(() => {
      heldX.release({
        status: "ok",
        environmentId: REVIEW_ENVIRONMENT_ID,
        pendingCount: 1,
        reviews: [reviewSummary("answer-for-the-old-cursor", {})],
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(dialogText()).not.toContain("answer-for-the-old-cursor");
    expect(rowIds()).toContain("r-075a");
  });
});

describe("a refresh that moves the page boundary", () => {
  it("keeps every pending row reachable, asks the next page after the refreshed page's last row, and leaves the new arrival unselected", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const PAGE = A2A_REVIEW_QUEUE_PAGE_LIMIT;
    resetQueue(manyRows(PAGE * 2));
    installHost(queue);
    openQueue();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    pressLoadMore();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(rowIds()).toHaveLength(PAGE * 2);
    fireEvent.click(checkboxOf("r-001"));

    // A delayed insert sorts before page 1's last row.
    const arrival = reviewSummary("r-040a", {});
    queue.rows = [...queue.rows.slice(0, 39), arrival, ...queue.rows.slice(39)];
    await pollOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    // The arrival waits behind "Show"; every other pending row stays reachable.
    expect(rowIds()).toEqual(
      queue.rows
        .slice(0, PAGE * 2)
        .map((row) => row.reviewId)
        .filter((id) => id !== arrival.reviewId),
    );
    expect(rowIds()).toContain("r-050");
    expect(queue.listed.at(-1)).toMatchObject({ afterReviewId: "r-049" });
    expect(screen.getByTestId("a2a-review-queue-arrivals").textContent).toBe(
      "1 new message · Show",
    );
    fireEvent.click(screen.getByTestId("a2a-review-queue-arrivals"));
    expect(checkboxOf("r-040a").getAttribute("aria-checked")).toBe("false");
    expect(checkboxOf("r-001").getAttribute("aria-checked")).toBe("true");
  });
});

describe("a page's assignment of a cursor", () => {
  const PAGE = A2A_REVIEW_QUEUE_PAGE_LIMIT;
  const settle = async (): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  };

  it("sends a cursor another page took in a request of its own, and drops the held first read of the old assignment", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const base = manyRows(150);
    resetQueue(base);
    const requests: Array<string | null> = [];
    const thirdPage = held<A2aReviewListResponse>();
    let holding = true;
    queue.list = (request) => {
      requests.push(request.afterReviewId);
      if (request.afterReviewId === "r-100" && holding) {
        holding = false;
        return thirdPage.promise;
      }
      return servedPage(request);
    };
    installHost(queue);
    openQueue();
    await settle();
    pressLoadMore();
    await settle();
    pressLoadMore();
    await settle();
    expect(requests.filter((cursor) => cursor === "r-100")).toHaveLength(1);

    // The oldest 50 are decided: page 2 now starts where page 3's held read does.
    queue.rows = base.slice(PAGE);
    await pollOnce();
    await settle();

    expect(requests.filter((cursor) => cursor === "r-100")).toHaveLength(2);
    // Page 2's rows were never seen: they wait behind "Show".
    expect(screen.getByTestId("a2a-review-queue-arrivals").textContent).toBe(
      "50 new messages · Show",
    );
    fireEvent.click(screen.getByTestId("a2a-review-queue-arrivals"));
    expect(rowIds()).toEqual(base.slice(PAGE).map((row) => row.reviewId));
    fireEvent.click(checkboxOf("r-120"));
    act(() => {
      thirdPage.release({
        status: "ok",
        environmentId: REVIEW_ENVIRONMENT_ID,
        pendingCount: 1,
        reviews: [reviewSummary("late-third-page-row", {})],
      });
    });
    await settle();

    expect(dialogText()).not.toContain("late-third-page-row");
    expect(rowIds()).toEqual(base.slice(PAGE).map((row) => row.reviewId));
    expect(checkboxOf("r-120").getAttribute("aria-checked")).toBe("true");
    expect(decideButton("approve", 1)).toBeTruthy();
  });

  describe("on two pages whose cursor moves out and back", () => {
    const arrival = reviewSummary("r-040a", {});

    async function openTwoPages(secondXRequest: "fails" | "answers") {
      vi.useFakeTimers();
      focusManager.setFocused(true);
      const base = manyRows(PAGE * 2);
      resetQueue(base);
      let xRequests = 0;
      queue.list = (request) => {
        if (request.afterReviewId === "r-050") {
          xRequests += 1;
          if (xRequests === 2 && secondXRequest === "fails") {
            throw new Error("host failed");
          }
        }
        return servedPage(request);
      };
      installHost(queue);
      openQueue();
      await settle();
      pressLoadMore();
      await settle();
      return base;
    }

    it("shows no row, and starts no read, for a returning cursor whose first fetch fails", async () => {
      const base = await openTwoPages("fails");
      openRow("r-060");
      await settle();
      expect(queue.read.length).toBeGreaterThan(0);

      // The cursor moves to r-049, where the page answers and its row is read.
      queue.rows = [...base.slice(0, 39), arrival, ...base.slice(39)];
      await pollOnce();
      await settle();
      const readsBefore = queue.read.length;
      expect(rowIds()).toContain("r-060");
      // Then it moves back to r-050, whose first fetch fails.
      queue.rows = base;
      await pollOnce();
      await settle();

      expect(rowIds()).toEqual(base.slice(0, PAGE).map((row) => row.reviewId));
      expect(queue.read).toHaveLength(readsBefore);
    });

    it("keeps the rows of its own earlier answer when a later refresh of the page fails", async () => {
      const base = await openTwoPages("answers");
      queue.list = (request) => {
        if (request.afterReviewId === "r-050") throw new Error("host failed");
        return servedPage(request);
      };

      await pollOnce();
      await settle();

      expect(screen.getByText("Couldn't refresh the queue.")).toBeTruthy();
      expect(rowIds()).toEqual(base.map((row) => row.reviewId));
    });
  });
});
