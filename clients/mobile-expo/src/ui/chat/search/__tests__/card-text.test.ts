import "../../../task/__tests__/storage";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import { describe, expect, it } from "vitest";
import { cardTexts } from "../card-text";

/** Every word the card offers to find, in one string. */
function words(segment: MessageSegment): string {
  return cardTexts(segment).join("\n");
}

describe("cardTexts", () => {
  it("finds an answered question by what was asked and answered", () => {
    const found = words({
      id: "question",
      kind: "interview",
      status: "completed",
      toolName: null,
      questions: [
        {
          questionId: "q",
          question: "Which branch?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: true,
        },
      ],
      answers: [
        {
          questionId: "q",
          question: "Which branch?",
          values: ["the release one"],
          notes: null,
          selection: null,
        },
      ],
      draftAnswers: [],
      outcome: "answered",
      settlement: null,
      error: null,
      delivery: null,
      forkedWithoutAnswer: false,
    });
    expect(found).toContain("Which branch?");
    expect(found).toContain("the release one");
  });

  it("finds a decided approval by its call and the reason given", () => {
    const found = cardTexts({
      id: "approval",
      kind: "approval",
      toolName: "Bash",
      description: null,
      inputSummary: "rm -r build",
      inputDetail: null,
      decision: { approved: false, reason: "Keep the cache" },
    });
    expect(found).toEqual([
      expect.stringContaining("rm -r build"),
      "Keep the cache",
    ]);
  });

  it("finds an error by its code and message", () => {
    const found = words({
      id: "error",
      kind: "error",
      message: "The stream closed early",
      recoverable: false,
      code: "STREAM_CLOSED",
      failure: null,
      hostTimestamp: null,
    });
    expect(found).toContain("STREAM_CLOSED");
    expect(found).toContain("The stream closed early");
  });

  it("finds a secret request by its name and reason, never by a value", () => {
    const segment: ToolSegment = {
      id: "secret",
      kind: "tool",
      toolName: "request_secret",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: null,
      managedCommand: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      status: "completed",
      isStreaming: false,
      endState: null,
      stopped: false,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      startedAt: 1,
      durationMs: null,
      parentId: null,
      imageResults: [],
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      request: {
        requestId: "request",
        input: null,
        secret: { name: "DEPLOY_KEY", reason: "To publish the build" },
        settlement: {
          outcome: "answered",
          at: 2,
          by: "owner",
          answers: [
            { fieldId: "value", value: { optionIds: [], text: "hunter2" } },
          ],
          note: null,
        },
      },
    };
    expect(cardTexts(segment)).toEqual(["DEPLOY_KEY", "To publish the build"]);
  });
});
