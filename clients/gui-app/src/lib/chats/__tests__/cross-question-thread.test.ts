import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";

const mocks = vi.hoisted(() => ({
  side: vi.fn(),
  create: vi.fn(),
  createWithDraft: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/bots-in-tasks/start-thread", () => ({
  sideConversationOf: mocks.side,
  createBotThread: mocks.create,
  createBotThreadWithDraft: mocks.createWithDraft,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));
import { crossQuestionInThread } from "@/lib/chats/cross-question-thread";

// The exercised code reads only role, blocks, and the interview block fields.
const interview = {
  role: "assistant",
  messageId: "m1",
  timestamp: 123,
  blocks: [
    {
      blockId: "block-1",
      type: "interview",
      timestamp: 456,
      questions: [
        {
          questionId: "q1",
          question: "Why?",
          header: "Reason",
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [],
    },
  ],
} as unknown as OpenMessage;
const input = {
  taskId: "task",
  chatId: "bot",
  hostId: "host",
  messages: [interview],
  interviewBlockId: "block-1",
};

describe("cross question thread routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it("returns false for a fork route", () => {
    mocks.side.mockReturnValue({ kind: "fork" });
    expect(crossQuestionInThread(input)).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.createWithDraft).not.toHaveBeenCalled();
  });
  it("toasts a refusal and handles the action", () => {
    mocks.side.mockReturnValue({ kind: "refused", message: "Unavailable" });
    expect(crossQuestionInThread(input)).toBe(true);
    expect(mocks.error).toHaveBeenCalledWith("Unavailable");
  });
  it("anchors a thread in the bot chat and passes the quoted draft", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(crossQuestionInThread(input)).toBe(true);
    expect(mocks.createWithDraft).toHaveBeenCalledWith(
      "task",
      "bot",
      { messageId: "block-1", at: 456, text: "Why?" },
      expect.objectContaining({ type: "blockquote" }),
    );
    expect(JSON.stringify(mocks.createWithDraft.mock.calls[0][3])).toContain(
      "Reason: Why?",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("starts a sibling thread when asked from an existing thread", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(crossQuestionInThread({ ...input, chatId: "thread" })).toBe(true);
    expect(mocks.createWithDraft).toHaveBeenCalledWith(
      "task",
      "bot",
      null,
      expect.anything(),
    );
  });
  it("creates an unanchored thread without a draft when the block is missing", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(crossQuestionInThread({ ...input, messages: [] })).toBe(true);
    expect(mocks.create).toHaveBeenCalledWith("task", "bot", {
      messageId: "block-1",
      at: null,
      text: "",
    });
    expect(mocks.createWithDraft).not.toHaveBeenCalled();
  });
});
