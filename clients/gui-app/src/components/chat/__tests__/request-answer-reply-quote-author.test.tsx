import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import {
  HOST_ID,
  openBotSession,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  answerRow,
  row,
} from "@/components/chat/__tests__/request-answer-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

const OWNER_ID = "owner-1";
const ANSWER_ID = "request-answer:q1";
const identityNames = vi.hoisted(
  () =>
    new Map<
      string,
      { readonly displayName: string; readonly avatarUrl: null }
    >(),
);

vi.mock("@/hooks/identity/use-person-identity", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/identity/use-person-identity")
  >()),
  usePersonIdentityResolver: () => (userId: string) =>
    identityNames.get(userId) ?? null,
}));

afterEach(() => {
  cleanup();
  coolAllEpics();
  identityNames.clear();
});

function threadMarks(answerLoaded: boolean): CourierThreadMarks {
  return {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: answerLoaded
      ? new Map([[ANSWER_ID, { at: 10, label: "12:00 AM" }]])
      : new Map(),
    afterRunEnd: new Set(),
    group: true,
    botFace: true,
    authorStart: new Set(),
    otherPersonRows: new Map([[ANSWER_ID, OWNER_ID]]),
    cardRunTime: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };
}

function replyRow(): ChatMessage {
  const quote = courierReplyQuoteNode({
    author: "You",
    text: "US dollars",
    quoted: { kind: "message", messageId: ANSWER_ID },
  });
  const ownWords: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text: "Thanks, that works." }],
  };
  return {
    ...row("owner-reply", "user", []),
    content: "You\nUS dollars\nThanks, that works.",
    structuredContent: { type: "doc", content: [quote, ownWords] },
    sentAt: 30,
    senderUserId: OWNER_ID,
  };
}

function renderReply(answerLoaded: boolean): void {
  const answer = answerRow("q1", 10);
  const reply = replyRow();
  render(
    <ChatExpansionTestProviders tileInstanceId="answer-reply-quote-author">
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider>
          <CourierSkinContext value>
            <CourierThreadContext value={threadMarks(answerLoaded)}>
              <BotChat
                session={openBotSession("Helper")}
                botName="Helper"
                jump={() => undefined}
                messages={[answer, reply]}
                transcriptWindow={null}
              >
                <UserMessageBody actions={null} message={reply} />
              </BotChat>
            </CourierThreadContext>
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>,
  );
}

describe("a reply quoting another person's answer", () => {
  it("shows the answerer's current name from the conversation marks", () => {
    identityNames.set(OWNER_ID, {
      displayName: "Priya Owner",
      avatarUrl: null,
    });
    renderReply(true);

    expect(screen.getByTestId("courier-bubble-quote").textContent).toContain(
      "Priya Owner",
    );
  });

  it("keeps the stored author fallback while the answer row is unloaded", () => {
    renderReply(false);

    expect(screen.getByTestId("courier-bubble-quote").textContent).toContain(
      "Teammate",
    );
  });
});
