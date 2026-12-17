/**
 * The handover to the next message that waits for a confirmed one, the list
 * while it holds, and an explicit selection while the reader holds. Over a
 * real `HostClient` and in-memory host (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import {
  checkboxOf,
  dialogText,
  decideButton,
  held,
  openAtBoundaryAndPushPast,
  installHost,
  manyRows,
  narrow,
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

describe.each([
  ["wide", false],
  ["narrow", true],
])(
  "an explicit selection while the reader holds, on a %s window",
  (_name, isNarrow) => {
    const position = (): string | null =>
      screen.getByTestId("a2a-review-queue-position").textContent;

    /** B (`r-050`) held, its replacement page parked; X (`r-001`) is ready to pick. */
    async function holdAndPickX() {
      narrow.current = isNarrow;
      const held = await openAtBoundaryAndPushPast(manyRows(100).slice(50));
      expect(loading()).not.toBeNull();
      if (isNarrow) {
        fireEvent.click(screen.getByTestId("a2a-review-queue-back"));
        await settle();
      }
      fireEvent.click(checkboxOf("r-001"));
      await settle();
      if (isNarrow) {
        fireEvent.click(screen.getByTestId("a2a-review-queue-review-selected"));
        await settle();
      }
      return held;
    }

    it("shows the selection instead of the loader, and decides exactly what is picked", async () => {
      const { readsBefore } = await holdAndPickX();

      expect(loading()).toBeNull();
      const panel = screen.getByTestId("a2a-review-queue-selection");
      expect(
        within(panel).getAllByTestId("a2a-review-queue-selection-expand"),
      ).toHaveLength(1);
      expect(
        within(panel).getAllByTestId("a2a-review-queue-selection-remove"),
      ).toHaveLength(1);
      expect(
        screen.getByTestId("a2a-review-queue-selection-hint"),
      ).toBeTruthy();
      expect(screen.getByTestId("a2a-review-queue-comment")).toBeTruthy();
      expect(decideButton("reject", 1)).toBeTruthy();
      expect(position()).toBe("1 selected");
      expect(queue.read).toHaveLength(readsBefore);

      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", 1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      await settled;
      expect(queue.decided.map((request) => request.reviewIds)).toEqual([
        ["r-001"],
      ]);
    });

    it("returns to the hold when the selection is cleared while the list is incomplete, and to reading once it is whole", async () => {
      const { page2, readsBefore } = await holdAndPickX();

      fireEvent.click(
        screen.getAllByTestId("a2a-review-queue-clear-selection")[0],
      );
      await settle();
      if (isNarrow) {
        expect(screen.queryByTestId("a2a-review-queue-selection")).toBeNull();
      }
      expect(loading()).not.toBeNull();
      expect(readerBody()).toBeNull();
      expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
      expect(dialogText()).not.toContain("Nothing waiting");
      expect(queue.read).toHaveLength(readsBefore);
      expect(queue.read.every((r) => !r.reviewIds.includes("arrival-1"))).toBe(
        true,
      );

      page2.release(
        servedPage({
          environmentId: queue.listed[0].environmentId,
          afterReviewId: "arrival-1",
          limit: 50,
        }),
      );
      await settle();

      expect(loading()).toBeNull();
      expect(readerId()).toBe("r-051");
      expect(readerBody()).not.toBeNull();
    });
  },
);
