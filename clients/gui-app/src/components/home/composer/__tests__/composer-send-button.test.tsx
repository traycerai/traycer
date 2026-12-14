import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";

import { ComposerSendButton } from "../composer-send-button";

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
}));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  viewport.mobile = false;
});

interface RenderOptions {
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly canSubmit: boolean;
  readonly attachmentPending: boolean;
  readonly onSubmit: () => void;
  readonly onStopTurn: (() => void) | null;
}

function buildButton(options: RenderOptions) {
  return (
    <ComposerSendButton
      canSubmit={options.canSubmit}
      attachmentPending={options.attachmentPending}
      onSubmit={options.onSubmit}
      activeTurnStatus={options.activeTurnStatus}
      stopDisabled={false}
      onStopTurn={options.onStopTurn}
      disabledHint={null}
    />
  );
}

function renderButton(options: RenderOptions) {
  return render(buildButton(options));
}

describe("ComposerSendButton attachment preparation", () => {
  it("shows visible pending feedback while attachment work gates submit", () => {
    render(
      <ComposerSendButton
        canSubmit={false}
        attachmentPending
        onSubmit={() => undefined}
        activeTurnStatus={null}
        stopDisabled
        onStopTurn={null}
        disabledHint={null}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Send" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(screen.getByTestId("composer-attachment-pending")).toBeTruthy();
  });
});

describe("ComposerSendButton mid-turn", () => {
  it("idle renders Send alone on any viewport", () => {
    viewport.mobile = true;
    renderButton({
      activeTurnStatus: null,
      canSubmit: true,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: null,
    });
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(screen.queryByTestId("chat-stop-button")).toBeNull();
  });

  it("desktop morphs Send into Stop while a turn runs", () => {
    renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: vi.fn(),
    });
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
  });

  it("desktop keeps Stop immediately enabled without a hold when a running draft clears", () => {
    vi.useFakeTimers();
    const onStopTurn = vi.fn();
    const { rerender } = renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(false);

    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit: vi.fn(),
        onStopTurn,
      }),
    );

    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();

    fireEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("phone shows Queue alone while a turn runs with a sendable draft", () => {
    viewport.mobile = true;
    const onSubmit = vi.fn();
    const onStopTurn = vi.fn();
    renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn,
    });

    const queue = screen.getByRole("button", { name: "Queue" });
    expect(queue.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    fireEvent.click(queue);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("phone shows Stop immediately enabled when a turn renders with an empty draft", () => {
    viewport.mobile = true;
    const onStopTurn = vi.fn();
    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    fireEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("phone keeps Queue disabled with a spinner while an attachment is pending mid-turn", () => {
    viewport.mobile = true;
    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: true,
      onSubmit: vi.fn(),
      onStopTurn: vi.fn(),
    });

    const queue = screen.getByRole("button", { name: "Queue" });
    expect(queue.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("composer-attachment-pending")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("phone shows a single disabled Stopping button while the turn is stopping", () => {
    viewport.mobile = true;
    renderButton({
      activeTurnStatus: "stopping",
      canSubmit: true,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: null,
    });

    expect(
      screen.getByRole("button", { name: "Stopping" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("phone holds Stop disabled for 500 ms after Queue is clicked", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const onSubmit = vi.fn();
    const onStopTurn = vi.fn();
    const { rerender } = renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn,
    });

    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    const stopDuringHold = screen.getByRole("button", { name: "Stop" });
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
    expect(stopDuringHold.hasAttribute("disabled")).toBe(true);

    fireEvent.click(stopDuringHold);
    expect(onStopTurn).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStopTurn).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const stopAfterHold = screen.getByRole("button", { name: "Stop" });
    expect(stopAfterHold.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stopAfterHold);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("phone enables Stop immediately when a running draft clears without clicking Queue", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const onStopTurn = vi.fn();
    const { rerender } = renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    expect(screen.getByRole("button", { name: "Queue" })).not.toBeNull();

    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit: vi.fn(),
        onStopTurn,
      }),
    );

    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });
});
