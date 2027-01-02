import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { questionReplyText } from "@/components/chat/segments/request-question-values";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import {
  courierReplyQuoteFirstBlock,
  courierReplyQuoteNode,
  courierReplyQuoteOf,
} from "@/components/courier/courier-reply-quote";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  buildReplyQuoteIndex,
  replyQuoteLandingId,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { model } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { MessageSegment } from "@/stores/composer/chat-store";
import {
  clearCourierReply,
  readCourierReply,
} from "@/stores/courier/courier-reply-store";

const mockState = vi.hoisted<{
  handle: ChatSessionStoreHandle | null;
}>(() => ({ handle: null }));

// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => mockState.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/chat/composer/picker/use-mention-items", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/chat/composer/picker/use-mention-items")
  >("@/components/chat/composer/picker/use-mention-items")),
  useMentionItems: () => undefined,
}));

const ATTACHMENT_SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const COURIER_SCOPE: CourierChatScope = {
  taskId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  botChatId: REQUEST_IDS.chatId,
  botName: "Release helper",
  botTitle: "Release helper",
  canCreateThread: false,
};

function questionToolSegment(
  blockId: string,
  requestId: string,
  settled: ChatRequestSettlement | null,
): Extract<MessageSegment, { kind: "tool" }> {
  const input = questionInput("Artifact export across two windows", [
    choiceField("pairing", {
      label: "Should we build the connection pairing now?",
    }),
  ]);
  return {
    id: blockId,
    kind: "tool",
    toolName: "traycer_request_input",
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
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1_700_000_000_000,
    durationMs: null,
    parentId: null,
    request: stampOf(requestId, input, settled),
  };
}

function settledInterviewSegment(
  blockId: string,
): Extract<MessageSegment, { kind: "interview" }> {
  return {
    id: blockId,
    kind: "interview",
    status: "completed",
    toolName: null,
    questions: [
      {
        questionId: "q1",
        question: "Which currency?",
        header: null,
        options: [
          { label: "Euro", description: null, preview: null },
          { label: "US dollars", description: null, preview: null },
        ],
        multiSelect: false,
        allowsCustomAnswer: null,
      },
    ],
    answers: [],
    draftAnswers: [],
    outcome: "skipped",
    settlement: null,
    error: null,
    delivery: null,
    forkedWithoutAnswer: false,
  };
}

function renderBody(
  segments: ReadonlyArray<MessageSegment>,
  options: {
    readonly courierSkin: boolean;
    readonly scope: CourierChatScope | null;
  },
): void {
  render(
    <TooltipProvider>
      <ChatExpansionTestProviders tileInstanceId="tile-1">
        <ChatAttachmentScopeContext.Provider value={ATTACHMENT_SCOPE}>
          <CourierSkinContext value={options.courierSkin}>
            <CourierChatScopeContext value={options.scope}>
              <AssistantMessageBody
                segments={segments}
                backgroundToolBlockIds={new Set()}
                runState={null}
                messageId="assistant-1"
                workingVerbSeed="seed-1"
                elapsedStartedAt={1_700_000_000_000}
                turnHasOnlyAutonomousResumeSegments={false}
                autonomousResumeOwed={false}
                foldedBackgroundEvents={[]}
                showCompletionFooter={false}
                pausedDurationMs={0}
                pausedSinceMs={null}
                completedAt={1_700_000_000_000}
                stopped={null}
                meta={null}
                turnId="turn-1"
                manualRungAnchorId={null}
                routingSettledNoticeId={null}
                nextStepActions={null}
                forkAction={null}
                interviewDeliveryRetry={null}
                part={null}
              />
            </CourierChatScopeContext>
          </CourierSkinContext>
        </ChatAttachmentScopeContext.Provider>
      </ChatExpansionTestProviders>
    </TooltipProvider>,
  );
}

let session: RequestSession;

beforeEach(() => {
  session = openRequestSession(true);
  mockState.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockState.handle = null;
  clearCourierReply({
    hostId: COURIER_SCOPE.hostId,
    chatId: COURIER_SCOPE.chatId,
  });
});

describe("questionReplyText", () => {
  it("formats title and field labels as separate paragraphs without duplicating a matching single label", () => {
    expect(
      questionReplyText({
        title: "Artifact export",
        fields: [{ label: "Build pairing now?" }],
      }),
    ).toBe("Artifact export\n\nBuild pairing now?");

    expect(
      questionReplyText({
        title: null,
        fields: [{ label: "Build pairing now?" }],
      }),
    ).toBe("Build pairing now?");

    expect(
      questionReplyText({
        title: "Build pairing now?",
        fields: [{ label: "Build pairing now?" }],
      }),
    ).toBe("Build pairing now?");

    expect(
      questionReplyText({
        title: "Scope",
        fields: [{ label: "First?" }, { label: "Second?" }],
      }),
    ).toBe("Scope\n\nFirst?\n\nSecond?");

    expect(questionReplyText({ title: "  ", fields: [] })).toBe("Question");
  });
});

describe("Courier question card reply actions", () => {
  it("arms a block reply for an open question card without settling it, and round-trips through quote lookup", () => {
    const segment = questionToolSegment("block-q-open", "req-open", null);
    const live = inputRequest(
      "req-open",
      questionInput("Artifact export across two windows", [
        choiceField("pairing", {
          label: "Should we build the connection pairing now?",
        }),
      ]),
      {},
    );
    seatRequests(session, OWNER_ACCESS, [live]);

    renderBody([segment], { courierSkin: true, scope: COURIER_SCOPE });

    const sentBefore = session.sent.length;
    const line = screen.getByTestId("courier-bubble-line");
    expect(
      within(line).getByRole("button", { name: "Copy text" }),
    ).toBeDefined();
    fireEvent.click(within(line).getByRole("button", { name: "Reply" }));

    const reply = readCourierReply({
      hostId: COURIER_SCOPE.hostId,
      chatId: COURIER_SCOPE.chatId,
    });
    expect(reply).toEqual({
      author: "Release helper",
      text: "Artifact export across two windows\n\nShould we build the connection pairing now?",
      quoted: { kind: "block", blockId: "block-q-open" },
    });
    expect(session.sent.slice(sentBefore)).toEqual([]);

    if (reply === null) throw new Error("expected reply");
    const parsed = courierReplyQuoteOf(
      { type: "doc", content: [courierReplyQuoteNode(reply)] },
      COURIER_SCOPE.botName,
    );
    expect(parsed).not.toBeNull();
    if (parsed === null) throw new Error("expected parsed quote");
    expect(courierReplyQuoteFirstBlock(parsed)).toBe(
      "Artifact export across two windows",
    );
    expect(parsed.quoted).toEqual({ kind: "block", blockId: "block-q-open" });

    const index = buildReplyQuoteIndex(
      [{ ...model("assistant-1"), segments: [segment] }],
      null,
    );
    expect(
      replyQuoteLandingId({ kind: "block", blockId: "block-q-open" }, index),
    ).toBe("block-q-open");
  });

  it("arms a block reply for a settled question card", () => {
    const segment = questionToolSegment(
      "block-q-settled",
      "req-settled",
      settlement({ outcome: "skipped" }),
    );

    renderBody([segment], { courierSkin: true, scope: COURIER_SCOPE });

    fireEvent.click(
      within(screen.getByTestId("courier-bubble-line")).getByRole("button", {
        name: "Reply",
      }),
    );

    expect(
      readCourierReply({
        hostId: COURIER_SCOPE.hostId,
        chatId: COURIER_SCOPE.chatId,
      }),
    ).toEqual({
      author: "Release helper",
      text: "Artifact export across two windows\n\nShould we build the connection pairing now?",
      quoted: { kind: "block", blockId: "block-q-settled" },
    });
  });

  it("arms a block reply for a legacy settled interview card", () => {
    renderBody([settledInterviewSegment("block-iv-1")], {
      courierSkin: true,
      scope: COURIER_SCOPE,
    });

    fireEvent.click(
      within(screen.getByTestId("courier-bubble-line")).getByRole("button", {
        name: "Reply",
      }),
    );

    expect(
      readCourierReply({
        hostId: COURIER_SCOPE.hostId,
        chatId: COURIER_SCOPE.chatId,
      }),
    ).toEqual({
      author: "Release helper",
      text: "Which currency?",
      quoted: { kind: "block", blockId: "block-iv-1" },
    });
  });

  it("renders no hover action strip outside Courier view or without a Courier scope", () => {
    const segment = questionToolSegment(
      "block-q-plain",
      "req-plain",
      settlement({ outcome: "skipped" }),
    );

    renderBody([segment], { courierSkin: false, scope: COURIER_SCOPE });
    expect(screen.queryByTestId("courier-bubble-line")).toBeNull();
    cleanup();

    renderBody([segment], { courierSkin: true, scope: null });
    expect(screen.queryByTestId("courier-bubble-line")).toBeNull();
  });
});
