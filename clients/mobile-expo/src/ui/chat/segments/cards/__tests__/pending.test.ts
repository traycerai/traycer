import "../../../../../live/__tests__/browser-globals";
import { describe, expect, it, vi } from "vitest";
import {
  interviewBlockSchema,
  type InterviewBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import type { DraftAnswer } from "@/components/chat/segments/pending-interview/interview-draft";
import { openRequestSession } from "@/stores/chats/__tests__/request-test-support";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { turnRecord } from "../../../../../live/sample/records";
import {
  interviewAnswers,
  isAnswerable,
  pendingInterview,
  stuckInterviews,
} from "../pending";

// The card hooks beside this logic reach React Native.
vi.mock("../../context", () => ({}));
vi.mock("../session", () => ({}));

const fresh = openRequestSession(true).handle.store.getState();

function chatState(overrides: Partial<ChatSessionState>): ChatSessionState {
  return { ...fresh, ...overrides };
}

function interview(
  blockId: string,
  status: InterviewBlock["status"],
): InterviewBlock {
  return interviewBlockSchema.parse({
    type: "interview",
    blockId,
    status,
    timestamp: 1,
    toolName: null,
    title: null,
    description: null,
    questions: [],
    answers: [],
    error: null,
    metadata: null,
  });
}

function waiting(
  ...blockIds: readonly string[]
): ChatSessionState["pendingInterviews"] {
  return blockIds.map((blockId, index) => ({ blockId, requestedAt: index }));
}

function derived(
  interviewAnswerability: NonNullable<
    ChatSessionState["transcriptDerived"]
  >["interviewAnswerability"],
): ChatSessionState["transcriptDerived"] {
  return {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability,
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
}

describe("pendingInterview", () => {
  const older = turnRecord("older", 1, 2, [interview("first", "streaming")]);
  const newer = turnRecord("newer", 3, 4, [interview("second", "streaming")]);

  it("takes the newest waiting question across turns", () => {
    const state = chatState({
      messages: [older, newer],
      pendingInterviews: waiting("first", "second"),
    });
    expect(pendingInterview(state)?.blockId).toBe("second");
  });

  it("prefers the live turn over persisted ones", () => {
    const state = chatState({
      messages: [older],
      liveAssistantMessage: {
        turnId: "live",
        sender: newer.sender,
        blocks: [interview("live-question", "streaming")],
        startedAt: 5,
        timestamp: 5,
        reasoningEffort: null,
        serviceTier: null,
        blocksVersion: 1,
        imageResolutions: [],
        imageResolutionsVersion: 0,
      },
      pendingInterviews: waiting("first", "live-question"),
    });
    expect(pendingInterview(state)?.blockId).toBe("live-question");
  });

  it("passes over a question the host no longer waits on", () => {
    const state = chatState({
      messages: [older, newer],
      pendingInterviews: waiting("first"),
    });
    expect(pendingInterview(state)?.blockId).toBe("first");
  });

  it("passes over a question already settled while still listed", () => {
    const state = chatState({
      messages: [
        older,
        turnRecord("done", 3, 4, [interview("second", "completed")]),
      ],
      pendingInterviews: waiting("first", "second"),
    });
    expect(pendingInterview(state)?.blockId).toBe("first");
  });
});

describe("stuckInterviews", () => {
  it("lists questions no row shows, oldest first", () => {
    const state = chatState({
      messages: [turnRecord("turn", 1, 2, [interview("shown", "streaming")])],
      pendingInterviews: [
        { blockId: "later", requestedAt: 30 },
        { blockId: "shown", requestedAt: 5 },
        { blockId: "earlier", requestedAt: 10 },
      ],
    });
    expect(stuckInterviews(state)).toBe("earlier\nlater");
  });

  it("trusts the host's word on rows a windowed transcript has not read", () => {
    const state = chatState({
      pendingInterviews: waiting("unread", "rowless", "unjudged"),
      transcriptDerived: derived([
        { blockId: "unread", ordinal: 4 },
        { blockId: "rowless", ordinal: null },
      ]),
    });
    expect(stuckInterviews(state)).toBe("rowless");
  });
});

function question(
  questionId: string,
  allowsCustomAnswer: boolean,
  labels: readonly string[],
): InterviewQuestion {
  return {
    questionId,
    question: `Question ${questionId}`,
    header: null,
    options: labels.map((label) => ({
      label,
      description: null,
      preview: null,
    })),
    multiSelect: true,
    allowsCustomAnswer,
  };
}

describe("isAnswerable", () => {
  it("needs an option or free text on every question", () => {
    expect(isAnswerable([])).toBe(false);
    expect(isAnswerable([question("open", true, [])])).toBe(true);
    expect(
      isAnswerable([question("open", true, []), question("closed", false, [])]),
    ).toBe(false);
  });
});

describe("interviewAnswers", () => {
  const picked: DraftAnswer = {
    selected: new Set([1]),
    selectionEvidenceExact: true,
    otherText: " Another ",
    otherSelected: true,
  };

  it("records a custom answer beside the tapped options", () => {
    const [answer] = interviewAnswers(
      [question("q", true, ["One", "Two"])],
      [picked],
    );
    expect(answer.values).toEqual(["Two", "Another"]);
    expect(answer.selection).toEqual({
      questionIndex: 0,
      optionIndices: [1],
      optionLabels: ["Two"],
      customText: "Another",
    });
  });

  it("drops free text a question cannot carry", () => {
    const [answer] = interviewAnswers(
      [question("q", false, ["One", "Two"])],
      [picked],
    );
    expect(answer.values).toEqual(["Two"]);
    expect(answer.selection?.customText).toBeNull();
  });

  it("claims no tapped options for a restored draft it cannot prove", () => {
    const [answer] = interviewAnswers(
      [question("q", true, ["One", "Two"])],
      [{ ...picked, selectionEvidenceExact: false }],
    );
    expect(answer.values).toEqual(["Two", "Another"]);
    expect(answer.selection).toBeNull();
  });

  it("ignores an option the question no longer has", () => {
    const [answer] = interviewAnswers(
      [question("q", true, ["One"])],
      [{ ...picked, otherSelected: false }],
    );
    expect(answer.values).toEqual([]);
    expect(answer.selection).toBeNull();
  });

  it("sends an empty answer for a question with no draft", () => {
    const answers = interviewAnswers(
      [question("q", true, ["One", "Two"]), question("r", true, ["One"])],
      [picked],
    );
    expect(answers[1]).toEqual({
      questionId: "r",
      question: "Question r",
      values: [],
      notes: null,
      selection: null,
    });
  });
});
