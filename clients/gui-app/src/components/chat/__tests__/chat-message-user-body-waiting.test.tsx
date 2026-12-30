import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  WaitingSendContext,
  type WaitingSend,
  type WaitingSendOffer,
} from "@/components/chat/waiting-send-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
  courierWidestClockLabel,
} from "@/components/courier/courier-time-label";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  createWaitingSendHarness,
  type WaitingSendHarness,
} from "@/stores/chats/__tests__/waiting-send-harness";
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
  botFace: false,
  authorStart: new Set(),
  otherPersonRows: new Map(),
  unreadFrom: null,
  unreadReply: null,
  unreadCount: 0,
  unreadMore: false,
};

/** `message-1`, a person's message sent at `SENT_AT`. */
function userMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    ...makeMessage(1, "user"),
    content: "Follow up",
    createdAt: SENT_AT,
    senderLabel: "You",
    ...overrides,
  };
}

function expectedPersonRoom(at: number): string {
  const label = courierBubbleTimeLabel(at, Date.now());
  const clock = courierClockLabel(at);
  if (label.endsWith(` at ${clock}`)) {
    return `${label.slice(0, -clock.length)}${courierWidestClockLabel()}`;
  }
  return "59 minutes ago";
}

function marksFor(message: ChatMessage): CourierThreadMarks {
  const at = message.createdAt;
  return {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: new Map([
      [message.id, { at, label: courierClockLabel(at) }],
    ]),
    afterRunEnd: new Set(),
    cardRunTime: new Map(),
    group: false,
    botFace: false,
    authorStart: new Set(),
    otherPersonRows: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };
}

function rowOf(harness: WaitingSendHarness, messageId: string): ChatMessage {
  const row = harness.rows().find((message) => message.id === messageId);
  if (row === undefined) {
    throw new Error(`expected rendered row for ${messageId}`);
  }
  return row;
}

function stampFrame(container: HTMLElement): HTMLElement {
  const frame = container.querySelector<HTMLElement>(
    "[data-courier-stamp-frame]",
  );
  if (frame === null) {
    throw new Error("expected [data-courier-stamp-frame]");
  }
  return frame;
}

function expectPlainWaiting(): void {
  const waiting = screen.getByTestId("courier-waiting");
  expect(within(waiting).getByTestId("courier-waiting-bar")).not.toBeNull();
  expect(waiting.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("button", { name: /^Waiting/ })).toBeNull();
  expect(screen.queryByTestId("courier-waiting-send")).toBeNull();
}

function expectWaitingButton(name: string): HTMLElement {
  const button = screen.getByRole("button", { name });
  expect(button.getAttribute("data-testid")).toBe("courier-waiting-send");
  expect(button.getAttribute("aria-hidden")).toBeNull();
  expect(within(button).getByTestId("courier-waiting-bar")).not.toBeNull();
  expect(screen.queryByTestId("courier-waiting")).toBeNull();
  return button;
}

function expectNoWaiting(): void {
  expect(screen.queryByTestId("courier-waiting")).toBeNull();
  expect(screen.queryByTestId("courier-waiting-send")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Waiting/ })).toBeNull();
}

function waitingSendWith(
  open: (queueItemId: string) => void,
  offers: ReadonlyArray<WaitingSendOffer>,
): WaitingSend {
  return {
    open,
    offers: new Map(offers.map((offer) => [offer.queueItemId, offer])),
  };
}

function waitingSendFromHarness(
  harness: WaitingSendHarness,
  open: (queueItemId: string) => void,
): WaitingSend {
  const state = harness.state();
  const offers = new Map<string, WaitingSendOffer>();
  if (
    state.connectionStatus === "open" &&
    state.access?.canAct === true &&
    state.activeTurn !== null &&
    state.activeTurn.status !== "stopping"
  ) {
    const action: WaitingSendOffer["action"] = state.activeTurn
      .sameTurnSteeringSupported
      ? "send_now"
      : "end_turn";
    for (const item of state.queue.items) {
      if (
        item.kind !== "prompt" ||
        item.delivery !== "next_turn" ||
        (item.status !== "pending" && item.status !== "fallback")
      ) {
        continue;
      }
      offers.set(item.queueItemId, {
        queueItemId: item.queueItemId,
        action,
        pending: false,
      });
    }
  }
  return { open, offers };
}

function Bubble(props: {
  readonly message: ChatMessage;
  readonly hideTimes: boolean;
  readonly waitingSend: WaitingSend | null;
}): ReactNode {
  const marks =
    props.message.id === "message-1" ? MARKS : marksFor(props.message);
  const inner = (
    <TooltipProvider delayDuration={0}>
      <ChatExpansionTestProviders tileInstanceId="user-waiting-test-tile">
        <TabHostProvider hostId="host-1">
          <LayoutOverrideContext
            value={
              props.hideTimes
                ? { values: { timestamps: { shown: "hidden" } } }
                : {}
            }
          >
            <CourierThreadContext value={marks}>
              <CourierSkinContext value>
                <UserMessageBody actions={null} message={props.message} />
              </CourierSkinContext>
            </CourierThreadContext>
          </LayoutOverrideContext>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    </TooltipProvider>
  );
  if (props.waitingSend === null) return inner;
  return (
    <WaitingSendContext value={props.waitingSend}>{inner}</WaitingSendContext>
  );
}

describe("<UserMessageBody /> Waiting stamp in Focus view", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a send_now Waiting button in place of the time with tooltip and calls open once when clicked", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "send_now", pending: false },
        ])}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const stamp = screen.getByTestId("courier-bubble-stamp");
    const button = within(stamp).getByRole("button", {
      name: "Waiting. Send now",
    });
    expect(within(button).getByTestId("courier-waiting-bar")).not.toBeNull();
    expect(stamp.querySelector("time")).toBeNull();

    await user.hover(button);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Waiting. Send now");

    await user.click(button);
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("names and tooltips the Waiting button for end_turn when the question ends the turn", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "end_turn", pending: false },
        ])}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const button = expectWaitingButton("Waiting. End the turn and send");
    await user.hover(button);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Waiting. End the turn and send");
  });

  it("still shows the Waiting button when message times are hidden", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "end_turn", pending: false },
        ])}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.querySelector("time")).toBeNull();
    await user.click(
      within(stamp).getByRole("button", {
        name: "Waiting. End the turn and send",
      }),
    );
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("marks the Waiting button aria-disabled and aria-busy while pending, ignores clicks, and re-enables once settled", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const message = userMessage({
      statusLabel: "Sent",
      waitingForTurn: { queueItemId: "queue-42" },
    });

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "send_now", pending: true },
        ])}
        message={message}
      />,
    );

    const pendingButton = expectWaitingButton("Waiting. Send now");
    expect(pendingButton.getAttribute("aria-disabled")).toBe("true");
    expect(pendingButton.getAttribute("aria-busy")).toBe("true");

    await user.click(pendingButton);
    expect(explainWaiting).not.toHaveBeenCalled();

    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "send_now", pending: false },
        ])}
        message={message}
      />,
    );

    const liveButton = expectWaitingButton("Waiting. Send now");
    expect(liveButton.getAttribute("aria-disabled")).toBeNull();
    expect(liveButton.getAttribute("aria-busy")).toBeNull();

    await user.click(liveButton);
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("does not open a second time when clicked again while the send-now request is in flight", async () => {
    const user = userEvent.setup();
    const sentFrames: string[] = [];
    const message = userMessage({
      statusLabel: "Sent",
      waitingForTurn: { queueItemId: "queue-42" },
    });

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(
          (id) => {
            sentFrames.push(id);
          },
          [{ queueItemId: "queue-42", action: "send_now", pending: false }],
        )}
        message={message}
      />,
    );

    await user.click(expectWaitingButton("Waiting. Send now"));
    expect(sentFrames).toEqual(["queue-42"]);

    // Question answered Send now: item is now in flight (`pending: true`).
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(
          (id) => {
            sentFrames.push(id);
          },
          [{ queueItemId: "queue-42", action: "send_now", pending: true }],
        )}
        message={message}
      />,
    );

    await user.click(expectWaitingButton("Waiting. Send now"));
    expect(sentFrames).toEqual(["queue-42"]);
  });

  it("is reachable by Tab and opens on Enter", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();

    render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [
          { queueItemId: "queue-42", action: "send_now", pending: false },
        ])}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    const button = expectWaitingButton("Waiting. Send now");
    while (document.activeElement !== button) {
      await user.tab();
      if (document.activeElement === document.body) break;
    }
    expect(document.activeElement).toBe(button);

    await user.keyboard("{Enter}");
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith("queue-42");
  });

  it("shows plain Waiting text with no button when no offer exists or WaitingSendContext is absent, and nothing on an ordinary sent message", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const { rerender } = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [])}
        message={userMessage({ content: "Ordinary sent message" })}
      />,
    );

    expectNoWaiting();

    rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendWith(explainWaiting, [])}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    expectPlainWaiting();

    rerender(
      <Bubble
        hideTimes={false}
        waitingSend={null}
        message={userMessage({
          statusLabel: "Sent",
          waitingForTurn: { queueItemId: "queue-42" },
        })}
      />,
    );

    expectPlainWaiting();
  });
});

describe("<UserMessageBody /> host send-state paths in Focus view", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows plain Waiting text for a same_turn steer_requested item while a turn runs, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Steer this into the running turn");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(
      sent.messageId,
      SENT_AT,
      "steer_requested",
      "same_turn",
    );

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows the Waiting button for a next_turn fallback item while a turn runs, then clears once stored", async () => {
    const user = userEvent.setup();
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Fallback to next turn");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "fallback", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    const button = expectWaitingButton("Waiting. End the turn and send");
    await user.click(button);
    expect(explainWaiting).toHaveBeenCalledTimes(1);
    expect(explainWaiting).toHaveBeenCalledWith(`queue-${sent.messageId}`);

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows plain Waiting text for a next_turn fallback item while stopping and once idle, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    harness.turnState("stopping");
    const sent = harness.send("Wait while stopping");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "fallback", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.turnState("idle");
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows the Waiting button for a next_turn pending item while a turn runs, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Pending for next turn");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "pending", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectWaitingButton("Waiting. End the turn and send");

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows plain Waiting text for a next_turn pending item with no active turn, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(false);
    const sent = harness.send("Held while idle");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "pending", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows plain Waiting text for a next_turn fallback item with no active turn, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(false);
    const sent = harness.send("Fallback while idle");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "fallback", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows plain Waiting text on a draining copy after the host removes the queue item, then clears once stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Draining prompt");
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(sent.messageId, SENT_AT, "pending", "next_turn");

    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectWaitingButton("Waiting. End the turn and send");

    harness.queueRemove(sent.messageId);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();

    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows no Waiting for this device's unanswered send", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Still on its way to the host");

    render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
  });

  it("shows no Waiting and keeps no Waiting room on an ordinary stored message", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(false);

    const earlier = rowOf(harness, "message-earlier");
    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={earlier}
      />,
    );

    expectNoWaiting();
    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(within(stamp).queryByText("Waiting")).toBeNull();
    const room = stampFrame(view.container).style.getPropertyValue(
      "--courier-stamp",
    );
    expect(room).toBe(JSON.stringify(expectedPersonRoom(earlier.createdAt)));
  });

  it("keeps the same --courier-stamp room from Sending through Waiting to stored", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Keep the corner room steady");

    const sentRow = rowOf(harness, sent.messageId);
    const view = render(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={sentRow}
      />,
    );

    const expectedRoom = JSON.stringify(expectedPersonRoom(sentRow.createdAt));
    expectNoWaiting();
    expect(
      stampFrame(view.container).style.getPropertyValue("--courier-stamp"),
    ).toBe(expectedRoom);

    const yesterday = sentRow.createdAt - 24 * 60 * 60 * 1000;
    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(
      sent.messageId,
      yesterday,
      "steer_requested",
      "same_turn",
    );
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();
    expect(
      screen.getByTestId("courier-bubble-stamp").querySelector("time"),
    ).toBeNull();
    expect(
      stampFrame(view.container).style.getPropertyValue("--courier-stamp"),
    ).toBe(expectedRoom);

    harness.queueRemove(sent.messageId);
    harness.accept(sent.messageId, sentRow.createdAt + 1000);
    view.rerender(
      <Bubble
        hideTimes={false}
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
    expect(
      screen.getByTestId("courier-bubble-stamp").querySelector("time"),
    ).not.toBeNull();
    expect(
      stampFrame(view.container).style.getPropertyValue("--courier-stamp"),
    ).toBe(expectedRoom);
  });

  it("shows Waiting in its own --courier-stamp room only while waiting when message times are hidden", () => {
    const explainWaiting = vi.fn<(queueItemId: string) => void>();
    const harness = createWaitingSendHarness();
    harness.open(true);
    const sent = harness.send("Keep room without times");

    const view = render(
      <Bubble
        hideTimes
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
    expect(
      view.container.querySelector("[data-courier-stamp-frame]"),
    ).toBeNull();

    harness.ack(sent.clientActionId, "accepted");
    harness.queueStatus(
      sent.messageId,
      SENT_AT,
      "steer_requested",
      "same_turn",
    );
    view.rerender(
      <Bubble
        hideTimes
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectPlainWaiting();
    expect(
      stampFrame(view.container).style.getPropertyValue("--courier-stamp"),
    ).toBe(JSON.stringify("Waiting"));

    harness.queueRemove(sent.messageId);
    harness.accept(sent.messageId, SENT_AT + 1000);
    view.rerender(
      <Bubble
        hideTimes
        waitingSend={waitingSendFromHarness(harness, explainWaiting)}
        message={rowOf(harness, sent.messageId)}
      />,
    );

    expectNoWaiting();
    expect(
      view.container.querySelector("[data-courier-stamp-frame]"),
    ).toBeNull();
  });
});
