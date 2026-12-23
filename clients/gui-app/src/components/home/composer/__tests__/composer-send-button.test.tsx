import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";

import {
  ComposerQueueEditContext,
  type ComposerQueueEditAction,
} from "@/components/home/composer/composer-queue-edit-context";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import { ComposerSendButton } from "../composer-send-button";

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
}));

afterEach(() => {
  if (vi.isFakeTimers()) {
    act(() => {
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
  }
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

describe("ComposerSendButton while a queued message is edited", () => {
  function renderEdit(
    action: ComposerQueueEditAction,
    activeTurnStatus: ChatActiveTurn["status"] | null,
  ) {
    const onSubmit = vi.fn();
    const onStopTurn = vi.fn();
    render(
      <ComposerQueueEditContext value={action}>
        {buildButton({
          activeTurnStatus,
          canSubmit: true,
          attachmentPending: false,
          onSubmit,
          onStopTurn,
        })}
      </ComposerQueueEditContext>,
    );
    return { onSubmit, onStopTurn };
  }

  it("saves beside Stop while a turn runs, and each press does its own thing", () => {
    const { onSubmit, onStopTurn } = renderEdit("save", "running");

    fireEvent.click(screen.getByRole("button", { name: "Save to queue" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStopTurn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStopTurn).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("names plain Enter, the key that saves as a press does, and none on a phone", () => {
    renderEdit("save", null);
    expect(
      screen
        .getByRole("button", { name: "Save to queue" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Enter");
    cleanup();

    viewport.mobile = true;
    renderEdit("save", null);
    expect(
      screen
        .getByRole("button", { name: "Save to queue" })
        .hasAttribute("aria-keyshortcuts"),
    ).toBe(false);
  });

  it("names the side conversation a /btw draft starts instead of a save", () => {
    renderEdit("side-conversation", null);
    expect(
      screen.getByRole("button", { name: "Start side conversation" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save to queue" })).toBeNull();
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

  it("draws Stop as a live one, and inert, while nothing here can stop the turn", () => {
    const live = renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: vi.fn(),
    });
    const liveStop = screen.getByTestId("chat-stop-button");
    const liveClasses = liveStop.className;
    live.unmount();
    const onSubmit = vi.fn();

    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit,
      onStopTurn: null,
    });

    const stop = screen.getByTestId("chat-stop-button");
    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(stop.className).toBe(liveClasses);
    expect(stop.closest("[inert]")).not.toBeNull();
    fireEvent.click(stop);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-stop-button")).toBe(stop);
  });

  it("disables Stop while the turn is stopping, though a handler is there", () => {
    const onStopTurn = vi.fn();
    renderButton({
      activeTurnStatus: "stopping",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    const stopping = screen.getByRole("button", { name: "Stopping" });
    expect(stopping.hasAttribute("disabled")).toBe(true);
    fireEvent.click(stopping);
    expect(onStopTurn).not.toHaveBeenCalled();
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
    vi.useFakeTimers();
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

  it("phone shows enabled Stop while an attachment is pending mid-turn", () => {
    viewport.mobile = true;
    const onStopTurn = vi.fn();
    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: true,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
    expect(screen.queryByTestId("composer-attachment-pending")).toBeNull();

    fireEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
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

  it("phone ignores a pointer click on Stop when pointerDown started on Queue, then accepts a keyboard click", () => {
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

    fireEvent.pointerDown(screen.getByRole("button", { name: "Queue" }));
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    const stop = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(stop, { detail: 1 });
    expect(onStopTurn).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("phone ignores a pointer click on Queue when pointerDown started on Stop", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const onSubmit = vi.fn();
    const onStopTurn = vi.fn();
    const { rerender } = renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit,
      onStopTurn,
    });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Stop" }));
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: true,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Queue" }), {
      detail: 1,
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("desktop ignores a pointer click on Stop when pointerDown started on idle Send", () => {
    const onSubmit = vi.fn();
    const onStopTurn = vi.fn();
    const { rerender } = renderButton({
      activeTurnStatus: null,
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn,
    });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Send" }));
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: true,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Stop" }), {
      detail: 1,
    });
    expect(onStopTurn).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("phone keeps Stop held across a remount after Queue is clicked", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const onSubmit = vi.fn();
    const { unmount } = renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    unmount();

    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: vi.fn(),
    });

    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("phone restarts the 500 ms Stop hold on each Queue click", () => {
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
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(350);
    });

    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: true,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("phone ignores a pointer click on Stop after a remount from Queue, then accepts a fresh tap", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const onSubmit = vi.fn();
    const { unmount } = renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn: vi.fn(),
    });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Queue" }));
    unmount();

    const onStopTurn = vi.fn();
    renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn,
    });

    const stop = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(stop, { detail: 1 });
    expect(onStopTurn).not.toHaveBeenCalled();

    fireEvent.pointerDown(stop);
    fireEvent.click(stop, { detail: 1 });
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("phone ignores a pointer click on Queue after a remount from Stop", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const { unmount } = renderButton({
      activeTurnStatus: "running",
      canSubmit: false,
      attachmentPending: false,
      onSubmit: vi.fn(),
      onStopTurn: vi.fn(),
    });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Stop" }));
    unmount();

    const onSubmit = vi.fn();
    renderButton({
      activeTurnStatus: "running",
      canSubmit: true,
      attachmentPending: false,
      onSubmit,
      onStopTurn: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: "Queue" }), {
      detail: 1,
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("phone ignores a pointer click on Stop whose press began while Stop was held", () => {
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
    rerender(
      buildButton({
        activeTurnStatus: "running",
        canSubmit: false,
        attachmentPending: false,
        onSubmit,
        onStopTurn,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(365);
    });
    const heldStop = screen.getByRole("button", { name: "Stop" });
    expect(heldStop.hasAttribute("disabled")).toBe(true);
    fireEvent.pointerDown(heldStop);

    act(() => {
      vi.advanceTimersByTime(135);
    });
    const enabledStop = screen.getByRole("button", { name: "Stop" });
    expect(enabledStop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(enabledStop, { detail: 1 });
    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("phone holds Stop only in the chat that sent, leaving another chat's Stop enabled", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const renderPair = (chatACanSubmit: boolean) => (
      <div>
        <div data-testid="chat-a">
          <ComposerTileIdProvider tileId="chat-a">
            {buildButton({
              activeTurnStatus: "running",
              canSubmit: chatACanSubmit,
              attachmentPending: false,
              onSubmit: vi.fn(),
              onStopTurn: vi.fn(),
            })}
          </ComposerTileIdProvider>
        </div>
        <div data-testid="chat-b">
          <ComposerTileIdProvider tileId="chat-b">
            {buildButton({
              activeTurnStatus: "running",
              canSubmit: false,
              attachmentPending: false,
              onSubmit: vi.fn(),
              onStopTurn: vi.fn(),
            })}
          </ComposerTileIdProvider>
        </div>
      </div>
    );

    const { rerender } = render(renderPair(true));
    fireEvent.click(
      within(screen.getByTestId("chat-a")).getByRole("button", {
        name: "Queue",
      }),
    );

    rerender(renderPair(false));

    expect(
      within(screen.getByTestId("chat-a"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(screen.getByTestId("chat-b"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("phone does not inherit a Stop hold when switching to another chat", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const { unmount } = render(
      <ComposerTileIdProvider tileId="chat-a">
        {buildButton({
          activeTurnStatus: "running",
          canSubmit: true,
          attachmentPending: false,
          onSubmit: vi.fn(),
          onStopTurn: vi.fn(),
        })}
      </ComposerTileIdProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    unmount();

    render(
      <ComposerTileIdProvider tileId="chat-b">
        {buildButton({
          activeTurnStatus: "running",
          canSubmit: false,
          attachmentPending: false,
          onSubmit: vi.fn(),
          onStopTurn: vi.fn(),
        })}
      </ComposerTileIdProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("phone does not restart one chat's Stop hold when another chat sends", () => {
    vi.useFakeTimers();
    viewport.mobile = true;
    const renderPair = (chatACanSubmit: boolean, chatBCanSubmit: boolean) => (
      <div>
        <div data-testid="chat-a">
          <ComposerTileIdProvider tileId="chat-a">
            {buildButton({
              activeTurnStatus: "running",
              canSubmit: chatACanSubmit,
              attachmentPending: false,
              onSubmit: vi.fn(),
              onStopTurn: vi.fn(),
            })}
          </ComposerTileIdProvider>
        </div>
        <div data-testid="chat-b">
          <ComposerTileIdProvider tileId="chat-b">
            {buildButton({
              activeTurnStatus: "running",
              canSubmit: chatBCanSubmit,
              attachmentPending: false,
              onSubmit: vi.fn(),
              onStopTurn: vi.fn(),
            })}
          </ComposerTileIdProvider>
        </div>
      </div>
    );

    const { rerender } = render(renderPair(true, true));
    fireEvent.click(
      within(screen.getByTestId("chat-b")).getByRole("button", {
        name: "Queue",
      }),
    );
    rerender(renderPair(true, false));

    act(() => {
      vi.advanceTimersByTime(300);
    });

    fireEvent.click(
      within(screen.getByTestId("chat-a")).getByRole("button", {
        name: "Queue",
      }),
    );
    rerender(renderPair(false, false));

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(
      within(screen.getByTestId("chat-b"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      within(screen.getByTestId("chat-a"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(
      within(screen.getByTestId("chat-a"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(
      within(screen.getByTestId("chat-a"))
        .getByRole("button", { name: "Stop" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});
