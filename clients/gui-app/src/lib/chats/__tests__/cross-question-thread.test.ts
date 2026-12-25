import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { openAssistantMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";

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

const interview = openAssistantMessageSchema.parse({
  role: "assistant",
  messageId: "m1",
  startedAt: 122,
  sender: {
    type: "agent",
    harnessId: "claude",
    agentId: "claude",
    displayName: "Claude",
    reply: { expectsReply: false },
    inReplyTo: null,
  },
  blocks: [
    {
      blockId: "block-1",
      type: "interview",
      status: "streaming",
      timestamp: 456,
      toolName: "AskUserQuestion",
      title: "Need input",
      description: "One decision is required.",
      questions: [
        {
          questionId: null,
          question: "Enable caching?",
          header: "Staging",
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
        {
          questionId: null,
          question: "Enable caching?",
          header: "Production",
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [
        {
          questionId: null,
          question: "Enable caching?",
          values: ["Yes"],
          notes: null,
          selection: {
            questionIndex: 0,
            optionIndices: [],
            optionLabels: [],
            customText: "Yes",
          },
        },
        {
          questionId: null,
          question: "Enable caching?",
          values: ["No"],
          notes: null,
          selection: {
            questionIndex: 1,
            optionIndices: [],
            optionLabels: [],
            customText: "No",
          },
        },
      ],
      error: null,
      metadata: null,
      outcome: null,
      draftAnswers: [],
      settlement: null,
      diagnostics: [],
      delivery: null,
      settlementExtensions: {},
    },
  ],
  timestamp: 457,
  turnId: "turn-1",
  usage: null,
  reasoningEffort: null,
  serviceTier: null,
  envCredentialVar: null,
  imageResolutions: [],
});
const input = {
  taskId: "task",
  chatId: "bot",
  hostId: "host",
  messages: [interview],
  assistantMessageId: "m1",
  interviewBlockId: "block-1",
  worktreeIntent: null,
};

const BOT_FORK_SOURCE = {
  boundary: "assistantMessage",
  sourceChatId: "bot",
  assistantMessageId: "m1",
  interviewBlockId: "block-1",
  carriedInterviews: "settled",
  sourceOwnerUserId: null,
};

const THREAD_INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
    },
  ],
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
  it("anchors a thread in the bot chat, quotes the question and forks the card", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(crossQuestionInThread(input)).toBe(true);
    expect(mocks.createWithDraft).toHaveBeenCalledWith(
      "task",
      "bot",
      {
        messageId: "block-1",
        at: 456,
        text: "Enable caching?\nEnable caching?",
        from: "bot",
      },
      {
        draft: {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Staging: Enable caching?" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Answer: Yes" }],
            },
            { type: "paragraph" },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Production: Enable caching?" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Answer: No" }],
            },
          ],
        },
        fork: {
          forkSource: BOT_FORK_SOURCE,
          worktreeIntent: null,
          titlePrefix: "Cross Question",
        },
        startMessage: null,
      },
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("in a thread forks that thread, unanchored, with the thread's visible workspace", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(
      crossQuestionInThread({
        ...input,
        chatId: "thread",
        worktreeIntent: THREAD_INTENT,
      }),
    ).toBe(true);
    expect(mocks.createWithDraft).toHaveBeenCalledWith(
      "task",
      "bot",
      null,
      expect.objectContaining({
        fork: {
          forkSource: { ...BOT_FORK_SOURCE, sourceChatId: "thread" },
          worktreeIntent: THREAD_INTENT,
          titlePrefix: "Cross Question",
        },
      }),
    );
  });
  it("sends no workspace for a fork of the bot's own chat, whatever it shows", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    crossQuestionInThread({ ...input, worktreeIntent: THREAD_INTENT });
    expect(mocks.createWithDraft).toHaveBeenCalledWith(
      "task",
      "bot",
      expect.anything(),
      expect.objectContaining({
        fork: {
          forkSource: BOT_FORK_SOURCE,
          worktreeIntent: null,
          titlePrefix: "Cross Question",
        },
      }),
    );
  });
  it("returns false without creating a thread when the block is missing", () => {
    mocks.side.mockReturnValue({ kind: "thread", botChatId: "bot" });
    expect(crossQuestionInThread({ ...input, messages: [] })).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.createWithDraft).not.toHaveBeenCalled();
  });
});
