import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatReconnectClock,
  ChatComposerDeliveryStatus,
} from "@/components/chat/composer/chat-composer-delivery-status";
import {
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
  type QueuedMessageStages,
} from "@/components/chat/queued-message-stages";

function renderStatus(overrides: Partial<QueuedMessageStages>) {
  return renderWithVisibility(overrides, false);
}

function renderWithVisibility(
  overrides: Partial<QueuedMessageStages>,
  hide: boolean,
) {
  return render(
    <QueuedMessageStagesContext
      value={{ ...NO_QUEUED_MESSAGE_STAGES, ...overrides }}
    >
      <ChatReconnectClock hideReconnecting={hide}>
        <ChatComposerDeliveryStatus />
      </ChatReconnectClock>
    </QueuedMessageStagesContext>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("<ChatComposerDeliveryStatus />", () => {
  it.each(["lost", "unconfirmed"] as const)(
    "gives %s access priority over both reconnect notices",
    (accessDenial) => {
      renderStatus({
        accessDenial,
        waitingForComputer: true,
        streamReconnecting: true,
        onRetryConnection: vi.fn(),
      });
      expect(screen.getByRole("status")).toBe(
        screen.getByTestId("chat-composer-access-denied"),
      );
      expect(
        screen.queryByTestId("chat-composer-reconnecting-spinner"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
        accessDenial === "unconfirmed",
      );
    },
  );

  it("keeps delivery uncertainty visible instead of retrying the moving computer", () => {
    render(
      <QueuedMessageStagesContext
        value={{
          ...NO_QUEUED_MESSAGE_STAGES,
          streamReconnecting: true,
          unconfirmedSendActionIds: new Set(["action-1"]),
          onCheckDelivery: vi.fn(),
        }}
      >
        <ChatReconnectClock hideReconnecting={false}>
          <ChatComposerDeliveryStatus computerMoving />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Delivery not confirmed.",
    );
    expect(screen.getByRole("button", { name: "Check delivery" })).toBeTruthy();
    expect(screen.queryByText(/reconnecting|offline/iu)).toBeNull();
  });

  it("keeps Retry visible when a sandbox or move hides a stalled connection", () => {
    const retry = vi.fn();
    renderWithVisibility(
      { streamReconnecting: true, onRetryConnection: retry },
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("immediately says messages are kept when a send is unconfirmed throughout a reconnect", async () => {
    vi.useFakeTimers();
    renderStatus({
      streamReconnecting: true,
      unconfirmedSendActionIds: new Set(["action-1"]),
      onCheckDelivery: vi.fn(),
    });

    expect(screen.getByRole("status").textContent).toContain(
      "Still reconnecting. Your messages are kept.",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(
      "Still reconnecting. Your messages are kept.",
    );
    expect(screen.queryByText(/Delivery not confirmed/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Check delivery" })).toBeNull();
  });

  it("shows Delivery not confirmed with a Check delivery button that calls the handler once", () => {
    const onCheckDelivery = vi.fn();
    renderStatus({
      unconfirmedSendActionIds: new Set(["action-1"]),
      onCheckDelivery,
    });

    expect(screen.getByRole("status").textContent).toContain(
      "Delivery not confirmed",
    );
    expect(
      screen.queryByText(/Reconnecting\. Your messages go out/),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check delivery" }));
    expect(onCheckDelivery).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when the stream is open and no send is unconfirmed", () => {
    const { container } = renderStatus({});
    expect(container.firstChild).toBeNull();
  });
});
