/**
 * What the review desk holds while the queue is replaced under the reviewer:
 * the reader waits for the whole list before it picks the next message. Over a
 * real `HostClient` and in-memory host (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  manyRows,
  openAtBoundaryAndPushPast,
  openRowButton,
  queue,
  readerBody,
  readerId,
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
