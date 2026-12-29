import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatComposerDeliveryStatus,
  ChatReconnectClock,
} from "@/components/chat/composer/chat-composer-delivery-status";
import {
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";

const RECONNECTING_COPY =
  "Reconnecting. Your messages go out when the connection is back.";
const STILL_RECONNECTING_COPY = "Still reconnecting. Your messages are kept.";

function renderStatus(
  chatId: string,
  streamReconnecting: boolean,
  hideReconnecting: boolean,
  composerKey: string,
) {
  return render(
    <QueuedMessageStagesContext
      value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting }}
    >
      <ChatReconnectClock key={chatId} hideReconnecting={hideReconnecting}>
        <ChatComposerDeliveryStatus key={composerKey} />
      </ChatReconnectClock>
    </QueuedMessageStagesContext>,
  );
}

async function advanceReconnectTime(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("chat composer reconnect notice timing", () => {
  it("keeps a short outage quiet", async () => {
    const view = renderStatus("chat-a", true, false, "composer-a");

    await advanceReconnectTime(2_999);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();

    view.rerender(
      <QueuedMessageStagesContext
        value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: false }}
      >
        <ChatReconnectClock key="chat-a" hideReconnecting={false}>
          <ChatComposerDeliveryStatus key="composer-a" />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );
    await advanceReconnectTime(1_000);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("shows the reconnect notice after three continuous seconds", async () => {
    renderStatus("chat-a", true, false, "composer-a");

    await advanceReconnectTime(2_999);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    await advanceReconnectTime(1);

    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(RECONNECTING_COPY);
  });

  it("starts a fresh delay after recovery", async () => {
    const view = renderStatus("chat-a", true, false, "composer-a");
    await advanceReconnectTime(2_000);

    view.rerender(
      <QueuedMessageStagesContext
        value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: false }}
      >
        <ChatReconnectClock key="chat-a" hideReconnecting={false}>
          <ChatComposerDeliveryStatus key="composer-a" />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );
    view.rerender(
      <QueuedMessageStagesContext
        value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: true }}
      >
        <ChatReconnectClock key="chat-a" hideReconnecting={false}>
          <ChatComposerDeliveryStatus key="composer-a" />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );

    await advanceReconnectTime(2_999);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    await advanceReconnectTime(1);
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(RECONNECTING_COPY);
  });

  it("starts a fresh delay when the active chat changes", async () => {
    const view = renderStatus("chat-a", true, false, "composer-a");
    await advanceReconnectTime(2_000);

    view.rerender(
      <QueuedMessageStagesContext
        value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: true }}
      >
        <ChatReconnectClock key="chat-b" hideReconnecting={false}>
          <ChatComposerDeliveryStatus key="composer-a" />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );

    await advanceReconnectTime(2_999);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    await advanceReconnectTime(1);
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(RECONNECTING_COPY);
  });

  it("changes the notice copy after thirty seconds", async () => {
    const view = renderStatus("chat-a", true, false, "composer-a");

    await advanceReconnectTime(29_999);
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(RECONNECTING_COPY);
    view.rerender(
      <QueuedMessageStagesContext
        value={{ ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: true }}
      >
        <ChatReconnectClock key="chat-a" hideReconnecting={false}>
          <ChatComposerDeliveryStatus key="composer-b" />
        </ChatReconnectClock>
      </QueuedMessageStagesContext>,
    );
    await advanceReconnectTime(1);

    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(STILL_RECONNECTING_COPY);
  });

  it("suppresses the notice when reconnecting is hidden for more than three seconds", async () => {
    renderStatus("chat-a", true, true, "composer-a");

    await advanceReconnectTime(3_001);

    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });
});

it("keeps the visible notice when the last unchecked row is withdrawn during grace", () => {
  const status = (ids: string[]) => (
    <QueuedMessageStagesContext
      value={{
        ...NO_QUEUED_MESSAGE_STAGES,
        streamReconnecting: true,
        unconfirmedSendActionIds: new Set(ids),
      }}
    >
      <ChatReconnectClock hideReconnecting={false}>
        <ChatComposerDeliveryStatus />
      </ChatReconnectClock>
    </QueuedMessageStagesContext>
  );
  const view = render(status(["unchecked"]));
  const notice = screen.getByTestId("chat-composer-reconnecting");
  view.rerender(status([]));
  expect(screen.getByTestId("chat-composer-reconnecting")).toBe(notice);
  expect(notice.textContent).toContain(RECONNECTING_COPY);
});
