import { cleanup, render, screen, within } from "@testing-library/react";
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
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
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
import { formatFullTimestamp } from "@/lib/relative-time";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type {
  AssistantTurnMeta,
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
  canCreateThread: false,
};

const SEND_ID = "send-1";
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
};

function projectedSegments(): ReadonlyArray<MessageSegment> {
  const turn = {
    ...makeMessageAt(1, "assistant", TURN_STARTED_AT),
    segments: [
      { ...sendTool(SEND_ID, "The deploy is done."), startedAt: SENT_AT },
    ],
  };
  const [projected] = projectCourierTranscript({
    messages: [turn],
    judgingApprovalIds: new Set(),
  });
  return projected.segments;
}

function DetailedViewProbe(): ReactNode {
  return (
    <span data-testid="detailed-view">
      {String(useCourierDetailedView(SCOPE.chatId))}
    </span>
  );
}

function mountBubble(input: {
  readonly meta: AssistantTurnMeta | null;
  readonly skin: boolean;
  readonly scrollToBlock: ScrollToChatBlock | null;
}): void {
  warmEpic(SCOPE.taskId, [
    chatProjection(SCOPE.botChatId, {
      title: SCOPE.botName,
      userId: "owner-1",
      hostId: "host-1",
      chatKind: "bot",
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
                  <DetailedViewProbe />
                  <AssistantMessageBody
                    turnId={null}
                    segments={projectedSegments()}
                    backgroundToolBlockIds={new Set<string>()}
                    runState={null}
                    messageId="assistant:turn-1"
                    elapsedStartedAt={TURN_STARTED_AT}
                    turnHasOnlyAutonomousResumeSegments={false}
                    autonomousResumeOwed={false}
                    foldedBackgroundEvents={undefined}
                    showCompletionFooter={false}
                    pausedDurationMs={0}
                    pausedSinceMs={null}
                    completedAt={TURN_COMPLETED_AT}
                    stopped={null}
                    meta={input.meta}
                    manualRungAnchorId={null}
                    nextStepActions={null}
                    forkAction={null}
                    interviewDeliveryRetry={null}
                    routingSettledNoticeId={null}
                  />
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
    expect(within(card).getByText("Cost")).toBeTruthy();
    // The send's own time, not the turn's start or end.
    expect(valueOf(card, "Sent")).toBe(formatFullTimestamp(SENT_AT));
    expect(
      within(card).getByRole("button", { name: "Open in Detailed view" }),
    ).toBeTruthy();
  });

  it("sits in the line's actions after Reply and before Copy text", async () => {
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

  it("is named for assistive technology, closes on Escape and gives focus back to its button", async () => {
    mountBubble({ meta: FULL_META, skin: true, scrollToBlock: null });
    const button = screen.getByRole("button", { name: "Message details" });
    await openCard();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("is not drawn in the Detailed view, which keeps the message as the classic text", () => {
    mountBubble({ meta: FULL_META, skin: false, scrollToBlock: vi.fn() });

    expect(screen.getByText("The deploy is done.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Message details" }),
    ).toBeNull();
  });
});
