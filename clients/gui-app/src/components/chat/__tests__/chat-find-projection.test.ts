import { dashboardPreviewConversation } from "@/components/chat/__tests__/dashboard-preview-conversation";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { answerRow } from "@/components/chat/__tests__/request-answer-fixtures";
import {
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { chatFindA2ASendBodyUnitId } from "@/components/chat/chat-find-projection";
import {
  buildChatFindRows,
  buildSubagentChatFindRows,
  chatFindSubagentChatResultUnitId,
  chatFindSubagentChatTaskUnitId,
  subagentChatFindRowId,
  chatFindActivityGroupChildHeaderUnitId,
  chatFindActivityGroupSummaryUnitId,
  chatFindMessageContentUnitId,
  chatFindSegmentUnitId,
  chatFindBackgroundCommandUnitId,
  chatFindSubagentBodyUnitId,
  chatFindSubagentHeaderUnitId,
  chatFindSubagentResultUnitId,
  type ChatFindRow,
} from "@/components/chat/chat-find";
import {
  deriveA2ASendCollapsibleKey,
  deriveActivityGroupRenderId,
  deriveInterviewCollapsibleKey,
  derivePromotedSubagentRenderId,
  deriveSubagentCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { formatAbsoluteDateTime } from "@/lib/relative-time";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type {
  ApprovalSegment,
  ChatMessage as ChatMessageModel,
  InterviewSegment,
  MessageSegment,
  SubagentChildSegment,
  SubagentSegment,
  TextSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { makeMessage } from "./chat-message-fixtures";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import { markCourierExchange } from "@/components/courier/courier-bot-exchanges";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import {
  persistedCompaction,
  REFUSED_COMPACTION_ERROR,
  renderedCompactionMessages,
} from "@/stores/chats/__tests__/rendered-compaction-fixture";

const TILE_INSTANCE_ID = "chat-find-test-tile";
const SUBAGENT_READING = {
  ...PLAIN_FIND_RENDERING,
  tileInstanceId: TILE_INSTANCE_ID,
};

describe("chat find projection of a drawn reply quote", () => {
  it("searches the strip and the person's words, but not the rest of the quote", () => {
    const message = {
      ...makeMessage(440, "user"),
      id: "reply-search",
      structuredContent: {
        type: "doc" as const,
        content: [
          courierReplyQuoteNode({
            author: "Release helper",
            text: "The deploy is green.\nRollback is ready if needed.",
            quoted: { kind: "message", messageId: "original" },
          }),
          {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text: "Thanks, ship it." }],
          },
        ],
      },
    };
    const draw = (candidate: ChatMessageModel) =>
      candidate.id === message.id
        ? {
            author: "Release helper",
            line: "The deploy is green.",
            rest: {
              type: "doc" as const,
              content: [
                {
                  type: "paragraph" as const,
                  content: [
                    { type: "text" as const, text: "Thanks, ship it." },
                  ],
                },
              ],
            },
          }
        : null;
    const project = (drawnReplyQuote: typeof draw | null) =>
      buildChatFindRows([message], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        drawnReplyQuote,
      })[0].units;

    expect(project(draw)).toEqual([
      expect.objectContaining({
        unitId: "message:reply-search:reply-quote",
        text: "Release helper\nThe deploy is green.",
      }),
      expect.objectContaining({
        unitId: "message:reply-search:content",
        text: "Thanks, ship it.",
      }),
    ]);
    expect(project(draw).some((unit) => unit.text.includes("Rollback"))).toBe(
      false,
    );
    expect(project(null).some((unit) => unit.text.includes("Rollback"))).toBe(
      true,
    );
  });
});

describe("chat find projection of a person's message", () => {
  const paragraphOf = (...content: JsonContent[]): JsonContent => ({
    type: "paragraph",
    content,
  });
  const words = (text: string): JsonContent => ({ type: "text", text });

  function contentText(
    block: JsonContent,
    isBotConversation: boolean,
  ): string | undefined {
    const message: ChatMessageModel = {
      ...makeMessage(1, "user"),
      structuredContent: { type: "doc", content: [block] },
    };
    return buildChatFindRows([message], TILE_INSTANCE_ID, new Set(), {
      ...PLAIN_FIND_RENDERING,
      isBotConversationRow: () => isBotConversation,
    })[0].units[0]?.text;
  }

  it("counts a file mention's name and not its folder", () => {
    const mention: JsonContent = {
      type: "mention",
      attrs: {
        contextType: "file",
        id: "secret-folder/target.ts",
        path: "secret-folder/target.ts",
        label: "secret-folder/target.ts",
      },
    };

    expect(contentText(paragraphOf(words("open "), mention), false)).toBe(
      "open target.ts",
    );
  });

  it("counts no list or quote marks", () => {
    const list: JsonContent = {
      type: "bulletList",
      content: [
        { type: "listItem", content: [paragraphOf(words("apple"))] },
        {
          type: "listItem",
          content: [
            { type: "blockquote", content: [paragraphOf(words("pear"))] },
          ],
        },
      ],
    };

    expect(contentText(list, false)).toBe("apple\npear");
  });

  it("counts only the blocks of a quote that the bubble draws", () => {
    const quote: JsonContent = {
      type: "blockquote",
      content: ["first", "second", "third"].map((line) =>
        paragraphOf(words(line)),
      ),
    };

    expect(contentText(quote, false)).toBe("first\nsecond\nthird");
    expect(contentText(quote, true)).toBe("first\nsecond");
  });

  it("reads a hard break and a newline inside a paragraph as a space", () => {
    const block = paragraphOf(
      words("over"),
      { type: "hardBreak" },
      words("the\nbreak"),
    );

    expect(contentText(block, false)).toBe("over the break");
  });
});

describe("a person's answer to a question", () => {
  const stamp = stampOf(
    "request-1",
    questionInput("Where should it go?", [
      {
        fieldId: "place",
        label: "Place",
        details: null,
        type: "text",
        options: [],
        allowsCustomAnswer: true,
        pick: null,
      },
    ]),
    settlement({
      answers: [
        { fieldId: "place", value: { optionIds: [], text: "The windowsill" } },
      ],
    }),
  );
  const asking: ChatMessageModel = {
    ...makeMessage(1, "assistant"),
    segments: [
      { ...sendTool("ask-1", ""), agentMessageSend: null, request: stamp },
    ],
  };
  const answerUnits = (rows: ReadonlyArray<ChatMessageModel>) =>
    buildChatFindRows(rows, TILE_INSTANCE_ID, new Set(), {
      ...PLAIN_FIND_RENDERING,
      isBotConversationRow: () => true,
    })
      .at(-1)
      ?.units.map((unit) => unit.text);

  it("is found by the words its bubble draws, not the ones sent to the agent", () => {
    expect(answerUnits([asking, answerRow("request-1", 5_000)])).toEqual([
      "Where should it go?\nThe windowsill",
    ]);
  });

  it("has no words while the question it answers is not loaded", () => {
    expect(answerUnits([answerRow("request-1", 5_000)])).toEqual([]);
  });
});

describe("chat find projection", () => {
  it("projects completed and errored terminal interviews from review fields", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [
        interviewSegment("interview-completed", "completed"),
        interviewSegment("interview-errored", "errored"),
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const completedQuestion = row.units.find(
      (unit) =>
        unit.unitId ===
        "interview:interview-completed:question:0:question-text",
    );
    const failedReason = row.units.find(
      (unit) => unit.unitId === "interview:interview-errored:block:reason",
    );

    expect(completedQuestion?.text).toBe("Where should this deploy?");
    expect(completedQuestion?.owningChain).toEqual([
      deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, "interview-completed"),
    ]);
    expect(failedReason?.text).toBe("Provider stopped");
    expect(
      row.units.some((unit) => unit.unitId.includes("answered_questions")),
    ).toBe(false);
  });

  it("keeps multiple question targets distinct and positional", () => {
    const segment: InterviewSegment = {
      ...interviewSegment("interview-multiple", "completed"),
      questions: [
        {
          questionId: "q1",
          question: "Where should this deploy?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
        {
          questionId: "q2",
          question: "Which region?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [
        {
          questionId: "q1",
          question: "Where should this deploy?",
          values: ["Staging"],
          notes: null,
          selection: null,
        },
        {
          questionId: "q2",
          question: "Which region?",
          values: ["us-east-1"],
          notes: null,
          selection: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [
        {
          ...makeMessage(3, "assistant"),
          segments: [segment],
        },
      ],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(
      row.units
        .filter((unit) => unit.unitId.includes(":question:"))
        .map((unit) => unit.unitId),
    ).toContain("interview:interview-multiple:question:0:question-text");
    expect(
      row.units
        .filter((unit) => unit.unitId.includes(":question:"))
        .map((unit) => unit.unitId),
    ).toContain("interview:interview-multiple:question:1:question-text");
    expect(rowSearchText(row)).toContain("Where should this deploy?");
    expect(rowSearchText(row)).toContain("Which region?");
  });

  it("projects the names on a line in a bot's conversation", () => {
    const sent = markCourierExchange(sendTool("sent", "Check the build"), {
      direction: "sent",
      peers: ["thread-1"],
      messages: 1,
      failed: 0,
      failedPeers: [],
      messageId: null,
    });
    const assistant: ChatMessageModel = {
      ...makeMessage(1, "assistant"),
      segments: [sent],
    };
    const received = markCourierExchange(
      { ...makeMessage(2, "user"), content: "The build is green" },
      {
        direction: "received",
        peers: ["thread-1"],
        messages: 1,
        failed: 0,
        failedPeers: [],
        messageId: null,
      },
    );

    const rows = buildChatFindRows(
      [assistant, received],
      TILE_INSTANCE_ID,
      new Set(),
      {
        ...PLAIN_FIND_RENDERING,
        isBotConversationRow: () => true,
        courierNames: {
          ...PLAIN_FIND_RENDERING.courierNames,
          ofChat: () => "Release helper",
        },
      },
    );

    expect(
      rows.flatMap((row) => row.units).map((unit) => [unit.unitId, unit.text]),
    ).toEqual([
      [courierLineFindUnitId("sent"), "Release helper"],
      [courierLineFindUnitId(received.id), "Release helper"],
    ]);
  });

  it("projects what a skills line not drawn yet will say, and the skills it only counts", () => {
    const messages = projectCourierTranscript({
      messages: [
        {
          ...makeMessage(1, "assistant"),
          segments: ["notes", "drafts"].map((skillId) => ({
            ...sendTool(skillId, ""),
            agentMessageSend: null,
            skillChange: {
              operation: "update",
              environmentId: "env-1",
              skillId,
              version: `${skillId}-v2`,
              name: skillId,
              waiting: false,
            },
          })),
        },
      ],
      judgingApprovalIds: new Set(),
      exchangePeers: new Map(),
    });

    const text = rowSearchText(
      buildChatFindRows(messages, TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        isBotConversationRow: () => true,
      })[0],
    );

    for (const words of ["Updated", "2 skills", "notes", "drafts"])
      expect(text).toContain(words);
  });

  it("projects every rendered interview field under the card's owning chain", () => {
    const segment: InterviewSegment = {
      ...interviewSegment("interview-all-fields", "errored"),
      questions: [
        {
          questionId: "q-options",
          question: "Which environment?",
          header: "Environment",
          options: [
            {
              label: "Staging",
              description: "Shared test environment",
              preview: "No production traffic",
            },
          ],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
        {
          questionId: "q-text",
          question: "What should the release note say?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
        {
          questionId: "q-draft",
          question: "What should remain a draft?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [
        {
          questionId: "q-options",
          question: "Which environment?",
          values: ["Custom environment"],
          notes: "Only after approval",
          selection: {
            questionIndex: 0,
            optionIndices: [],
            optionLabels: [],
            customText: "Custom environment",
          },
        },
        {
          questionId: "q-text",
          question: "What should the release note say?",
          values: ["Ship carefully"],
          notes: "Mention the migration",
          selection: null,
        },
        {
          questionId: "missing-question",
          question: "Which unknown question?",
          values: ["Fallback value"],
          notes: "Fallback note",
          selection: null,
        },
      ],
      draftAnswers: [
        {
          questionId: "q-draft",
          question: "What should remain a draft?",
          values: ["Draft response"],
          notes: "Draft note",
          selection: null,
        },
      ],
      outcome: "failed",
      error: "Provider stopped",
      delivery: {
        deliveryId: "delivery-all-fields",
        status: "failed",
        retryable: true,
        generation: 2,
      },
      settlement: { settlementId: "settlement-all-fields", source: "gui" },
    };
    const assistant: ChatMessageModel = {
      ...makeMessage(4, "assistant"),
      segments: [segment],
    };
    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const model = deriveInterviewReviewModel({
      blockId: segment.id,
      status: segment.status,
      questions: segment.questions,
      answers: segment.answers,
      draftAnswers: segment.draftAnswers,
      outcome: segment.outcome,
      settlement: segment.settlement,
      error: segment.error,
      delivery: segment.delivery,
      forkedWithoutAnswer: segment.forkedWithoutAnswer,
    });
    const owningChain = [
      deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, segment.id),
    ];

    expect(row.units.map(({ unitId, text }) => ({ unitId, text }))).toEqual(
      model.searchableFields.map(({ unitId, text }) => ({ unitId, text })),
    );
    expect(row.units).toHaveLength(model.searchableFields.length);
    expect(
      row.units.every(
        (unit) =>
          JSON.stringify(unit.owningChain) === JSON.stringify(owningChain),
      ),
    ).toBe(true);
  });

  it("indexes user structured text, assistant prose and next-step options, not controls", () => {
    const structuredContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "slashCommand", attrs: { commandName: "fix" } },
            { type: "text", text: " search bar alignment" },
          ],
        },
      ],
    };
    const user: ChatMessageModel = {
      ...makeMessage(1, "user"),
      content: "",
      structuredContent,
    };
    const assistant: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [
        {
          id: "assistant-text",
          kind: "text",
          markdown: [
            "Visible assistant answer.",
            "",
            "<TRAYCER_NEXT_STEPS>",
            "Choose one of these next steps.",
            "",
            "- [] : Next button prompt",
            "</TRAYCER_NEXT_STEPS>",
          ].join("\n"),
          isStreaming: false,
        },
      ],
    };

    const rows = buildChatFindRows(
      [user, assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    );
    const joined = rows.map((row) => rowSearchText(row)).join("\n");

    expect(joined).toContain("/fix search bar alignment");
    expect(joined).toContain("Visible assistant answer.");
    expect(joined).toContain("Choose one of these next steps.");
    expect(joined).toContain("Next button prompt");
    expect(joined).not.toContain("Show more");
    expect(joined).not.toContain("Copy reply");
  });

  // Find indexes what the DOM paints. `UserMessageBody` renders a chip through
  // `slashCommandLabelFromAttrs`, so a `$`-written skill reads as `$name` on
  // screen even though it still serializes to `/name` for the provider and the
  // clipboard. Indexing the serialized form instead would make the visible text
  // unsearchable AND count a match the highlighter has no node to paint.
  it("indexes a $-triggered chip by the label it renders, not its canonical form", () => {
    const user: ChatMessageModel = {
      ...makeMessage(1, "user"),
      content: "",
      structuredContent: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "slashCommand",
                attrs: { commandName: "traycer-implement", trigger: "$" },
              },
              { type: "text", text: " the runtime ticket" },
            ],
          },
        ],
      },
    };

    const joined = buildChatFindRows(
      [user],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )
      .map((row) => rowSearchText(row))
      .join("\n");

    expect(joined).toContain("$traycer-implement the runtime ticket");
    expect(joined).not.toContain("/traycer-implement");
  });

  it("indexes collapsed activity group summaries and child headers only", () => {
    const segments: ReadonlyArray<MessageSegment> = [
      {
        id: "tool-1",
        kind: "tool",
        toolName: "read_file",
        inputSummary: "src/components/search-bar.tsx",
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
        durationMs: null,
        startedAt: 0,
        parentId: null,
      },
      {
        id: "file-1",
        kind: "file_change",
        filePath: "src/components/chat/chat-find.ts",
        operation: "create",
        diffSource: "snapshot",
        beforeHash: null,
        afterHash: "after",
        additions: 12,
        deletions: 0,
        sourceBlockIds: ["file-1"],
        reason: "snapshot",
        isStreaming: false,
        endState: null,
        parentId: null,
      },
    ];
    const assistant: ChatMessageModel = {
      ...makeMessage(3, "assistant"),
      segments,
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(rowSearchText(row)).toContain("Read 1 file, edited 1 file");
    expect(rowSearchText(row)).toContain("src/components/search-bar.tsx");
    expect(rowSearchText(row)).toContain("src/components/chat/chat-find.ts");
    expect(rowSearchText(row)).not.toContain("No diff available");
  });

  it("indexes nothing for a stamped inline artifact whatever its tool is called", () => {
    // The artifact row renders off the stamp and carries
    // no distinguished tool-name spelling to key a classifier on.
    const artifact: MessageSegment = {
      id: "artifact-1",
      kind: "tool",
      toolName: "some_other_artifact_tool",
      inputSummary: "quarterly-report",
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
      artifact: {
        artifactId: "art-1",
        title: "Quarterly Report",
        manifest: { files: {}, capturedAt: 0 },
        originChatId: "chat-1",
      },
      mcpApp: null,
      feedbackDraft: null,
      durationMs: null,
      startedAt: 0,
      parentId: null,
    };
    const assistant: ChatMessageModel = {
      ...makeMessage(3, "assistant"),
      segments: [artifact],
    };

    const rows = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    );

    const joined = rows.map((row) => rowSearchText(row)).join("\n");
    expect(joined).not.toContain("some_other_artifact_tool");
    expect(joined).not.toContain("quarterly-report");
    expect(joined).not.toContain("Quarterly Report");
  });

  it("indexes nothing for a stamped sandbox setup proposal, which draws as a tool row or a card by live setup state", () => {
    const propose: ToolSegment = {
      id: "propose-1",
      kind: "tool",
      toolName: "sandbox_setup_propose",
      inputSummary: "Propose the setup script",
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
      backgroundTask: null,
      imageResults: [],
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      durationMs: null,
      startedAt: 0,
      parentId: null,
    };
    const indexedText = (segment: ToolSegment): string =>
      buildChatFindRows(
        [{ ...makeMessage(3, "assistant"), segments: [segment] }],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )
        .map((row) => rowSearchText(row))
        .join("\n");

    // The projection cannot know which drawing the call has: the tool row
    // (setup off, or no answer yet) would show these words, the card would
    // not. Indexing them would count a hit on whichever drawing is absent.
    expect(indexedText(propose)).toContain("Propose the setup script");
    const stamped = {
      ...propose,
      sandboxSetupProposal: sandboxSetupProposalStamp,
    };
    expect(indexedText(stamped)).not.toContain("sandbox_setup_propose");
    expect(indexedText(stamped)).not.toContain("Propose the setup script");
  });

  it("counts no hit in a dashboard preview, whose card is read live", () => {
    const [, turn] = dashboardPreviewConversation("request-1", 0);
    const indexedText = (segments: ChatMessageModel["segments"]): string =>
      buildChatFindRows(
        [{ ...turn, segments }],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )
        .map((row) => rowSearchText(row))
        .join("\n");

    expect(indexedText(turn.segments)).toBe(
      indexedText(turn.segments.filter((segment) => segment.id !== "call-1")),
    );
  });

  it("does not index completed reasoning body text hidden behind the collapsed summary", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(4, "assistant"),
      segments: [
        {
          id: "reasoning-1",
          kind: "reasoning",
          markdown: "private chain of thought details",
          isStreaming: false,
          durationMs: 2100,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(rowSearchText(row)).toContain("Thought for 2s");
    expect(rowSearchText(row)).not.toContain("private chain of thought");
  });

  it("indexes only the Thinking label for streaming reasoning, not the live tail", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-streaming",
          kind: "reasoning",
          markdown: "streaming private chain-of-thought tail",
          isStreaming: true,
          durationMs: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(rowSearchText(row)).toContain("Thinking");
    expect(rowSearchText(row)).not.toContain(
      "streaming private chain-of-thought",
    );
  });

  // A completed block with no usable duration - persisted history with no
  // `startedAt`, or a same-millisecond completion - used to sum to 0 and let
  // the summary fall through to the generic "Ran activity". Since a lone
  // reasoning block is now a group, and the group summary is what find indexes
  // for it, that erased the word "Thought" from the index entirely: searching
  // for the thinking you can plainly see would return nothing.
  it("indexes a duration-less reasoning group as thought, not as generic activity", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-no-duration",
          kind: "reasoning",
          markdown: "sole block body",
          isStreaming: false,
          durationMs: null,
        },
      ],
    };

    const text = rowSearchText(
      buildChatFindRows(
        [assistant],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )[0],
    );

    expect(text).toContain("Thought");
    expect(text).not.toContain("Ran activity");
  });

  // A unit id and an owning chain are both derived from the group a segment
  // lands in, and the group id comes from the run's FIRST segment - so a tool
  // promoted out of the run shifts every id behind it. The renderer promotes
  // from the host's live set; if the projection ran on an empty one it would
  // emit `activity:tool-1` ids for rows the DOM renders under `activity:
  // reasoning-1`, counting matches that can never be painted or navigated to.
  it("groups exactly as the renderer does when a tool is promoted by the live set", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(7, "assistant"),
      segments: [
        {
          id: "tool-live-promoted",
          kind: "tool",
          toolName: "run_command",
          inputSummary: "bun test",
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
          // No durable marker - promotion is visible ONLY through the live set.
          backgroundTask: false,
          imageResults: [],
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          durationMs: null,
          startedAt: 0,
          parentId: null,
        },
        {
          id: "reasoning-after-tool",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 2100,
        },
      ],
    };

    const promoted = new Set(["tool-live-promoted"]);
    const unitIds = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      promoted,
      PLAIN_FIND_RENDERING,
    )[0].units.map((unit) => unit.unitId);

    // The run starts at the reasoning block, because the tool stands alone.
    // Probed through the group SUMMARY unit: the group's sole reasoning block
    // renders unheaded, so it contributes no child unit of its own - but the
    // group id is derived the same way and discriminates the same mistake.
    expect(unitIds).toContain(
      chatFindActivityGroupSummaryUnitId(
        deriveActivityGroupRenderId("reasoning-after-tool"),
      ),
    );
    // The id the empty-set projection would have produced must NOT appear.
    expect(unitIds).not.toContain(
      chatFindActivityGroupSummaryUnitId(
        deriveActivityGroupRenderId("tool-live-promoted"),
      ),
    );
  });

  // A group that is NOTHING BUT one reasoning block renders it unheaded - the
  // group summary is its label verbatim - so it must not also be projected as a
  // child unit. A unit with no anchor counts a match the reveal can never
  // paint, and here it would double-count the very same words.
  it("does not index a lone reasoning child, whose header does not render", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-alone",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 2100,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    // Exactly once - in the group summary ("Thought for 2s"). The label is
    // still findable; it is just not counted twice.
    expect(countOccurrences(rowSearchText(row), "Thought for 2s")).toBe(1);
    expect(row.units.map((unit) => unit.unitId)).not.toContain(
      chatFindActivityGroupChildHeaderUnitId(
        deriveActivityGroupRenderId("reasoning-alone"),
        "reasoning-alone",
      ),
    );
  });

  // A group that SHRANK back to one reasoning block keeps its VISIBLE header -
  // the renderer latches it so a completed trace does not unfold itself - but
  // the projection is rebuilt from the model and sees only the shape, so it
  // emits no unit. That asymmetry is deliberate and one-directional: a header
  // that is not a find target. The words are still indexed once, on the group
  // summary, which by definition says the same thing. The dangerous direction -
  // a counted match with no anchor to paint - cannot arise, because the
  // renderer drops the anchor whenever the projection drops the unit.
  it("stops indexing the reasoning child once its sibling is backgrounded", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-remnant",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 2100,
        },
        {
          id: "command-backgrounded",
          kind: "command",
          command: "bun test --watch",
          cwd: null,
          exitCode: null,
          isStreaming: true,
          endState: null,
          stopped: false,
          progress: null,
          startedAt: 0,
          backgroundTask: null,
          parentId: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(["command-backgrounded"]),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).not.toContain(
      chatFindActivityGroupChildHeaderUnitId(
        deriveActivityGroupRenderId("reasoning-remnant"),
        "reasoning-remnant",
      ),
    );
    // Still findable, exactly once, through the summary of the group it is now
    // the whole of.
    expect(countOccurrences(rowSearchText(row), "Thought for 2s")).toBe(1);
  });

  // The moment the group holds anything else, its summary stops being that
  // block's label ("Thought for 2s, ran 1 command"), the header comes back, and
  // the unit must come back with it - or the row is unfindable and a reveal
  // targeting it has no anchor to paint.
  it("indexes a reasoning child that has a non-reasoning sibling", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-with-sibling",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 2100,
        },
        {
          id: "command-sibling",
          kind: "command",
          command: "echo hi",
          cwd: null,
          exitCode: 0,
          isStreaming: false,
          endState: null,
          stopped: false,
          progress: null,
          startedAt: 0,
          backgroundTask: null,
          parentId: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toContain(
      chatFindActivityGroupChildHeaderUnitId(
        deriveActivityGroupRenderId("reasoning-with-sibling"),
        "reasoning-with-sibling",
      ),
    );
  });

  // Two or more blocks DO each keep a header: the group summary carries their
  // SUM, so only the rows tell them apart. Their units must come back.
  it("indexes every reasoning child once a group holds more than one", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(5, "assistant"),
      segments: [
        {
          id: "reasoning-first",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 2100,
        },
        {
          id: "reasoning-second",
          kind: "reasoning",
          markdown: "body",
          isStreaming: false,
          durationMs: 3200,
        },
      ],
    };

    const unitIds = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )
      .flatMap((row) => row.units)
      .map((unit) => unit.unitId);
    const groupId = deriveActivityGroupRenderId("reasoning-first");

    expect(unitIds).toContain(
      chatFindActivityGroupChildHeaderUnitId(groupId, "reasoning-first"),
    );
    expect(unitIds).toContain(
      chatFindActivityGroupChildHeaderUnitId(groupId, "reasoning-second"),
    );
  });

  it("indexes the always-visible subagent header (name + type) and dedupes progress", () => {
    const subagentId = "subagent-projection";
    const assistant: ChatMessageModel = {
      ...makeMessage(6, "assistant"),
      segments: [
        {
          id: subagentId,
          kind: "subagent",
          name: "Researcher",
          agentType: "analysis",
          task: "Investigate the flake",
          progressUpdates: ["Scanning", "Scanning", "Reading", "Scanning"],
          result: "All clear.",
          isStreaming: false,
          endState: null,
          stopped: false,
          startedAt: 1,
          durationMs: 1200,
          spawnToolCallId: null,
          parentId: null,
          workflowMeta: null,
          toolImageResults: [],
          children: [],
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const renderId = derivePromotedSubagentRenderId(subagentId);
    const headerUnit = row.units.find(
      (unit) => unit.unitId === chatFindSubagentHeaderUnitId(renderId),
    );
    const bodyUnit = row.units.find(
      (unit) => unit.unitId === chatFindSubagentBodyUnitId(renderId),
    );

    // The header indexes the always-visible name + agent type, reachable without
    // opening the subagent body (empty owning chain).
    expect(headerUnit?.text).toBe("Researcher analysis");
    expect(headerUnit?.owningChain).toEqual([]);
    // The body is gated behind the subagent's own collapsible key.
    expect(bodyUnit?.owningChain).toHaveLength(1);
    // Adjacent duplicate progress collapses, matching the rendered list (two
    // "Scanning" survive: the adjacent pair becomes one, the later one stays).
    expect(bodyUnit?.text.match(/Scanning/g)).toHaveLength(2);
    expect(bodyUnit?.text).toContain("Reading");
    expect(bodyUnit?.text).toContain("Investigate the flake");
    // The result is its own unit now: the body unit no longer holds it.
    expect(bodyUnit?.text).not.toContain("All clear.");
    const resultUnit = row.units.find(
      (unit) => unit.unitId === chatFindSubagentResultUnitId(renderId),
    );
    expect(resultUnit?.text).toBe("All clear.");
  });

  it("indexes a workflow card's Intent/Activity in card order and its Result as its own unit", () => {
    const subagentId = "workflow-projection";
    const assistant: ChatMessageModel = {
      ...makeMessage(6, "assistant"),
      segments: [
        {
          id: subagentId,
          kind: "subagent",
          name: "review",
          agentType: null,
          // The dual-written base fields must never surface here - only
          // workflowMeta's own intent/activity, in card order.
          task: "must not be indexed",
          progressUpdates: ["must not be indexed"],
          result: "3 findings",
          isStreaming: false,
          endState: null,
          stopped: false,
          startedAt: 1,
          durationMs: 1200,
          spawnToolCallId: null,
          parentId: null,
          workflowMeta: {
            name: "review",
            intent: "Review the diff",
            activity: [{ kind: "phase", text: "Find" }],
            agentsStarted: 1,
            agentsFinished: 1,
            totalTokens: 500,
          },
          toolImageResults: [],
          children: [],
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const renderId = derivePromotedSubagentRenderId(subagentId);
    const bodyUnit = row.units.find(
      (unit) => unit.unitId === chatFindSubagentBodyUnitId(renderId),
    );

    expect(bodyUnit?.text).not.toContain("must not be indexed");
    const text = bodyUnit?.text ?? "";
    const intentIndex = text.indexOf("Review the diff");
    const activityIndex = text.indexOf("Find");
    expect(intentIndex).toBeGreaterThanOrEqual(0);
    expect(activityIndex).toBeGreaterThan(intentIndex);
    expect(text).not.toContain("3 findings");
    expect(
      row.units.find(
        (unit) => unit.unitId === chatFindSubagentResultUnitId(renderId),
      )?.text,
    ).toBe("3 findings");
  });

  it("falls back to the rendered Subagent placeholder when the name is null", () => {
    const subagentId = "subagent-unnamed";
    const assistant: ChatMessageModel = {
      ...makeMessage(7, "assistant"),
      segments: [
        {
          id: subagentId,
          kind: "subagent",
          name: null,
          agentType: null,
          task: "Quietly observe",
          progressUpdates: [],
          result: null,
          isStreaming: false,
          endState: null,
          stopped: false,
          startedAt: null,
          durationMs: null,
          spawnToolCallId: null,
          parentId: null,
          workflowMeta: null,
          toolImageResults: [],
          children: [],
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const headerUnit = row.units.find(
      (unit) =>
        unit.unitId ===
        chatFindSubagentHeaderUnitId(
          derivePromotedSubagentRenderId(subagentId),
        ),
    );
    expect(headerUnit?.text).toBe("Subagent");
  });

  it("indexes the todo header count and item labels, not status or priority words", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(8, "assistant"),
      segments: [
        {
          id: "todo-projection",
          kind: "todo",
          items: [
            {
              id: "t1",
              status: "completed",
              text: "Wire the adapter",
              priority: "high",
              activeForm: "Wiring the adapter",
            },
            {
              id: "t2",
              status: "in_progress",
              text: "Index the header",
              priority: "medium",
              activeForm: "Indexing the header",
            },
            {
              id: "t3",
              status: "pending",
              text: "Cover with tests",
              priority: "low",
              activeForm: null,
            },
          ],
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(rowSearchText(row)).toContain("1 of 3 Done");
    // Completed item renders its plain text, never its active form.
    expect(rowSearchText(row)).toContain("Wire the adapter");
    expect(rowSearchText(row)).not.toContain("Wiring the adapter");
    // In-progress item renders its active form.
    expect(rowSearchText(row)).toContain("Indexing the header");
    expect(rowSearchText(row)).toContain("Cover with tests");
    // Status / priority words are not rendered, so they must not be findable.
    expect(rowSearchText(row)).not.toContain("pending");
    expect(rowSearchText(row)).not.toContain("in_progress");
    expect(rowSearchText(row)).not.toContain("high");
    expect(rowSearchText(row)).not.toContain("medium");
  });

  it("indexes only the rendered plan card text, not dialog-only preview or extra steps", () => {
    const steps = Array.from({ length: 6 }, (_unused, index) => ({
      id: `step-${index}`,
      text: `Plan step ${index}`,
      status: "pending" as const,
      activeForm: null,
    }));
    const assistant: ChatMessageModel = {
      ...makeMessage(9, "assistant"),
      segments: [
        {
          id: "plan-projection",
          kind: "plan",
          planId: "plan-1",
          planStatus: "approved",
          harnessId: "codex",
          source: {
            harnessId: "codex",
            sessionId: null,
            turnId: null,
            kind: "structured",
          },
          title: "Refactor the search index",
          summary: "Split projection from rendering",
          markdownPreview: "## Hidden heading\n\nSecret dialog-only paragraph.",
          fullContentRef: null,
          steps,
          actions: [],
          approvalId: null,
          supersededByPlanId: null,
          isStreaming: false,
          contentIdentity: "identity-1",
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(rowSearchText(row)).toContain("Refactor the search index");
    // The status badge LABEL is indexed, not the raw enum value.
    expect(rowSearchText(row)).toContain("Approved");
    expect(rowSearchText(row)).toContain("Split projection from rendering");
    // The first four steps render on the card.
    expect(rowSearchText(row)).toContain("Plan step 0");
    expect(rowSearchText(row)).toContain("Plan step 3");
    // Steps beyond the preview limit live behind the unopened dialog.
    expect(rowSearchText(row)).not.toContain("Plan step 4");
    expect(rowSearchText(row)).not.toContain("Plan step 5");
    // The full markdown preview is dialog-only, never shown on the card.
    expect(rowSearchText(row)).not.toContain("Secret dialog-only paragraph");
    expect(rowSearchText(row)).not.toContain("Hidden heading");
  });

  it("indexes a resolved approval's header label only (verdict + toolName), never the body-only description", () => {
    const toolName = "run_command";
    const descriptionOnly = "delete the production database";
    const approval = (
      id: string,
      decision: ApprovalSegment["decision"],
    ): MessageSegment => ({
      id,
      kind: "approval",
      toolName,
      description: descriptionOnly,
      inputSummary: null,
      inputDetail: null,
      decision,
    });
    // A resolved approval on an assistant turn folds into an activity group and
    // renders one child-header row (activityGroupChildHeaderSearchText). A
    // pending approval is suppressed from the transcript entirely, so this header
    // is the only place an approval's text is findable.
    const grouped: ChatMessageModel = {
      ...makeMessage(21, "assistant"),
      segments: [
        approval("approval-grouped", { approved: false, reason: null }),
      ],
    };

    const joined = buildChatFindRows(
      [grouped],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )
      .map((row) => rowSearchText(row))
      .join("\n");

    // The rendered header indexes the toolName label exactly once - the activity
    // group summary must not also index it (that would double-count).
    expect(countOccurrences(joined, toolName)).toBe(1);

    // The verdict is part of the rendered header too, so it remains findable.
    expect(joined).toContain("Denied");

    // The description lives only in the unanchored approval body
    // (bodyFindUnitId=null), so indexing it would count a phantom match that can
    // never paint; it must find nothing.
    expect(joined).not.toContain(descriptionOnly);
  });

  it("counts a started background command's command, under its own card, and no header text", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(21, "assistant"),
      segments: [startedCommand("shell-1", null)],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const unitId = chatFindBackgroundCommandUnitId("shell-1");

    expect(row.units).toEqual([
      expect.objectContaining({
        unitId,
        text: "tail -f deploy.log",
        owningChain: [deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, unitId)],
      }),
    ]);
  });

  it("counts the command a restart ran, under its own card", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(21, "assistant"),
      segments: [
        {
          ...startedCommand("shell-2", null),
          managedCommand: {
            event: "restarted",
            commandId: "cmd-1",
            description: "deploy watcher",
            monitoring: true,
            effectiveCommand: "tail -F deploy.log",
            effectiveCwd: "/work/repo",
            commandChanged: true,
            cwdChanged: false,
            outcome: { state: "running", pid: 4410, startedAtMs: 1 },
          },
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const unitId = chatFindBackgroundCommandUnitId("shell-2");

    expect(row.units).toEqual([
      expect.objectContaining({
        unitId,
        text: "tail -F deploy.log",
        owningChain: [deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, unitId)],
      }),
    ]);
  });

  it("indexes a top-level provider notice's line, not the details it folds away, ungated by any activity group", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(22, "assistant"),
      segments: [
        {
          id: "notice-top",
          kind: "provider_notice",
          receipt: null,
          status: "completed",
          noticeKind: "model_rerouted",
          tone: "warning",
          title: "Model changed",
          message: "Codex switched from gpt-5 to gpt-5-safe.",
          details: [{ label: "Reason", value: "highRiskCyberActivity" }],
          parentId: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const noticeUnit = row.units.find(
      (unit) => unit.unitId === chatFindSegmentUnitId("notice-top"),
    );

    expect(noticeUnit?.text).toBe(
      "Model changed · Codex switched from gpt-5 to gpt-5-safe.",
    );
    // Not gated behind any collapsible key - it never folds into an activity
    // group's collapse state.
    expect(noticeUnit?.owningChain).toEqual([]);
  });

  it("indexes only the title of a fallback_applied notice, and another kind's message beside it", () => {
    const APPLIED_MESSAGE = "zqroute claude/sonnet to claude/opus";
    const noticeSegment = (
      id: string,
      noticeKind: "fallback_applied" | "fallback_settled" | "model_rerouted",
    ): MessageSegment => ({
      id,
      kind: "provider_notice",
      receipt: null,
      status: "completed",
      noticeKind,
      tone: "info",
      title: `Title of ${id}`,
      message: APPLIED_MESSAGE,
      details: [{ label: "From", value: `zqdetail-${id}` }],
      parentId: null,
    });
    const assistant: ChatMessageModel = {
      ...makeMessage(25, "assistant"),
      segments: [
        noticeSegment("applied-notice", "fallback_applied"),
        noticeSegment("settled-notice-null-receipt", "fallback_settled"),
        noticeSegment("harness-notice", "model_rerouted"),
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const textOf = (id: string): string | undefined =>
      row.units.find((unit) => unit.unitId === chatFindSegmentUnitId(id))?.text;

    expect(textOf("applied-notice")).toBe("Title of applied-notice");
    // Controls: every other kind still indexes its message, so the line above
    // can fail.
    expect(textOf("settled-notice-null-receipt")).toBe(
      `Title of settled-notice-null-receipt · ${APPLIED_MESSAGE}`,
    );
    expect(textOf("harness-notice")).toBe(
      `Title of harness-notice · ${APPLIED_MESSAGE}`,
    );
  });

  it("indexes only the visible title for a retry provider notice", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(24, "assistant"),
      segments: [
        {
          id: "retry-notice",
          kind: "provider_notice",
          receipt: null,
          status: "streaming",
          noticeKind: "harness_message",
          presentation: "retry",
          tone: "info",
          title: "Reconnecting 4/5",
          message: "Waiting for the provider.",
          details: [
            { label: "Reported by Codex", value: "retry-detail-4-of-5" },
          ],
          parentId: null,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const retryUnit = row.units.find(
      (unit) => unit.unitId === chatFindSegmentUnitId("retry-notice"),
    );

    expect(retryUnit?.text).toBe("Reconnecting 4/5");
  });

  it("indexes a nested provider notice inside a sub-agent card, opening the same chain as the sub-agent's own body", () => {
    const subagentId = "subagent-with-notice";
    const assistant: ChatMessageModel = {
      ...makeMessage(23, "assistant"),
      segments: [
        {
          id: subagentId,
          kind: "subagent",
          name: "Researcher",
          agentType: null,
          task: "Investigate the reroute",
          progressUpdates: [],
          result: null,
          isStreaming: false,
          endState: null,
          stopped: false,
          startedAt: 1,
          durationMs: null,
          spawnToolCallId: null,
          parentId: null,
          workflowMeta: null,
          toolImageResults: [],
          children: [
            {
              id: "notice-nested",
              kind: "provider_notice",
              receipt: null,
              status: "completed",
              noticeKind: "model_rerouted",
              tone: "info",
              title: "Model verification active",
              message: "Trusted access verification enabled.",
              details: [
                { label: "Verifications", value: "trustedAccessForCyber" },
              ],
              parentId: subagentId,
            },
          ],
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const renderId = derivePromotedSubagentRenderId(subagentId);
    const bodyUnit = row.units.find(
      (unit) => unit.unitId === chatFindSubagentBodyUnitId(renderId),
    );
    const noticeUnit = row.units.find(
      (unit) => unit.unitId === chatFindSegmentUnitId("notice-nested"),
    );

    expect(noticeUnit?.text).toBe(
      "Model verification active · Trusted access verification enabled.",
    );
    // The nested notice opens with the SAME chain as the sub-agent's own
    // body - expanding the card reveals the notice alongside it.
    expect(noticeUnit?.owningChain).toEqual(bodyUnit?.owningChain);
    expect(noticeUnit?.owningChain).toHaveLength(1);
  });

  describe("a promoted card's conversation", () => {
    const CARD_ID = "card-conversation";
    const renderId = derivePromotedSubagentRenderId(CARD_ID);

    function card(patch: Partial<SubagentSegment>): SubagentSegment {
      return {
        id: CARD_ID,
        kind: "subagent",
        name: "Researcher",
        agentType: null,
        task: "Investigate",
        progressUpdates: [],
        result: null,
        isStreaming: false,
        endState: null,
        stopped: false,
        startedAt: 1,
        durationMs: 10,
        spawnToolCallId: null,
        parentId: null,
        workflowMeta: null,
        toolImageResults: [],
        children: [],
        ...patch,
      };
    }

    function rowFor(segment: SubagentSegment): ChatFindRow {
      const assistant: ChatMessageModel = {
        ...makeMessage(40, "assistant"),
        segments: [segment],
      };
      return buildChatFindRows(
        [assistant],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )[0];
    }

    function childText(id: string, markdown: string): TextSegment {
      return {
        id,
        kind: "text",
        markdown,
        isStreaming: false,
        parentId: CARD_ID,
      };
    }

    it("indexes a child text as its own segment unit chained through the card's collapsible key", () => {
      const row = rowFor(
        card({ children: [childText("child-text", "The parser is fine.")] }),
      );
      const unit = row.units.find(
        (candidate) => candidate.unitId === chatFindSegmentUnitId("child-text"),
      );
      expect(unit?.text).toContain("The parser is fine.");
      expect(unit?.owningChain).toEqual([
        deriveSubagentCollapsibleKey(TILE_INSTANCE_ID, renderId),
      ]);
    });

    it.each<{
      readonly kind: string;
      readonly child: SubagentChildSegment;
      readonly words: string;
      readonly cardId: string;
    }>([
      {
        kind: "a question card",
        child: {
          ...sendTool("child-ask", ""),
          agentMessageSend: null,
          request: stampOf(
            "request-in-card",
            questionInput("Where should it go?", []),
            settlement({}),
          ),
          parentId: CARD_ID,
        },
        words: "Where should it go?",
        cardId: "request-in-card",
      },
      {
        kind: "an unchecked command notice",
        child: {
          id: "shell-gate-unchecked:child",
          kind: "provider_notice",
          receipt: null,
          status: "completed",
          noticeKind: "harness_message",
          tone: "warning",
          title: "Command ran unchecked",
          message: "Ran unchecked: rm -rf build",
          details: [],
          parentId: CARD_ID,
        },
        words: "rm -rf build",
        cardId: chatFindSegmentUnitId("shell-gate-unchecked:child"),
      },
      {
        kind: "a permission request",
        child: {
          id: "child-edit",
          kind: "file_change",
          filePath: "src/app.ts",
          operation: "edit",
          diffSource: "snapshot",
          beforeHash: null,
          afterHash: null,
          additions: 1,
          deletions: 0,
          sourceBlockIds: ["child-edit"],
          reason: "snapshot",
          isStreaming: false,
          endState: null,
          parentId: CARD_ID,
          request: {
            stamp: stampOf("permission-in-card", null, settlement({})),
            paths: ["src/app.ts"],
          },
        },
        words: "src/app.ts",
        cardId: "permission-in-card",
      },
      {
        kind: "a proposed connector",
        child: {
          ...sendTool("child-connector", ""),
          agentMessageSend: null,
          connectorProposal: {
            catalogueId: "slack",
            reason: "to post updates",
            dismissed: false,
          },
          parentId: CARD_ID,
        },
        words: "Slack",
        cardId: "child-connector",
      },
      {
        kind: "a proposed trigger",
        child: {
          ...sendTool("child-trigger", ""),
          agentMessageSend: null,
          triggerProposal: {
            catalogueId: "sentry",
            scopeKey: "acme/web",
            scopeLabel: "Acme web",
            eventKind: "issue.created",
            filters: {},
            reason: "watch the errors",
            installSnapshot: { state: "disconnected" },
            dismissed: false,
          },
          parentId: CARD_ID,
        },
        words: "Acme web",
        cardId: "child-trigger",
      },
      {
        kind: "a started background command",
        child: startedCommand("child-shell", CARD_ID),
        words: "tail -f deploy.log",
        cardId: chatFindBackgroundCommandUnitId("child-shell"),
      },
    ])(
      "opens the card and then $kind inside it for a match there",
      ({ child, words, cardId }) => {
        const row = rowFor(card({ children: [child] }));
        const unit = row.units.find((candidate) =>
          candidate.text.includes(words),
        );
        expect(unit?.owningChain).toEqual([
          deriveSubagentCollapsibleKey(TILE_INSTANCE_ID, renderId),
          deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, cardId),
        ]);
      },
    );

    it("emits the result unit only when the card has no child text", () => {
      const withText = rowFor(
        card({
          result: "Final answer",
          children: [childText("child-text", "The parser is fine.")],
        }),
      );
      expect(
        withText.units.some(
          (unit) => unit.unitId === chatFindSubagentResultUnitId(renderId),
        ),
      ).toBe(false);
      expect(rowSearchText(withText)).not.toContain("Final answer");

      const noProse = rowFor(
        card({
          result: "Final answer",
          children: [
            {
              id: "notice-only",
              kind: "provider_notice",
              status: "completed",
              noticeKind: "model_rerouted",
              tone: "info",
              title: "Model changed",
              message: "Switched models.",
              details: [],
              receipt: null,
              parentId: CARD_ID,
            },
          ],
        }),
      );
      const resultUnit = noProse.units.find(
        (unit) => unit.unitId === chatFindSubagentResultUnitId(renderId),
      );
      expect(resultUnit?.text).toBe("Final answer");
      expect(resultUnit?.owningChain).toEqual([
        deriveSubagentCollapsibleKey(TILE_INSTANCE_ID, renderId),
      ]);
    });

    it("drops a progress line equal to a child text and keeps a line matching none", () => {
      const row = rowFor(
        card({
          progressUpdates: ["The parser is fine.", "Summary: nothing found"],
          children: [childText("child-text", "The parser is fine.")],
        }),
      );
      const body = row.units.find(
        (unit) => unit.unitId === chatFindSubagentBodyUnitId(renderId),
      );
      expect(body?.text).toContain("Summary: nothing found");
      expect(body?.text).not.toContain("The parser is fine.");
      // The prose is indexed once, in its own unit.
      expect(countOccurrences(rowSearchText(row), "The parser is fine.")).toBe(
        1,
      );
    });
  });

  // A regular user message renders its whole body as ONE anchor
  // (message:{id}:content) via UserMessageBody - it never renders per-segment
  // anchors. Real user messages also carry a `text` segment mirroring their
  // content, so also projecting that segment double-counts every match with a
  // phantom that can never paint (the Cmd+F "N matches shows N+1" bug).
  it("projects a plain-content user message with a mirrored text segment as a single content unit", () => {
    const user: ChatMessageModel = {
      ...makeMessage(30, "user"),
      content: "confirm the app is working",
      segments: [
        {
          id: "user-text-0",
          kind: "text",
          markdown: "confirm the app is working",
          isStreaming: false,
        },
      ],
    };

    const row = buildChatFindRows(
      [user],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toEqual([
      chatFindMessageContentUnitId(user.id),
    ]);
    // A long message is folded, so a match in it opens it.
    expect(row.units[0].owningChain).toEqual([
      deriveInterviewCollapsibleKey(
        TILE_INSTANCE_ID,
        chatFindMessageContentUnitId(user.id),
      ),
    ]);
    // "app" renders once, so the projection must count it exactly once.
    expect(countOccurrences(rowSearchText(row), "app")).toBe(1);
  });

  it("projects a structured-content user message as a single content unit despite mirroring text segments", () => {
    const user: ChatMessageModel = {
      ...makeMessage(31, "user"),
      content: "",
      structuredContent: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "align the search bar" }],
          },
        ],
      },
      segments: [
        {
          id: "user-text-1",
          kind: "text",
          markdown: "align the search bar",
          isStreaming: false,
        },
      ],
    };

    const row = buildChatFindRows(
      [user],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toEqual([
      chatFindMessageContentUnitId(user.id),
    ]);
    expect(countOccurrences(rowSearchText(row), "search")).toBe(1);
  });

  // Guard the fix's scope: assistant turns render per-segment anchors, so their
  // segments must still each project a unit (both "app" occurrences count).
  it("still projects assistant text segments per-segment (fix is scoped to non-assistant messages)", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(32, "assistant"),
      segments: [
        {
          id: "assistant-text-0",
          kind: "text",
          markdown: "the app renders the app",
          isStreaming: false,
        },
      ],
    };

    const row = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toEqual([
      chatFindSegmentUnitId("assistant-text-0"),
    ]);
    expect(countOccurrences(rowSearchText(row), "app")).toBe(2);
  });

  it("uses the unsplit message key for find units when the transcript is not split", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(34, "assistant"),
      segments: [
        {
          id: "assistant-text-before",
          kind: "text",
          markdown: "before",
          isStreaming: false,
        },
        {
          id: "assistant-text-after",
          kind: "text",
          markdown: "after",
          isStreaming: false,
        },
      ],
    };
    const split = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    const unsplit = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      { ...PLAIN_FIND_RENDERING, splitLongTurns: false },
    )[0];
    const splitUnit = split.units.find(
      (unit) => unit.unitId === chatFindSegmentUnitId("assistant-text-after"),
    );
    const unsplitUnit = unsplit.units.find(
      (unit) => unit.unitId === chatFindSegmentUnitId("assistant-text-after"),
    );

    expect(splitUnit?.rowKey).toBe(`${assistant.id}#assistant-text-after`);
    expect(unsplitUnit?.rowKey).toBeUndefined();
  });

  // Guard the fix's exception: a synthesized single-special-segment row
  // (setup-card / forked-chat-link) renders that segment's OWN anchor and no
  // content block, so the projection must keep emitting the segment unit.
  it("still projects a synthesized single forked-chat-link segment as its own unit", () => {
    const synthesized: ChatMessageModel = {
      ...makeMessage(33, "system"),
      content: "",
      segments: [
        {
          id: "forked-1",
          kind: "forked-chat-link",
          viewTabId: "view-tab-1",
          sourceChatId: "source-chat-1",
          sourceChatTitle: "Legacy Thread",
          sourceHostId: "host-1",
        },
      ],
    };

    const row = buildChatFindRows(
      [synthesized],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toEqual([
      chatFindSegmentUnitId("forked-1"),
    ]);
    expect(rowSearchText(row)).toContain("Forked from Legacy Thread");
  });

  // The marker's anchor paints one line: the provider's DISPLAY name and the
  // import date. Indexing the harness id or the source directory (tooltip-only,
  // and rendered in a portal outside the anchor) would count matches the
  // highlighter has no text to paint.
  it("indexes an imported-chat-marker by the line it renders, not the raw provider id or the source path", () => {
    const synthesized: ChatMessageModel = {
      ...makeMessage(34, "system"),
      content: "",
      segments: [
        {
          id: "imported-1",
          kind: "imported-chat-marker",
          sourceProvider: "claude",
          importedAt: 1700000000000,
          sourceCwd: "/repo/work",
        },
      ],
    };

    const row = buildChatFindRows(
      [synthesized],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units.map((unit) => unit.unitId)).toEqual([
      chatFindSegmentUnitId("imported-1"),
    ]);
    const text = rowSearchText(row);
    expect(text).toBe(
      `Imported from Claude Code · ${formatAbsoluteDateTime(1700000000000)}`,
    );
    expect(text).not.toContain("/repo/work");
  });

  // The segment now paints nothing (see `chat-message.tsx`): a legacy row
  // still on disk from before the judge stopped writing this notice is still
  // PROJECTED (so windows and anchors do not renumber), but it has no text a
  // find hit could be painted onto, so it contributes no units at all.
  it("indexes nothing for a legacy auto-mode judge notice row", () => {
    const message =
      "Traycer's judge couldn't run on Traycer inference (out of credits), so it is reviewing commands on Claude Code instead, billed to your account there.";
    const synthesized: ChatMessageModel = {
      ...makeMessage(35, "system"),
      content: "",
      segments: [
        {
          id: "notice-1",
          kind: "auto-judge-notice",
          marker: "fallback",
          message,
        },
      ],
    };

    const row = buildChatFindRows(
      [synthesized],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];

    expect(row.units).toEqual([]);
  });

  describe("the settled routing card's units", () => {
    const NOTICE_TITLE = "Routing stopped zqtitle";
    const NOTICE_MESSAGE = "Every account said no zqmessage.";
    const ERROR_MESSAGE = "Provider blew up zqerror";
    const ERROR_CODE = "ZQ_ERROR_CODE";

    function settledRow(ids: {
      readonly routingSettledNoticeId: string | null;
      readonly manualRungAnchorId: string | null;
    }): ChatMessageModel {
      const base: ChatMessageModel = {
        ...makeMessage(60, "assistant"),
        segments: [
          {
            id: "settled-text",
            kind: "text",
            markdown: "Other segment zqtext stays findable.",
            isStreaming: false,
          },
          {
            id: "settled-error",
            kind: "error",
            hostTimestamp: null,
            message: ERROR_MESSAGE,
            recoverable: true,
            code: ERROR_CODE,
            failure: null,
          },
          {
            id: "settled-notice",
            kind: "provider_notice",
            receipt: {
              causeLabel: "Rate limit reached",
              steps: [],
            },
            status: "completed",
            // The kind a receipt rides on: the settlement notice.
            noticeKind: "fallback_settled",
            tone: "warning",
            title: NOTICE_TITLE,
            message: NOTICE_MESSAGE,
            details: [],
            parentId: null,
          },
        ],
      };
      return {
        ...base,
        ...(ids.routingSettledNoticeId === null
          ? {}
          : { routingSettledNoticeId: ids.routingSettledNoticeId }),
        ...(ids.manualRungAnchorId === null
          ? {}
          : { manualRungAnchorId: ids.manualRungAnchorId }),
      };
    }

    it("indexes the notice's title and message under its own unit, and nothing of the error", () => {
      const row = buildChatFindRows(
        [
          settledRow({
            routingSettledNoticeId: "settled-notice",
            manualRungAnchorId: "settled-error",
          }),
        ],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )[0];

      const noticeUnit = row.units.find(
        (unit) => unit.unitId === chatFindSegmentUnitId("settled-notice"),
      );
      expect(noticeUnit?.text).toBe(`${NOTICE_TITLE} ${NOTICE_MESSAGE}`);
      expect(noticeUnit?.owningChain).toEqual([]);

      const text = rowSearchText(row);
      expect(text).not.toContain("zqerror");
      expect(text).not.toContain(ERROR_CODE);
      expect(
        row.units.some(
          (unit) => unit.unitId === chatFindSegmentUnitId("settled-error"),
        ),
      ).toBe(false);
    });

    it("still indexes every other segment on the row", () => {
      const row = buildChatFindRows(
        [
          settledRow({
            routingSettledNoticeId: "settled-notice",
            manualRungAnchorId: "settled-error",
          }),
        ],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )[0];

      expect(rowSearchText(row)).toContain("zqtext");
    });

    it.each([
      ["the notice id without an anchor id", "settled-notice", null],
      ["the anchor id without a notice id", null, "settled-error"],
      ["neither id", null, null],
    ] as const)(
      "indexes the notice as its divider and the error as its own row with %s",
      (_name, noticeId, anchorId) => {
        const row = buildChatFindRows(
          [
            settledRow({
              routingSettledNoticeId: noticeId,
              manualRungAnchorId: anchorId,
            }),
          ],
          TILE_INSTANCE_ID,
          new Set(),
          PLAIN_FIND_RENDERING,
        )[0];
        const text = rowSearchText(row);

        // The same tokens the settled case above hides are findable here, so
        // those negatives can fail.
        expect(text).toContain("zqerror");
        expect(text).toContain(ERROR_CODE);
        // A settlement divider prints its message inline, so it is indexed;
        // only `fallback_applied` drops it (its own test above).
        expect(text).toContain(`${NOTICE_TITLE} · ${NOTICE_MESSAGE}`);
      },
    );
  });

  describe("a queue-pause error block", () => {
    const HELD = "1 queued message was held";

    function errorSegment(id: string, code: string) {
      return {
        id,
        kind: "error" as const,
        hostTimestamp: null,
        message: HELD,
        recoverable: true,
        code,
        failure: null,
      };
    }

    it("has no find unit, and its text is not findable when the session says the protocol IS supported", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(70, "assistant"),
        segments: [errorSegment("queue-pause", QUEUE_PAUSED_AFTER_ERROR_CODE)],
      };
      const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        queuePauseReasonProtocolSupported: true,
      })[0];

      expect(
        row.units.some(
          (unit) => unit.unitId === chatFindSegmentUnitId("queue-pause"),
        ),
      ).toBe(false);
      expect(rowSearchText(row)).not.toContain("queued message was held");
    });

    it("is findable under any other code (control: the negative can fail)", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(71, "assistant"),
        segments: [errorSegment("not-queue-pause", "RUNTIME")],
      };
      const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        queuePauseReasonProtocolSupported: true,
      })[0];

      expect(rowSearchText(row)).toContain("queued message was held");
    });

    // N1-find: a session that says the protocol is NOT supported is the one
    // case the queue notice must be findable in.
    it("N1-find: is findable when the session says the protocol is NOT supported", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(72, "assistant"),
        segments: [
          errorSegment("queue-pause-n1", QUEUE_PAUSED_AFTER_ERROR_CODE),
        ],
      };
      const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        queuePauseReasonProtocolSupported: false,
      })[0];

      expect(
        row.units.some(
          (unit) => unit.unitId === chatFindSegmentUnitId("queue-pause-n1"),
        ),
      ).toBe(true);
      expect(rowSearchText(row)).toContain("queued message was held");
    });

    // N3-find: no session (`null`) drops it, same as a supported session.
    it("N3-find: is not findable when the 4th argument is null", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(73, "assistant"),
        segments: [
          errorSegment("queue-pause-n3", QUEUE_PAUSED_AFTER_ERROR_CODE),
        ],
      };
      const row = buildChatFindRows(
        [assistant],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )[0];

      expect(
        row.units.some(
          (unit) => unit.unitId === chatFindSegmentUnitId("queue-pause-n3"),
        ),
      ).toBe(false);
      expect(rowSearchText(row)).not.toContain("queued message was held");
    });
  });

  describe("a fallback-cancellation notice", () => {
    const CANCEL_TITLE =
      "Fallback ended - no further providers will be tried for this turn";
    const CANCEL_MESSAGE = "What was tried is recorded below.";

    function cancellationNotice(input: {
      readonly id: string;
      readonly codeValue: string;
      readonly causeValue: string;
    }): MessageSegment {
      return {
        id: input.id,
        kind: "provider_notice",
        status: "completed",
        noticeKind: "fallback_settled",
        tone: "info",
        title: CANCEL_TITLE,
        message: CANCEL_MESSAGE,
        details: [
          { label: "Code", value: input.codeValue },
          { label: "Cause", value: input.causeValue },
        ],
        receipt: null,
        parentId: null,
      };
    }

    it.each([
      ["true", true],
      ["false", false],
    ] as const)(
      "X-find: is NOT indexed with the 4th argument %s",
      (_label, protocolSupported) => {
        const assistant: ChatMessageModel = {
          ...makeMessage(80, "assistant"),
          segments: [
            cancellationNotice({
              id: "fallback-settled:xfind",
              codeValue: "FALLBACK_CANCELLED",
              causeValue: "You chose not to switch",
            }),
          ],
        };
        const row = buildChatFindRows(
          [assistant],
          TILE_INSTANCE_ID,
          new Set(),
          {
            ...PLAIN_FIND_RENDERING,
            queuePauseReasonProtocolSupported: protocolSupported,
          },
        )[0];

        expect(
          row.units.some(
            (unit) =>
              unit.unitId === chatFindSegmentUnitId("fallback-settled:xfind"),
          ),
        ).toBe(false);
        expect(rowSearchText(row)).not.toContain(CANCEL_TITLE);
      },
    );

    it("the FALLBACK_EXHAUSTED variant IS indexed", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(81, "assistant"),
        segments: [
          cancellationNotice({
            id: "fallback-settled:exhausted",
            codeValue: "FALLBACK_EXHAUSTED",
            causeValue: "Every step was tried",
          }),
        ],
      };
      const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        queuePauseReasonProtocolSupported: true,
      })[0];

      expect(
        row.units.some(
          (unit) =>
            unit.unitId === chatFindSegmentUnitId("fallback-settled:exhausted"),
        ),
      ).toBe(true);
      expect(rowSearchText(row)).toContain(CANCEL_TITLE);
    });

    // The hide keys ONLY on the Code field, never on the Cause prose.
    it("a Code=EXHAUSTED notice whose Cause prose mentions cancellation IS indexed", () => {
      const assistant: ChatMessageModel = {
        ...makeMessage(82, "assistant"),
        segments: [
          cancellationNotice({
            id: "fallback-settled:cause-prose",
            codeValue: "FALLBACK_EXHAUSTED",
            causeValue: "You chose to cancel this run",
          }),
        ],
      };
      const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
        ...PLAIN_FIND_RENDERING,
        queuePauseReasonProtocolSupported: true,
      })[0];

      expect(
        row.units.some(
          (unit) =>
            unit.unitId ===
            chatFindSegmentUnitId("fallback-settled:cause-prose"),
        ),
      ).toBe(true);
      expect(rowSearchText(row)).toContain(CANCEL_TITLE);
    });
  });
});

// Layout > Chat > Thinking is Hidden: the renderer draws no reasoning, so
// Find must not emit units for it either - a match nobody could paint or
// navigate to.
describe("buildChatFindRows - hideReasoning", () => {
  it("emits no reasoning units for a reasoning-only run", () => {
    const assistant: ChatMessageModel = {
      ...makeMessage(6, "assistant"),
      segments: [
        {
          id: "reasoning-hidden",
          kind: "reasoning",
          markdown: "private chain of thought",
          isStreaming: false,
          durationMs: 2000,
        },
      ],
    };

    const row = buildChatFindRows([assistant], TILE_INSTANCE_ID, new Set(), {
      ...PLAIN_FIND_RENDERING,
      hideReasoning: true,
      queuePauseReasonProtocolSupported: true,
    })[0];

    expect(row.units).toEqual([]);
    expect(rowSearchText(row)).not.toContain("Thought");
  });
});

function startedCommand(id: string, parentId: string | null): ToolSegment {
  return {
    ...sendTool(id, ""),
    agentMessageSend: null,
    inputSummary: "deploy watcher",
    inputDetail: { kind: "command", command: "tail -f deploy.log" },
    managedCommand: {
      event: "started",
      commandId: "cmd-1",
      description: "deploy watcher",
      monitoring: true,
      cwd: null,
    },
    parentId,
  };
}

function interviewSegment(
  id: string,
  status: InterviewSegment["status"],
): InterviewSegment {
  return {
    id,
    kind: "interview",
    status,
    toolName: "AskUserQuestion",
    questions: [
      {
        questionId: "q1",
        question: "Where should this deploy?",
        header: null,
        options: [],
        multiSelect: false,
        allowsCustomAnswer: null,
      },
    ],
    answers:
      status === "errored"
        ? []
        : [
            {
              questionId: "q1",
              question: "Where should this deploy?",
              values: ["Staging"],
              notes: null,
              selection: null,
            },
          ],
    draftAnswers: [],
    outcome: status === "errored" ? "failed" : "answered",
    settlement: null,
    error: status === "errored" ? "Provider stopped" : null,
    delivery: null,
    forkedWithoutAnswer: false,
  };
}

function rowSearchText(row: ChatFindRow): string {
  return row.units.map((unit) => unit.text).join("\n");
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("buildSubagentChatFindRows", () => {
  const OPEN_ID = "open-card";

  function openCard(patch: Partial<SubagentSegment>): SubagentSegment {
    return {
      id: OPEN_ID,
      kind: "subagent",
      name: "Opener",
      agentType: null,
      task: "Open task words",
      progressUpdates: [],
      result: null,
      isStreaming: false,
      endState: null,
      stopped: false,
      startedAt: 1,
      durationMs: 10,
      spawnToolCallId: null,
      parentId: null,
      workflowMeta: null,
      toolImageResults: [],
      children: [],
      ...patch,
    };
  }

  function nestedCard(): SubagentSegment {
    return {
      ...openCard({ id: "nested-card", name: "Nested", task: "Nested task" }),
      parentId: OPEN_ID,
      children: [
        {
          id: "nested-text",
          kind: "text",
          markdown: "nested words",
          isStreaming: false,
          parentId: "nested-card",
        },
      ],
    };
  }

  function toolChild(): ToolSegment {
    const input = { command: "ls" };
    return {
      id: "tool-1",
      kind: "tool",
      toolName: "Bash",
      inputSummary: deriveToolInputSummary("Bash", input),
      inputDetail: deriveToolInputDetail("Bash", input),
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
      startedAt: 0,
      durationMs: null,
      parentId: OPEN_ID,
    };
  }

  const childText: TextSegment = {
    id: "open-child-text",
    kind: "text",
    markdown: "Child prose.",
    isStreaming: false,
    parentId: OPEN_ID,
  };

  it("gives no rows for a card that left the transcript", () => {
    expect(buildSubagentChatFindRows(null, SUBAGENT_READING)).toEqual([]);
  });

  it("orders task, child text and nested header, rooted at the view", () => {
    const rows = buildSubagentChatFindRows(
      openCard({
        result: "Ignored result",
        children: [childText, nestedCard()],
      }),
      SUBAGENT_READING,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].messageId).toBe(subagentChatFindRowId(OPEN_ID));
    const ids = rows[0].units.map((unit) => unit.unitId);
    expect(ids.slice(0, 3)).toEqual([
      chatFindSubagentChatTaskUnitId(OPEN_ID),
      chatFindSegmentUnitId("open-child-text"),
      chatFindSubagentHeaderUnitId("nested-card"),
    ]);
    expect(rows[0].units[0].owningChain).toEqual([]);
    expect(rows[0].units[1].owningChain).toEqual([]);
    expect(rows[0].units[2].owningChain).toEqual([]);
    expect(ids).not.toContain(chatFindSubagentChatResultUnitId(OPEN_ID));
    expect(ids).not.toContain(chatFindSubagentHeaderUnitId(OPEN_ID));
    expect(ids).not.toContain(chatFindSubagentBodyUnitId(OPEN_ID));
    expect(ids).not.toContain(
      chatFindSubagentHeaderUnitId(derivePromotedSubagentRenderId(OPEN_ID)),
    );
  });

  it("emits the result unit last when the children hold no text", () => {
    const rows = buildSubagentChatFindRows(
      openCard({
        result: "Final answer",
        children: [toolChild()],
      }),
      SUBAGENT_READING,
    );
    const units = rows[0].units;
    const last = units[units.length - 1];
    expect(last.unitId).toBe(chatFindSubagentChatResultUnitId(OPEN_ID));
    expect(last.text).toBe("Final answer");
    expect(last.owningChain).toEqual([]);
  });
});

describe("chat find projection of a compaction", () => {
  function findUnitsOf(
    persisted: Record<string, unknown>,
  ): ReadonlyArray<ChatFindRow["units"][number]> {
    return buildChatFindRows(
      renderedCompactionMessages(persisted),
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units);
  }

  it.each(["manual", "auto"])(
    "counts nothing of a not-applied %s compaction",
    (trigger) => {
      expect(
        findUnitsOf(persistedCompaction({ notApplied: true, trigger })),
      ).toEqual([]);
    },
  );

  it.each([
    ["a failed compaction's error", {}, REFUSED_COMPACTION_ERROR],
    [
      "a completed compaction's summary as drawn",
      { status: "completed", summary: "The **folded** context", error: null },
      "The folded context",
    ],
  ])("counts %s, under a card a match opens", (_name, overrides, text) => {
    const units = findUnitsOf(persistedCompaction(overrides));

    expect(units).toEqual([
      expect.objectContaining({
        text,
        owningChain: [
          deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, units[0].unitId),
        ],
      }),
    ]);
  });
});

describe("the find unit of a message sent with traycer_send_message", () => {
  function sendSegment(id: string, receiverAgentId: string): ToolSegment {
    const input = { toAgentId: receiverAgentId, message: "Found the bug." };
    return {
      id,
      kind: "tool",
      toolName: "traycer_a2a/traycer_send_message",
      inputSummary: deriveToolInputSummary(
        "traycer_a2a/traycer_send_message",
        input,
      ),
      inputDetail: deriveToolInputDetail(
        "traycer_a2a/traycer_send_message",
        input,
      ),
      taskTodoItems: null,
      error: null,
      agentMessageSend: {
        receiverAgentId,
        message: "Found the bug.",
        responseId: null,
        expectReply: false,
      },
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
      durationMs: null,
      startedAt: 0,
      parentId: null,
    };
  }

  function bodyUnitOf(segment: ToolSegment) {
    const assistant: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [segment],
    };
    const rows = buildChatFindRows(
      [assistant],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    );
    return rows
      .flatMap((row) => row.units)
      .find((unit) => unit.unitId === chatFindA2ASendBodyUnitId(segment.id));
  }

  it("sits under no collapsible when the message is to the person, who sees plain text with nothing to open", () => {
    const unit = bodyUnitOf(
      sendSegment("send-person", COURIER_PERSON_RECIPIENT),
    );

    expect(unit?.text).toBe("Found the bug.");
    expect(unit?.owningChain).toEqual([]);
  });

  it("sits under the card's collapsible when the message is to an agent", () => {
    const unit = bodyUnitOf(sendSegment("send-agent", "agent-receiver-1"));

    expect(unit?.text).toBe("Found the bug.");
    expect(unit?.owningChain).toEqual([
      deriveA2ASendCollapsibleKey(TILE_INSTANCE_ID, "send-agent"),
    ]);
  });
});

describe("chat find projection of a request answer", () => {
  it("indexes an agent's message but not Traycer's message carrying a person's answer", () => {
    const fromAgent = (id: string, agentId: string): ChatMessageModel => ({
      ...makeMessage(3, "user"),
      id,
      content: "Use the staging database",
      agentSenderInfo: {
        agentId,
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    });
    const text = (message: ChatMessageModel): string =>
      buildChatFindRows(
        [message],
        TILE_INSTANCE_ID,
        new Set(),
        PLAIN_FIND_RENDERING,
      )
        .map(rowSearchText)
        .join("\n");

    expect(text(fromAgent("message-3", "agent-2"))).toContain("staging");
    expect(
      text(
        fromAgent(
          requestAnswerMessageId("req-1"),
          TRAYCER_SYSTEM_SENDER_AGENT_ID,
        ),
      ),
    ).not.toContain("staging");
  });
});

describe("chat find projection: a person's reaction row", () => {
  const RENDERING = PLAIN_FIND_RENDERING;

  function typed(index: number, text: string): ChatMessageModel {
    return {
      ...makeMessage(index, "user"),
      content: text,
      structuredContent: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      segments: [
        {
          id: `typed-${String(index)}`,
          kind: "text",
          markdown: text,
          isStreaming: false,
        },
      ],
    };
  }

  function reaction(index: number): ChatMessageModel {
    return {
      ...makeMessage(index, "user"),
      content: "👍",
      structuredContent: personReactionContent({
        onMessageId: "record-1",
        onBlockId: "block-1",
        emoji: "👍",
      }),
      segments: [
        {
          id: `reaction-${String(index)}`,
          kind: "text",
          markdown: "👍",
          isStreaming: false,
        },
      ],
    };
  }

  it("has no units, and leaves the rows around it as they were", () => {
    const before = typed(1, "Please review the release notes");
    const after = typed(3, "Thanks for checking");

    const withReaction = buildChatFindRows(
      [before, reaction(2), after],
      TILE_INSTANCE_ID,
      new Set(),
      RENDERING,
    );
    const without = buildChatFindRows(
      [before, after],
      TILE_INSTANCE_ID,
      new Set(),
      RENDERING,
    );

    expect(withReaction).toHaveLength(3);
    expect(withReaction[1]?.units).toEqual([]);
    expect(withReaction[0]).toEqual(without[0]);
    expect(withReaction[2]).toEqual(without[1]);
    expect(withReaction[0]?.units.length).toBeGreaterThan(0);
  });
});
