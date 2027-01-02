import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  requestAnswerPlacements,
  withoutHiddenRequestAnswers,
} from "@/components/chat/segments/request-answer-links";
import {
  clearCourierReply,
  readCourierReply,
} from "@/stores/courier/courier-reply-store";
import {
  answerRow,
  askingRow,
  seatAskingBlock,
  withScope,
  type RequestAnswerScope,
} from "@/components/chat/__tests__/request-answer-fixtures";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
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
const THREAD_ID = "answer-thread";
const SCOPE: CourierChatScope = {
  taskId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  botChatId: REQUEST_IDS.chatId,
  botName: "Helper",
  botTitle: null,
  canCreateThread: true,
};
const QUESTION = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: null,
    options: [plainOption("usd", "US dollars")],
  }),
]);
const USD_ANSWER = settlement({
  answers: [{ fieldId: "currency", value: { optionIds: ["usd"], text: null } }],
});
const ANSWERED_STAMP = stampOf("q1", QUESTION, USD_ANSWER);
const threadCalls = vi.hoisted(() => ({ createBotThread: vi.fn() }));
const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/lib/bots-in-tasks/start-thread", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/start-thread")
  >()),
  createBotThread: threadCalls.createBotThread,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  warmEpic(REQUEST_IDS.epicId, [
    chatProjection(REQUEST_IDS.chatId, {
      title: SCOPE.botName,
      userId: "viewer",
      hostId: SCOPE.hostId,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer action task did not open");
  handleHostIds.set(handle, SCOPE.hostId);
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  seatRequests(session, OWNER_ACCESS, []);
  threadCalls.createBotThread.mockClear();
});

afterEach(() => {
  cleanup();
  clearCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId });
  coolAllEpics();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

function answerActionScope(courier: boolean): RequestAnswerScope {
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer action task is not open");
  return {
    kind: "courier",
    value: SCOPE,
    skin: courier,
    epicSession: handle,
  };
}

function renderAnswer(id: string, courier: boolean): void {
  render(
    withScope(
      <UserMessageBody actions={null} message={answerRow(id, NOW + 10)} />,
      answerActionScope(courier),
    ),
  );
}

describe("question answer bubble actions", () => {
  it("offers Reply, Create thread and Copy text without edit, reaction or details", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    renderAnswer("q1", true);

    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create thread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "React" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Message details" }),
    ).toBeNull();
  });

  it("arms a reply with the answer words and answer message quote", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    expect(
      readCourierReply({ hostId: "host-a", chatId: REQUEST_IDS.chatId }),
    ).toEqual({
      author: "You",
      text: "US dollars",
      quoted: { kind: "message", messageId: "request-answer:q1" },
    });
  });

  it("starts a thread at the answer message with its displayed words and sent time", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    expect(threadCalls.createBotThread).toHaveBeenCalledWith(
      SCOPE.taskId,
      SCOPE.botChatId,
      {
        messageId: "request-answer:q1",
        at: NOW + 10,
        text: "US dollars",
        from: "person",
      },
    );
  });

  it("offers Open thread and keeps the chip for the viewer's existing answer thread", () => {
    const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
    if (handle === null) throw new Error("The answer action task is not open");
    const thread = chatProjection(THREAD_ID, {
      parentId: SCOPE.botChatId,
      threadOf: SCOPE.botChatId,
      anchorMessageId: "request-answer:q1",
      ownedByViewer: true,
      userId: "viewer",
      hostId: SCOPE.hostId,
    });
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        allIds: [...state.chats.allIds, THREAD_ID],
        byId: { ...state.chats.byId, [THREAD_ID]: thread },
      },
    }));
    seatAskingBlock(session, ANSWERED_STAMP, null);
    renderAnswer("q1", true);

    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    expect(screen.getByTestId("courier-thread-chip")).toBeTruthy();
  });

  it("uses the unanswered verdict as the reply text", () => {
    seatAskingBlock(
      session,
      stampOf("q1", QUESTION, settlement({ outcome: "skipped" })),
      null,
    );
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    expect(
      readCourierReply({ hostId: "host-a", chatId: REQUEST_IDS.chatId })?.text,
    ).toBe("Skipped");
  });

  it("shows a left out question in the answer bubble", () => {
    const fields = questionInput("Deploy", [
      choiceField("region", {
        label: "Region",
      }),
      choiceField("theme", { label: "Theme" }),
    ]);
    const partial = settlement({
      outcome: "answered",
      answers: [{ fieldId: "region", value: { optionIds: ["a"], text: null } }],
    });
    seatAskingBlock(session, stampOf("q1", fields, partial), null);
    renderAnswer("q1", true);

    const bubble = document.querySelector("[data-courier-bubble-box]");
    expect(bubble?.textContent).toContain("Option A");
    expect(bubble?.textContent).toContain("Not answered");
  });
});

describe("answers without question actions", () => {
  it("offers no actions for permission or secret answers", () => {
    for (const [id, stamp] of [
      ["p1", stampOf("p1", null, settlement({ outcome: "allowedOnce" }))],
      [
        "s1",
        {
          ...stampOf("s1", null, settlement({ outcome: "provided" })),
          secret: { name: "TOKEN", reason: "Sign in" },
        },
      ],
    ] as const) {
      seatAskingBlock(session, stamp, null);
      const { unmount } = render(
        withScope(
          <UserMessageBody actions={null} message={answerRow(id, NOW + 10)} />,
          answerActionScope(true),
        ),
      );
      expect(document.querySelector("[data-courier-bubble-box]")).toBeNull();
      expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Create thread" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
      unmount();
    }
  });

  it("offers no actions while the asking block is unloaded", () => {
    renderAnswer("q1", true);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  });

  it("offers no actions in detailed view", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    renderAnswer("q1", false);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  });

  it("does not render an answer bubble immediately after its request", () => {
    const rows = [askingRow("q1", "q1", USD_ANSWER), answerRow("q1", NOW + 10)];
    const visible = withoutHiddenRequestAnswers(
      rows,
      requestAnswerPlacements(rows, null),
    );

    expect(() =>
      render(
        withScope(
          <>
            {visible.map((message) => (
              <UserMessageBody
                key={message.id}
                actions={null}
                message={message}
              />
            ))}
          </>,
          answerActionScope(true),
        ),
      ),
    ).not.toThrow();
    expect(document.querySelector("[data-request-answer]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });
});
