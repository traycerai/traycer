import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { WaitingSendContext } from "@/components/chat/waiting-send-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import type { ChatMessage } from "@/stores/composer/chat-store";

const SENT_AT = new Date(2026, 5, 10, 10, 30).getTime();

const MARKS: CourierThreadMarks = {
  dayBefore: new Map(),
  botBubbleTime: new Map(),
  personBubbleTime: new Map([
    ["message-1", { at: SENT_AT, label: courierClockLabel(SENT_AT) }],
  ]),
  afterRunEnd: new Set(),
  cardRunTime: new Map(),
  group: false,
  authorStart: new Set(),
  otherPersonRows: new Map(),
  unreadFrom: null,
};

function userMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: "message-1",
    role: "user",
    senderLabel: "You",
    senderAvatarUrl: null,
    agentSenderInfo: null,
    agentMessage: null,
    providerLabel: null,
    modelLabel: null,
    reasoningLabel: null,
    serviceTierLabel: null,
    timestamp: SENT_AT,
    content: "Follow up",
    structuredContent: null,
    attachments: [],
    browserAnnotations: [],
    blocks: [],
    isStreaming: false,
    statusLabel: null,
    turnId: null,
    usage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
    ...overrides,
  };
}

function Bubble(props: {
  readonly message: ChatMessage;
  readonly hideTimes: boolean;
  readonly onWaiting: ((queueItemId: string) => void) | null;
}): ReactNode {
  const inner = (
    <ChatExpansionTestProviders tileInstanceId="user-waiting-test-tile">
      <TabHostProvider hostId="host-1">
        <LayoutOverrideContext
          value={
            props.hideTimes
              ? { values: { timestamps: { shown: "hidden" } } }
              : {}
          }
        >
          <CourierThreadContext value={MARKS}>
            <CourierSkinContext value>
              <UserMessageBody actions={null} message={props.message} />
            </CourierSkinContext>
          </CourierThreadContext>
        </LayoutOverrideContext>
      </TabHostProvider>
    </ChatExpansionTestProviders>
  );
  if (props.onWaiting === null) return inner;
  return (
    <WaitingSendContext value={props.onWaiting}>{inner}</WaitingSendContext>
  );
}

describe("<UserMessageBody /> Waiting stamp in Focus view", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a Waiting button before the time and calls the handler once with the queueItemId when clicked", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes={false}
        onWaiting={explainWaiting}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const stamp = screen.getByTestId("courier-bubble-stamp");
    const button = within(stamp).getByRole("button", { name: "Waiting" });
    const time = within(stamp).getByText(courierClockLabel(SENT_AT));
    expect(
      button.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(button);
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("still shows the Waiting button when message times are hidden", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes
        onWaiting={explainWaiting}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.querySelector("time")).toBeNull();
    await user.click(within(stamp).getByRole("button", { name: "Waiting" }));
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("shows no Waiting button on an ordinary sent message or without WaitingSendContext", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const { rerender } = render(
      <Bubble
        hideTimes={false}
        onWaiting={explainWaiting}
        message={userMessage({ content: "Ordinary sent message" })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Waiting" })).toBeNull();

    rerender(
      <Bubble
        hideTimes={false}
        onWaiting={null}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Waiting" })).toBeNull();
  });
});
