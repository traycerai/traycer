import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { cleanup, render, screen, within } from "@testing-library/react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  sendTool,
  subagentHolding,
  subagentWithSend,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import {
  ChatScrollToBlockContext,
  type ScrollToChatBlock,
} from "@/components/chat/chat-scroll-to-block";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatUsd } from "@/lib/chat/turn-footer-format";
import {
  formatFullTimestamp,
  formatMessageTimeWithSeconds,
} from "@/lib/relative-time";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type {
  AssistantTurnMeta,
  ChatMessageRunState,
  ChatMessageStoppedInfo,
  MessageSegment,
} from "@/stores/composer/chat-store";

/**
 * The "i" on a bot's bubble opens the card the Detailed view's turn footer
 * would show, plus the bubble's own send time and a way into the Detailed view
 * at that message. The bubble is the real one: a send to the person, projected
 * as the bots view draws it.
 */

const SCOPE: CourierChatScope = {
  taskId: "task-1",
  chatId: "bot-1",
  hostId: "host-1",
  botChatId: "bot-1",
  botName: "Release helper",
  botTitle: "Release helper",
  canCreateThread: false,
};

const SEND_ID = "send-1";
const STARTED_AGENT_LINE = "Sent by an agent this bot started";
const SENT_AT = new Date(2026, 2, 3, 9, 20, 45).getTime();
const TURN_STARTED_AT = new Date(2026, 2, 3, 9, 10, 0).getTime();
const TURN_COMPLETED_AT = new Date(2026, 2, 3, 9, 30, 0).getTime();

const FULL_META: AssistantTurnMeta = {
  provider: "claude",
  providerLabel: "Claude Code",
  profileLabel: "Work profile",
  envCredentialVar: null,
  modelLabel: "Opus 5",
  reasoningEffort: "high",
  reasoningEffortLabel: "High",
  serviceTier: "fast",
  serviceTierLabel: "Fast",
  costUsd: 0.42,
  costEstimated: false,
};

/** The turn's segments as the bots view draws them. */
function projected(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  const [row] = projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: [{ ...makeMessageAt(1, "assistant", TURN_STARTED_AT), segments }],
    judgingApprovalIds: new Set(),
  });
  return row.segments;
}

const OWN_SEND = {
  ...sendTool(SEND_ID, "The deploy is done."),
  startedAt: SENT_AT,
};

function DetailedViewProbe(): ReactNode {
  return (
    <span data-testid="detailed-view">
      {String(useCourierDetailedView(SCOPE.chatId))}
    </span>
  );
}

/** The chat tile around a bubble: its view switch, which the card's Open hands focus to. */
function TileFrame(props: {
  readonly inTile: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.inTile) return props.children;
  return (
    <div data-testid="chat-tile">
      <button type="button" data-testid="courier-detailed-view-toggle">
        Detailed view
      </button>
      {props.children}
    </div>
  );
}

interface BubbleInput {
  readonly meta: AssistantTurnMeta | null;
  readonly skin: boolean;
  readonly scrollToBlock: ScrollToChatBlock | null;
  /** The segments the row draws: the bot's own send, projected, unless given. */
  readonly segments: ReadonlyArray<MessageSegment>;
  readonly completedAt: number | null;
  readonly runState: ChatMessageRunState | null;
  readonly stopped: ChatMessageStoppedInfo | null;
  /** Where the bubble sits: inside a chat tile with a view switch, or alone. */
  readonly inTile: boolean;
}

function mountBubble(overrides: Partial<BubbleInput>): void {
  const input: BubbleInput = {
    meta: FULL_META,
    skin: true,
    scrollToBlock: null,
    segments: projected([OWN_SEND]),
    completedAt: TURN_COMPLETED_AT,
    runState: null,
    stopped: null,
    inTile: false,
    ...overrides,
  };
  warmEpic(SCOPE.taskId, [
    chatProjection(SCOPE.botChatId, {
      title: SCOPE.botName,
      userId: "owner-1",
      hostId: "host-1",
      chatKind: "bot",
      oldHistory: { version: 1, state: "new" },
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(SCOPE.taskId);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, "host-1");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={handle}>
        <TooltipProvider>
          <ChatExpansionTestProviders tileInstanceId="message-details-tile">
            <CourierSkinContext value={input.skin}>
              <CourierChatScopeContext value={SCOPE}>
                <ChatScrollToBlockContext value={input.scrollToBlock}>
                  <TileFrame inTile={input.inTile}>
                    <DetailedViewProbe />
                    <AssistantMessageBody
                      turnId={null}
                      segments={input.segments}
                      backgroundToolBlockIds={new Set<string>()}
                      runState={input.runState}
                      messageId="assistant:turn-1"
                      elapsedStartedAt={TURN_STARTED_AT}
                      turnHasOnlyAutonomousResumeSegments={false}
                      autonomousResumeOwed={false}
                      foldedBackgroundEvents={undefined}
                      showCompletionFooter={false}
                      pausedDurationMs={0}
                      pausedSinceMs={null}
                      completedAt={input.completedAt}
                      stopped={input.stopped}
                      meta={input.meta}
                      manualRungAnchorId={null}
                      nextStepActions={null}
                      forkAction={null}
                      interviewDeliveryRetry={null}
                      routingSettledNoticeId={null}
                    />
                  </TileFrame>
                </ChatScrollToBlockContext>
              </CourierChatScopeContext>
            </CourierSkinContext>
          </ChatExpansionTestProviders>
        </TooltipProvider>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

async function openCard(): Promise<HTMLElement> {
  await userEvent.click(
    screen.getByRole("button", { name: "Message details" }),
  );
  return screen.getByTestId("courier-message-details");
}

function valueOf(card: HTMLElement, label: string): string | null {
  return within(card).getByText(label).nextSibling?.textContent ?? null;
}

beforeEach(() => {
  // jsdom has no ResizeObserver for the message action capsule layout.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  setCourierDetailedView(SCOPE.chatId, false);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("a bot's bubble Message details", () => {
  it("says which agent wrote it and when the send was made, and offers the Detailed view", async () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: vi.fn() });
    const card = await openCard();

    expect(valueOf(card, "Provider")).toBe("Claude Code");
    expect(valueOf(card, "Profile")).toBe("Work profile");
    expect(valueOf(card, "Model")).toBe("Opus 5");
    expect(valueOf(card, "Reasoning")).toBe("High");
    expect(valueOf(card, "Speed")).toBe("Fast");
    expect(valueOf(card, "Cost")).toBe(formatUsd(0.42));
    expect(valueOf(card, "Cost")).toBe("$0.4200");
    // The send's own time, not the turn's start or end.
    expect(valueOf(card, "Sent")).toBe(formatFullTimestamp(SENT_AT));
    // The whole turn's rows sit under their own heading, after the message's.
    expect(
      within(card)
        .getByText("Sent")
        .compareDocumentPosition(within(card).getByText("Turn")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(card).queryByText(STARTED_AGENT_LINE)).toBeNull();
    expect(valueOf(card, "Started")).toBe(
      formatMessageTimeWithSeconds(TURN_STARTED_AT, Date.now()),
    );
    expect(valueOf(card, "Finished")).toBe(
      formatMessageTimeWithSeconds(TURN_COMPLETED_AT, Date.now()),
    );
    expect(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    ).toBeTruthy();
  });

  it("labels model-priced cost as Est. cost with ~ unless formatted with <", async () => {
    mountBubble({
      meta: { ...FULL_META, costUsd: 0.7833, costEstimated: true },
      skin: true,
      scrollToBlock: null,
    });
    const card = await openCard();

    expect(within(card).queryByText("Cost")).toBeNull();
    expect(valueOf(card, "Est. cost")).toBe("~$0.7833");
  });

  it("omits ~ on sub-threshold estimated costs so it does not print ~<", async () => {
    mountBubble({
      meta: { ...FULL_META, costUsd: 0.00001, costEstimated: true },
      skin: true,
      scrollToBlock: null,
    });
    const card = await openCard();

    expect(valueOf(card, "Est. cost")).toBe("<$0.0001");
  });

  it("sits in the line's actions after Reply and before Copy text", () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: null });

    const names = within(screen.getByTestId("courier-bubble-actions"))
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));

    const details = names.indexOf("Message details");
    expect(names.indexOf("Reply")).toBeLessThan(details);
    expect(details).toBeLessThan(names.indexOf("Copy text"));
  });

  it.each([
    { absent: "Provider", meta: null },
    { absent: "Model", meta: { ...FULL_META, modelLabel: null } },
    {
      absent: "Reasoning",
      meta: { ...FULL_META, reasoningEffortLabel: null },
    },
    {
      absent: "Speed",
      meta: { ...FULL_META, serviceTier: null, serviceTierLabel: null },
    },
    { absent: "Cost", meta: { ...FULL_META, costUsd: null } },
  ])("has no $absent row when the turn records none", async (input) => {
    mountBubble({ meta: input.meta, skin: true, scrollToBlock: vi.fn() });
    const card = await openCard();

    expect(within(card).queryByText(input.absent)).toBeNull();
    expect(within(card).getByText("Sent")).toBeTruthy();
  });

  it("keeps the turn's Timing and its heading when the turn records no agent", async () => {
    mountBubble({ meta: null });
    const card = await openCard();

    expect(within(card).queryByText("Agent")).toBeNull();
    expect(within(card).queryByText("Provider")).toBeNull();
    expect(within(card).getByText("Turn")).toBeTruthy();
    expect(valueOf(card, "Started")).toBe(
      formatMessageTimeWithSeconds(TURN_STARTED_AT, Date.now()),
    );
  });

  it("says a stopped turn stopped, not finished, and why", async () => {
    mountBubble({
      stopped: {
        stoppedAt: TURN_COMPLETED_AT,
        reason: "Stopped by the person",
        turnHadOutput: true,
        turnReplySegments: [],
      },
    });
    const card = await openCard();

    expect(valueOf(card, "Stopped at")).toBe(
      formatMessageTimeWithSeconds(TURN_COMPLETED_AT, Date.now()),
    );
    expect(within(card).queryByText("Finished")).toBeNull();
    expect(valueOf(card, "Reason")).toBe("Stopped by the person");
  });

  it("falls back to the turn's end for a send with no time of its own", async () => {
    mountBubble({
      segments: [
        {
          id: "send-untimed",
          kind: "text",
          markdown: "The deploy is done.",
          isStreaming: false,
        },
      ],
    });
    const card = await openCard();

    expect(valueOf(card, "Sent")).toBe(formatFullTimestamp(TURN_COMPLETED_AT));
  });

  it("states no Timing for an earlier slice of a finished turn, which carries neither its end nor a run state", async () => {
    mountBubble({ completedAt: null, runState: null });
    const card = await openCard();

    expect(within(card).queryByText("Timing")).toBeNull();
    expect(within(card).queryByText("Started")).toBeNull();
    expect(within(card).getByText("Provider")).toBeTruthy();
  });

  it("draws no Turn heading over a turn card that would state nothing", async () => {
    mountBubble({ meta: null, completedAt: null, runState: null });
    const card = await openCard();

    expect(within(card).queryByText("Turn")).toBeNull();
    expect(within(card).getByText("Message")).toBeTruthy();
    expect(valueOf(card, "Sent")).toBe(formatFullTimestamp(SENT_AT));
  });

  it("keeps the Turn heading for a turn that states only why it stopped", async () => {
    mountBubble({
      meta: null,
      completedAt: null,
      runState: null,
      stopped: {
        stoppedAt: TURN_COMPLETED_AT,
        reason: "Stopped by the person",
        turnHadOutput: true,
        turnReplySegments: [],
      },
    });
    const card = await openCard();

    expect(within(card).getByText("Turn")).toBeTruthy();
    expect(valueOf(card, "Reason")).toBe("Stopped by the person");
  });

  it("shows a running turn as started and not finished", async () => {
    mountBubble({ completedAt: null, runState: "running" });
    const card = await openCard();

    expect(within(card).getByText("Timing")).toBeTruthy();
    expect(valueOf(card, "Started")).toBe(
      formatMessageTimeWithSeconds(TURN_STARTED_AT, Date.now()),
    );
    expect(within(card).queryByText("Finished")).toBeNull();
  });

  it("says a send an agent the bot started made is that agent's, and opens that agent's card", async () => {
    const scrollToBlock = vi.fn<ScrollToChatBlock>();
    mountBubble({
      scrollToBlock,
      segments: projected([
        subagentWithSend("worker-card", "worker-send", "Version 2 is ready."),
      ]),
    });
    const card = await openCard();

    expect(within(card).getByText(STARTED_AGENT_LINE)).toBeTruthy();
    await userEvent.click(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    );

    expect(scrollToBlock).toHaveBeenCalledExactlyOnceWith(
      "worker-card",
      "subagent",
    );
  });

  it("opens the outermost agent's card for a send a nested agent made", async () => {
    const scrollToBlock = vi.fn<ScrollToChatBlock>();
    mountBubble({
      scrollToBlock,
      segments: projected([
        subagentHolding("outer-card", [
          subagentWithSend("inner-card", "nested-send", "Nested hello."),
        ]),
      ]),
    });
    const card = await openCard();

    await userEvent.click(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    );

    expect(scrollToBlock).toHaveBeenCalledExactlyOnceWith(
      "outer-card",
      "subagent",
    );
  });

  it("hands focus to the chat tile's view switch after Open", async () => {
    mountBubble({ scrollToBlock: vi.fn(), inTile: true });
    const card = await openCard();

    const toggle = screen.getByTestId("courier-detailed-view-toggle");
    const focused = new Promise<void>((resolve) => {
      toggle.addEventListener(
        "focus",
        () => {
          resolve();
        },
        { once: true },
      );
    });

    await userEvent.click(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    );
    await focused;

    expect(document.activeElement).toBe(toggle);
  });

  it("offers no way into the Detailed view where no chat tile provides one", async () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: null });
    const card = await openCard();

    expect(
      within(card).queryByRole("button", { name: "Open in Detailed view" }),
    ).toBeNull();
  });

  it("switches the chat to the Detailed view and scrolls to this bubble's block", async () => {
    const scrollToBlock = vi.fn<ScrollToChatBlock>();
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock });
    expect(screen.getByTestId("detailed-view").textContent).toBe("false");
    const card = await openCard();

    await userEvent.click(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    );

    expect(scrollToBlock).toHaveBeenCalledExactlyOnceWith(SEND_ID, "plan");
    expect(screen.getByTestId("detailed-view").textContent).toBe("true");
  });

  it("is named for assistive technology, closes on Escape and gives focus back to its button when a key opened it", async () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: null });
    const button = screen.getByRole("button", { name: "Message details" });
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("courier-message-details")).toBeTruthy();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("closes on Escape and gives no focus back to its button when the pointer opened it", async () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: null });
    const button = screen.getByRole("button", { name: "Message details" });
    await openCard();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(document.activeElement).not.toBe(button);
  });

  it("is not drawn in the Detailed view, which keeps the message as the classic text", () => {
    mountBubble({ meta: FULL_META, skin: false, scrollToBlock: vi.fn() });

    expect(screen.getByText("The deploy is done.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Message details" }),
    ).toBeNull();
  });
});
