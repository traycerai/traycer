/**
 * The order the reader follows when the list is replaced under the reviewer.
 * Over a real `HostClient` and in-memory host
 * (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewListResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import {
  decideButton,
  held,
  installHost,
  manyRows,
  nextDecisionsSettled,
  openQueue,
  openRowButton,
  pollOnce,
  queue,
  readerBody,
  readerId,
  resetQueue,
  servedPage,
  setUpQueueTest,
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
