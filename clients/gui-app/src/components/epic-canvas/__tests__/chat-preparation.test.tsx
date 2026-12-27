import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DelayedRoutePendingScreen,
  ROUTE_PENDING_MS,
} from "@/components/loading/route-pending-screen";
import { TabBodySelectedContext } from "../canvas/tab-body-selected-context";
import { ChatPreparation } from "../first-chat-wait";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const preparing = <ChatPreparation loaded copy={false} />;

it("cancels a brief wait, even after a route showed its own spinner", () => {
  const { rerender } = render(<DelayedRoutePendingScreen />);
  advance(ROUTE_PENDING_MS);
  expect(screen.getByTestId("route-pending-screen")).toBeTruthy();
  rerender(preparing);
  expect(screen.queryByTestId("route-pending-screen")).toBeNull();
  advance(ROUTE_PENDING_MS - 1);
  expect(screen.getByRole("status").childElementCount).toBe(0);
  rerender(<p>Ready</p>);
  advance(ROUTE_PENDING_MS);
  expect(screen.queryByRole("status")).toBeNull();
});

it("shows a long wait and releases it immediately even one millisecond past the delay", () => {
  const { rerender } = render(preparing);
  advance(ROUTE_PENDING_MS - 1);
  expect(screen.getByRole("status").childElementCount).toBe(0);
  advance(1);
  expect(screen.getByText("Loading conversation…")).toBeTruthy();
  advance(1);
  rerender(<p>Ready</p>);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Ready")).toBeTruthy();
});

it("counts only uninterrupted time on screen", () => {
  function tile(selected: boolean) {
    return (
      <TabBodySelectedContext value={selected}>
        {preparing}
      </TabBodySelectedContext>
    );
  }
  const { rerender } = render(tile(false));
  advance(ROUTE_PENDING_MS * 2);
  rerender(tile(true));
  advance(ROUTE_PENDING_MS - 1);
  expect(screen.getByRole("status").childElementCount).toBe(0);
  rerender(tile(false));
  advance(ROUTE_PENDING_MS);
  rerender(tile(true));
  advance(ROUTE_PENDING_MS - 1);
  expect(screen.getByRole("status").childElementCount).toBe(0);
  advance(1);
  expect(screen.getByText("Loading conversation…")).toBeTruthy();
});

it("continues an existing wait as soon as measurement starts", () => {
  const { rerender } = render(<ChatPreparation loaded={false} copy={false} />);
  advance(ROUTE_PENDING_MS);
  rerender(preparing);
  expect(screen.getByText("Loading conversation…")).toBeTruthy();
});
