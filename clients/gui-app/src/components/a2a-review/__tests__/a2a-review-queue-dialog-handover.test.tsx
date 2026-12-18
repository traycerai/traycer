/**
 * The handover to the next message that waits for a confirmed one, and the
 * list while it holds. Over a real `HostClient` and in-memory host
 * (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import {
  dialogText,
  decideButton,
  held,
  installHost,
  manyRows,
  openQueue,
  openRowButton,
  pollOnce,
  queue,
  readerBody,
  readerId,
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

vi.mock("@/hooks/ui/use-narrow-window", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/ui/use-narrow-window")>();
  const state = await import("./a2a-review-dialog-state");
  return { ...actual, useIsNarrowWindow: () => state.narrow.current };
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

describe("a handover that waits for a confirmed message", () => {
  const PAGE = 50;

  it("holds, and shows neither Nothing waiting nor Queue clear, while the next message is only on a superseded page, then takes it once confirmed", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const base = manyRows(PAGE * 2);
    resetQueue(base);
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
    fireEvent.click(openRowButton("r-050"));
    await settle();
    expect(readerId()).toBe("r-050");

    // r-050 is decided, its answer still out, while page 1 is replaced and
    // the old page 2 (r-051, r-052) is the only place the rest is listed.
    const answer = held<A2aReviewDecideResponse>();
    queue.decide = () => answer.promise;
    fireEvent.click(decideButton("approve", null));
    await settle();
    queue.rows = [
      ...base.slice(0, 49),
      reviewSummary("arrival-1", {}),
      reviewSummary("arrival-2", {}),
      ...base.slice(50),
    ].filter((row) => row.reviewId !== "r-050");
    parkedCursor = "arrival-1";
    await pollOnce();
    await settle();
    const request = queue.decided[0];
    const readsBefore = queue.read.length;
    act(() => {
      answer.release({
        status: "ok",
        environmentId: request.environmentId,
        results: [{ reviewId: "r-050", outcome: "approved" }],
      });
    });
    await settle();

    expect(loading()).not.toBeNull();
    expect(readerBody()).toBeNull();
    expect(dialogText()).not.toContain("Nothing waiting");
    expect(dialogText()).not.toContain("Queue clear");
    expect(readerId()).not.toBe("r-052");
    expect(queue.read).toHaveLength(readsBefore);

    page2.release(
      servedPage({
        environmentId: request.environmentId,
        afterReviewId: "arrival-1",
        limit: PAGE,
      }),
    );
    await settle();

    expect(loading()).toBeNull();
    expect(readerId()).toBe("r-051");
  });
});

describe("the list while it holds", () => {
  it("says it is holding, and neither Nothing waiting nor Queue clear, when the only listed message settles while the refreshed page is still loading", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(rowsOf("A"));
    const refreshed = held<A2aReviewListResponse>();
    let parking = false;
    queue.list = (request) =>
      parking ? refreshed.promise : servedPage(request);
    installHost(queue);
    openQueue();
    await settle();
    const answer = held<A2aReviewDecideResponse>();
    queue.decide = () => answer.promise;
    fireEvent.click(decideButton("approve", null));
    await settle();
    const request = queue.decided[0];

    parking = true;
    await pollOnce();
    await settle();
    act(() => {
      answer.release({
        status: "ok",
        environmentId: request.environmentId,
        results: [{ reviewId: "A", outcome: "approved" }],
      });
    });
    await settle();

    expect(screen.getByTestId("a2a-review-queue-list-holding")).toBeTruthy();
    expect(loading()).not.toBeNull();
    expect(dialogText()).not.toContain("Nothing waiting");
    expect(dialogText()).not.toContain("Queue clear");

    refreshed.release({
      status: "ok",
      environmentId: request.environmentId,
      pendingCount: 0,
      reviews: [],
    });
    await settle();
    expect(screen.queryByTestId("a2a-review-queue-list-holding")).toBeNull();
    expect(dialogText()).toContain("Nothing waiting");
  });
});
