/**
 * An explicit selection while the reader holds, on a wide window and a narrow
 * one. Over a real `HostClient` and in-memory host
 * (`a2a-review-dialog-fixture.ts`).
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
import {
  checkboxOf,
  dialogText,
  decideButton,
  openAtBoundaryAndPushPast,
  manyRows,
  narrow,
  nextDecisionsSettled,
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
