/**
 * The refusal that ends the queue while a decision is out. Over a real
 * `HostClient` and in-memory host (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  decideButton,
  held,
  installHost,
  manyRows,
  nextDecisionsSettled,
  openQueue,
  pollOnce,
  queue,
  rowIds,
  resetQueue,
  servedPage,
  setUpQueueTest,
  rowsOf,
  settle,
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

describe("a refusal while a decision is out", () => {
  const PAGE = 50;

  it("stops the second chunk and any read, ends in the refused state without rows or actions, when the current queue answers not_admin before the held first chunk lands", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(manyRows(101));
    installHost(queue);
    openQueue();
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-select-all"));
    await settle();
    const first = held<A2aReviewDecideResponse>();
    queue.decide = () => first.promise;
    fireEvent.click(decideButton("approve", 101));
    await settle();
    expect(queue.decided).toHaveLength(1);
    const request = queue.decided[0];
    const readsBefore = queue.read.length;

    queue.list = () => ({ status: "refused", reason: "not_admin" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
      first.release({
        status: "ok",
        environmentId: request.environmentId,
        results: request.reviewIds.map((reviewId) => ({
          reviewId,
          outcome: "approved",
        })),
      });
      await vi.advanceTimersByTimeAsync(100);
    });
    await settle();

    expect(queue.decided).toHaveLength(1);
    expect(queue.read).toHaveLength(readsBefore);
    expect(
      screen.getByText("You're not an admin of this environment."),
    ).toBeTruthy();
    expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
    // The refusal came first: the chunk is abandoned, and nothing is claimed of it.
    expect(screen.queryByTestId("a2a-review-queue-session-summary")).toBeNull();
  });

  it("keeps the first chunk's completed count when it lands before the refusal, and sends no second chunk", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(manyRows(101));
    installHost(queue);
    openQueue();
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-select-all"));
    await settle();
    const first = held<A2aReviewDecideResponse>();
    queue.decide = () => first.promise;
    fireEvent.click(decideButton("approve", 101));
    await settle();
    expect(queue.decided).toHaveLength(1);
    const request = queue.decided[0];
    const readsBefore = queue.read.length;

    queue.list = () => ({ status: "refused", reason: "not_admin" });
    await act(async () => {
      first.release({
        status: "ok",
        environmentId: request.environmentId,
        results: request.reviewIds.map((reviewId) => ({
          reviewId,
          outcome: "approved",
        })),
      });
      await vi.advanceTimersByTimeAsync(16_000);
    });
    await settle();

    expect(queue.decided).toHaveLength(1);
    expect(queue.read).toHaveLength(readsBefore);
    expect(
      screen.getByText("You're not an admin of this environment."),
    ).toBeTruthy();
    expect(
      screen.getByTestId("a2a-review-queue-session-summary").textContent,
    ).toBe("Before access ended: 100 approved.");
  });

  it("keeps only the counts confirmed before the refusal, and claims nothing of a decision that lands after it", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(rowsOf("A", "B", "C"));
    installHost(queue);
    openQueue();
    await settle();
    const confirmed = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await confirmed;
    // The decision buttons rest for a moment after a decision lands.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const late = held<A2aReviewDecideResponse>();
    queue.decide = () => late.promise;
    fireEvent.click(decideButton("approve", null));
    await settle();
    expect(queue.decided).toHaveLength(2);
    const request = queue.decided[1];

    queue.list = () => ({ status: "refused", reason: "not_admin" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
      late.release({
        status: "ok",
        environmentId: request.environmentId,
        results: [{ reviewId: "B", outcome: "approved" }],
      });
      await vi.advanceTimersByTimeAsync(100);
    });
    await settle();

    expect(
      screen.getByText("You're not an admin of this environment."),
    ).toBeTruthy();
    expect(
      screen.getByTestId("a2a-review-queue-session-summary").textContent,
    ).toBe("Before access ended: 1 approved.");
  });

  it("ignores a not_admin answer of a request the queue has since moved past", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    resetQueue(manyRows(PAGE * 2));
    const old = held<A2aReviewListResponse>();
    let firstOfPage2 = true;
    queue.list = (request) => {
      if (request.afterReviewId === "r-050" && firstOfPage2) {
        firstOfPage2 = false;
        return old.promise;
      }
      return servedPage(request);
    };
    installHost(queue);
    openQueue();
    await settle();
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    // A row of page 1 left: page 2 is now asked for after another row.
    queue.rows = queue.rows.filter((row) => row.reviewId !== "r-010");
    await pollOnce();
    await settle();

    act(() => {
      old.release({ status: "refused", reason: "not_admin" });
    });
    await settle();

    expect(
      screen.queryByText("You're not an admin of this environment."),
    ).toBeNull();
    expect(rowIds()).toHaveLength(PAGE - 1);
  });
});
