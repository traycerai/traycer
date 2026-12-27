import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  RequestAnswerPlacementsContext,
  requestAnswerPlacements,
  withoutHiddenRequestAnswers,
} from "@/components/chat/segments/request-answer-links";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
} from "@/components/courier/courier-time-label";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  answerRow,
  askingRow,
  row,
  seatAskingBlock,
  withScope,
} from "@/components/chat/__tests__/request-answer-fixtures";
import {
  choiceField,
  OWNER_ACCESS,
  openRequestSession,
  plainOption,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const NOW = 1_700_000_000_000;
const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));

import { RequestQuestionCard } from "@/components/chat/segments/request-question-card";

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const CURRENCY = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: null,
    options: [
      plainOption("orig", "Original currency"),
      plainOption("usd", "US dollars"),
    ],
  }),
]);

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  seatRequests(session, OWNER_ACCESS, []);
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

describe("the answer message Traycer sends the agent", () => {
  it("draws a question's answer as a person bubble with the question then the answer, never the model-facing words", () => {
    seatAskingBlock(
      session,
      stampOf(
        "q1",
        CURRENCY,
        settlement({
          answers: [
            { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
          ],
        }),
      ),
      null,
    );
    render(
      withScope(
        <UserMessageBody actions={null} message={answerRow("q1", null)} />,
        { kind: "attachment", value: SCOPE },
      ),
    );

    const bubble = document.querySelector("[data-request-answer]");
    expect(bubble?.textContent).toContain("Question from today");
    expect(bubble?.textContent).toContain("Currency");
    expect(bubble?.textContent).toContain("US dollars");
    expect(document.body.textContent).not.toContain("zebra-17");
    expect(screen.queryByText("From Traycer")).toBeNull();
  });

  it.each([
    ["allowedOnce", null, "Allowed once"],
    ["denied", "Too risky for prod", "Denied"],
  ] as const)(
    "draws a permission %s as the verdict, the command in a chip and any note",
    (outcome, note, verdict) => {
      seatAskingBlock(
        session,
        stampOf("p1", null, settlement({ outcome, note })),
        "psql -f 0042.sql",
      );
      render(
        withScope(
          <UserMessageBody actions={null} message={answerRow("p1", null)} />,
          { kind: "attachment", value: SCOPE },
        ),
      );

      const bubble = document.querySelector("[data-request-answer]");
      expect(bubble?.textContent).toContain("Permission from today");
      expect(bubble?.textContent).toContain(verdict);
      expect(bubble?.textContent).toContain("psql -f 0042.sql");
      if (note !== null) expect(bubble?.textContent).toContain(note);
      expect(document.body.textContent).not.toContain("zebra-17");
    },
  );

  it("draws a saved secret as 'Saved NAME' without any value", () => {
    seatAskingBlock(
      session,
      {
        ...stampOf("s1", null, settlement({ outcome: "provided" })),
        secret: { name: "STRIPE_KEY", reason: "Charge the card" },
      },
      null,
    );
    render(
      withScope(
        <UserMessageBody actions={null} message={answerRow("s1", null)} />,
        { kind: "attachment", value: SCOPE },
      ),
    );

    const bubble = document.querySelector("[data-request-answer]");
    expect(bubble?.textContent).toContain("Secret from today");
    expect(bubble?.textContent).toContain("Saved");
    expect(bubble?.textContent).toContain("STRIPE_KEY");
    expect(document.body.textContent).not.toContain("zebra-17");
  });

  it("shows its time in the bubble's corner after its words in a bot's conversation", () => {
    const sentAt = new Date(2026, 5, 10, 10, 30).getTime();
    seatAskingBlock(session, stampOf("p1", null, settlement({})), "ls");
    render(
      withScope(
        <CourierSkinContext value>
          <CourierThreadContext
            value={{
              dayBefore: new Map(),
              botBubbleTime: new Map(),
              personBubbleTime: new Map([
                [
                  answerRow("p1", null).id,
                  { at: sentAt, label: courierClockLabel(sentAt) },
                ],
              ]),
              afterRunEnd: new Set(),
              cardRunTime: new Map(),
              group: false,
              authorStart: new Set(),
              otherPersonRows: new Map(),
              unreadFrom: null,
              unreadReply: null,
              unreadCount: 0,
              unreadMore: false,
            }}
          >
            <UserMessageBody actions={null} message={answerRow("p1", null)} />
          </CourierThreadContext>
        </CourierSkinContext>,
        { kind: "attachment", value: SCOPE },
      ),
    );

    const time = screen.getByText(courierBubbleTimeLabel(sentAt, Date.now()));
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe(new Date(sentAt).toISOString());
    const words = screen.getByText("Permission from today", { exact: false });
    expect(
      words.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("parks a jump to the asking block when the up link is pressed", () => {
    seatAskingBlock(session, stampOf("p1", null, settlement({})), "ls");
    render(
      withScope(
        <UserMessageBody actions={null} message={answerRow("p1", null)} />,
        { kind: "attachment", value: SCOPE },
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Permission from today" }),
    );

    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    expect(parked?.target).toEqual({ kind: "block", blockId: "ask-block" });
  });
});

describe("which answer messages the transcript draws", () => {
  const person = settlement({ outcome: "allowedOnce", by: "owner" });

  it("drops an answer right after its request and keeps one with a row between", () => {
    const direct = [askingRow("a1", "r1", person), answerRow("r1", null)];
    const apart = [
      askingRow("a2", "r2", person),
      row("between", "user", []),
      answerRow("r2", null),
    ];

    expect(
      withoutHiddenRequestAnswers(
        direct,
        requestAnswerPlacements(direct, null),
      ),
    ).toEqual([direct[0]]);
    expect(
      withoutHiddenRequestAnswers(apart, requestAnswerPlacements(apart, null)),
    ).toEqual(apart);
  });

  it("treats a turn's trailing blank text as nothing between the request and its answer", () => {
    const asking = askingRow("a4", "r4", person);
    const rows = [
      {
        ...asking,
        segments: [
          ...asking.segments,
          {
            id: "a4-tail",
            kind: "text" as const,
            markdown: "\u200b",
            isStreaming: false,
          },
        ],
      },
      answerRow("r4", null),
    ];

    expect(
      withoutHiddenRequestAnswers(rows, requestAnswerPlacements(rows, null)),
    ).toEqual([rows[0]]);
  });

  it("drops an answer whose only rows in between are ones the bot view does not draw", () => {
    const asked = askingRow("a5", "r5", person);
    const decided = {
      ...asked,
      segments: asked.segments.map((segment) =>
        segment.kind === "approval"
          ? { ...segment, decision: { approved: true, reason: null } }
          : segment,
      ),
    };
    const rows = [
      decided,
      row("a5-prose", "assistant", [
        {
          id: "a5-prose-text",
          kind: "text",
          markdown: "Running it now.",
          isStreaming: false,
        },
      ]),
      answerRow("r5", null),
    ];
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: rows,
      judgingApprovalIds: new Set(),
    });

    expect(
      withoutHiddenRequestAnswers(drawn, requestAnswerPlacements(drawn, null)),
    ).toEqual([rows[0]]);
    expect(
      withoutHiddenRequestAnswers(rows, requestAnswerPlacements(rows, null)),
    ).toEqual(rows);
  });

  it("drops an answer for a request the host settled", () => {
    const rows = [
      askingRow("a3", "r3", settlement({ outcome: "autoAllowed", by: "host" })),
      row("between", "user", []),
      answerRow("r3", null),
    ];

    expect(
      withoutHiddenRequestAnswers(rows, requestAnswerPlacements(rows, null)),
    ).toEqual(rows.slice(0, 2));
  });
});

describe("a settled card's link down to the answer", () => {
  function settledCard(placement: "adjacent" | "apart" | "hidden"): ReactNode {
    return withScope(
      <RequestAnswerPlacementsContext.Provider
        value={new Map([["q1", placement]])}
      >
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(
            "q1",
            CURRENCY,
            settlement({
              answers: [
                {
                  fieldId: "currency",
                  value: { optionIds: ["usd"], text: null },
                },
              ],
            }),
          )}
        />
      </RequestAnswerPlacementsContext.Provider>,
      { kind: "attachment", value: SCOPE },
    );
  }

  it.each(["adjacent", "hidden"] as const)(
    "is absent when the answer is %s",
    (placement) => {
      render(settledCard(placement));
      expect(
        screen.queryByRole("button", { name: /answered today/ }),
      ).toBeNull();
    },
  );

  it("parks a jump to the answer message when the answer sits apart", () => {
    render(settledCard("apart"));

    fireEvent.click(screen.getByRole("button", { name: /answered today/ }));

    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    expect(parked?.target).toEqual({
      kind: "message",
      messageId: "request-answer:q1",
    });
  });
});
