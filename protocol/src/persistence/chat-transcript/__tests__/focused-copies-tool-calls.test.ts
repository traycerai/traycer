import { beforeEach, describe, expect, it } from "vitest";
import {
  focusedEncodedBytes,
  neutralToolCallCopy,
  pullRequestCommandStandIn,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  focusedTurnSlices,
  type FocusedSliceModel,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  ARTIFACT_STAMP,
  commandBlock,
  INPUT_REQUEST_STAMP,
  parseBlock,
  REACTION_STAMP,
  resetBlockSeq,
  toolCall,
} from "./support/focused-records";

const EMPTY_PERSON_SEND = {
  receiverAgentId: "person",
  message: "",
  responseId: null,
  expectReply: false,
};

const EMPTY_ARTIFACT_MARKER = {
  artifactId: "-",
  title: "",
  manifest: { files: {}, capturedAt: 0 },
  originChatId: "-",
};

function sliceModelFor(blocks: readonly OpenContentBlock[]): FocusedSliceModel {
  const result = focusedTurnSlices({
    slices: [
      {
        chunkIndex: 0,
        split: false,
        blockIds: blocks.map((block) => block.blockId),
      },
    ],
    blocksById: new Map(blocks.map((block) => [block.blockId, block])),
    harnessId: "claude",
    events: [],
  });
  if (result === "unknown") {
    throw new Error("expected classified slice");
  }
  const slice = result.get(0);
  if (slice === undefined) {
    throw new Error("missing chunk 0");
  }
  return slice;
}

function singleSliceModel(block: OpenContentBlock): FocusedSliceModel {
  return sliceModelFor([block]);
}

function sortedJsonKeys(value: unknown): readonly string[] {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected JSON object");
  }
  return Object.keys(parsed).sort();
}

function parseTool(extra: Record<string, unknown>) {
  const block = parseBlock(toolCall(extra));
  if (block.type !== "tool_call") throw new Error("expected tool_call");
  return block;
}

function parseCommand(extra: Record<string, unknown>) {
  const block = parseBlock(commandBlock(extra));
  if (block.type !== "command") throw new Error("expected command");
  return block;
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies tool calls", () => {
  it("strips private markers from tool input, output, send routing, non-person sends, and request tool inputs", () => {
    const personCall = parseTool({
      blockId: "t-person",
      toolName: "traycer_send_message",
      inputSummary: "PRIVATE-MARKER-1",
      inputDetail: { kind: "command", command: "PRIVATE-MARKER-2" },
      progress: "PRIVATE-MARKER-3",
      backgroundOutput: {
        stdout: "PRIVATE-MARKER-4",
        stderr: "",
        truncated: false,
      },
      agentMessageSend: {
        receiverAgentId: "person",
        message: "hello person",
        responseId: "PRIVATE-MARKER-5",
        expectReply: true,
      },
      request: INPUT_REQUEST_STAMP,
    });
    const nonPersonCall = parseTool({
      blockId: "t-agent",
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId: "worker-1",
        message: "PRIVATE-MARKER-6",
        responseId: "PRIVATE-MARKER-7",
        expectReply: true,
      },
    });

    const personCopy = toolCallCopy(personCall);
    const nonPersonCopy = toolCallCopy(nonPersonCall);
    const neutralCopy = neutralToolCallCopy(personCall);

    const markers = [
      "PRIVATE-MARKER-1",
      "PRIVATE-MARKER-2",
      "PRIVATE-MARKER-3",
      "PRIVATE-MARKER-4",
      "PRIVATE-MARKER-5",
      "PRIVATE-MARKER-6",
      "PRIVATE-MARKER-7",
    ];
    for (const copy of [personCopy, nonPersonCopy, neutralCopy]) {
      const json = JSON.stringify(copy);
      for (const marker of markers) {
        expect(json).not.toContain(marker);
      }
    }
  });

  it("keeps a person send's message and quote with neutral routing, and drops a non-person send", () => {
    const personSend = parseTool({
      blockId: "t-send",
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "done",
        responseId: "resp-1",
        expectReply: true,
      },
      quotedPersonMessage: {
        messageId: "m-0",
        text: "please check",
        senderUserId: "u-1",
      },
    });
    const copy = toolCallCopy(personSend);
    expect(copy.agentMessageSend).toEqual({
      receiverAgentId: "person",
      message: "done",
      responseId: null,
      expectReply: false,
    });
    expect(copy.quotedPersonMessage).toEqual({
      messageId: "m-0",
      text: "please check",
      senderUserId: "u-1",
    });

    const agentSend = parseTool({
      blockId: "t-agent-send",
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId: "worker-1",
        message: "internal",
        responseId: null,
        expectReply: false,
      },
    });
    expect(toolCallCopy(agentSend).agentMessageSend).toBeNull();
  });

  it("keeps a person send's next steps, and drops them from a failed send and from a send to an agent", () => {
    const send = (receiverAgentId: string, extra: Record<string, unknown>) =>
      parseTool({
        blockId: `t-${receiverAgentId}`,
        toolName: "traycer_reply",
        agentMessageSend: {
          receiverAgentId,
          message: "done",
          responseId: null,
          expectReply: false,
        },
        nextSteps: ["Go ahead", "Hold off"],
        ...extra,
      });

    expect(toolCallCopy(send("person", {})).nextSteps).toEqual([
      "Go ahead",
      "Hold off",
    ]);
    expect(
      toolCallCopy(send("person", { status: "errored", error: "x" })).nextSteps,
    ).toBeUndefined();
    expect(toolCallCopy(send("worker-1", {})).nextSteps).toBeUndefined();
  });

  it("replaces a failed person send's error with the neutral constant without leaking the original error", () => {
    const failed = parseTool({
      blockId: "t-fail",
      toolName: "traycer_send_message",
      status: "errored",
      error: "PRIVATE-MARKER-ERR",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "attempted",
        responseId: null,
        expectReply: false,
      },
    });
    const copy = toolCallCopy(failed);
    expect(copy.error).toBe("The message was not sent.");
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-MARKER-ERR");
  });

  it("keeps reaction marks alongside a card payload and enforces request > send > artifact precedence", () => {
    const artifactAndReaction = toolCallCopy(
      parseTool({
        blockId: "t-art-react",
        toolName: "WriteArtifact",
        artifact: ARTIFACT_STAMP,
        personReaction: REACTION_STAMP,
      }),
    );
    expect(artifactAndReaction.artifact).toEqual({
      ...ARTIFACT_STAMP,
      originChatId: "-",
    });
    expect(artifactAndReaction.personReaction).toEqual(REACTION_STAMP);

    const requestAndReaction = toolCallCopy(
      parseTool({
        blockId: "t-req-react",
        toolName: "Ask",
        request: INPUT_REQUEST_STAMP,
        personReaction: REACTION_STAMP,
      }),
    );
    expect(requestAndReaction.request).toEqual(INPUT_REQUEST_STAMP);
    expect(requestAndReaction.personReaction).toEqual(REACTION_STAMP);

    const requestAndSend = toolCallCopy(
      parseTool({
        blockId: "t-req-send",
        toolName: "Ask",
        request: INPUT_REQUEST_STAMP,
        agentMessageSend: {
          receiverAgentId: "person",
          message: "MARKER-PRECEDENCE-SEND",
          responseId: null,
          expectReply: false,
        },
      }),
    );
    expect(requestAndSend.request).toEqual(INPUT_REQUEST_STAMP);
    expect(requestAndSend.agentMessageSend).toEqual(EMPTY_PERSON_SEND);
    expect(JSON.stringify(requestAndSend)).not.toContain(
      "MARKER-PRECEDENCE-SEND",
    );

    const sendAndArtifact = toolCallCopy(
      parseTool({
        blockId: "t-send-art",
        toolName: "traycer_send_message",
        agentMessageSend: {
          receiverAgentId: "person",
          message: "attached",
          responseId: null,
          expectReply: false,
        },
        artifact: ARTIFACT_STAMP,
      }),
    );
    expect(sendAndArtifact.agentMessageSend?.message).toBe("attached");
    expect(sendAndArtifact.artifact).toEqual(EMPTY_ARTIFACT_MARKER);

    const requestAndArtifact = toolCallCopy(
      parseTool({
        blockId: "t-req-art",
        toolName: "Ask",
        request: INPUT_REQUEST_STAMP,
        artifact: ARTIFACT_STAMP,
      }),
    );
    expect(requestAndArtifact.request).toEqual(INPUT_REQUEST_STAMP);
    expect(requestAndArtifact.artifact).toEqual(EMPTY_ARTIFACT_MARKER);
  });

  it("rebuilds request field pick and settlement answer value by value with fresh optionIds arrays", () => {
    const call = parseTool({
      blockId: "t-req-deep",
      toolName: "Ask",
      request: {
        requestId: "req-deep",
        input: {
          title: "Pick one",
          fields: [
            {
              fieldId: "f-1",
              label: "Choice",
              details: null,
              type: "choice",
              options: [
                {
                  id: "opt-1",
                  label: "First",
                  description: null,
                  preview: null,
                },
              ],
              allowsCustomAnswer: false,
              pick: { optionIds: ["opt-1"], text: "picked" },
            },
          ],
        },
        secret: null,
        settlement: {
          outcome: "answered",
          at: 2,
          by: "owner",
          answers: [
            {
              fieldId: "f-1",
              value: { optionIds: ["opt-1"], text: "answered" },
            },
          ],
          note: null,
        },
      },
    });

    const originalPick = call.request?.input?.fields[0]?.pick;
    const originalAnswerValue = call.request?.settlement?.answers[0]?.value;
    if (
      originalPick === null ||
      originalPick === undefined ||
      originalAnswerValue === undefined
    ) {
      throw new Error("expected pick and answer value in fixture");
    }

    const copy = toolCallCopy(call);
    const copiedPick = copy.request?.input?.fields[0]?.pick;
    const copiedAnswerValue = copy.request?.settlement?.answers[0]?.value;
    if (
      copiedPick === null ||
      copiedPick === undefined ||
      copiedAnswerValue === undefined
    ) {
      throw new Error("expected copied pick and answer value");
    }

    expect(copiedPick).not.toBe(originalPick);
    expect(copiedPick.optionIds).not.toBe(originalPick.optionIds);
    expect(copiedAnswerValue).not.toBe(originalAnswerValue);
    expect(copiedAnswerValue.optionIds).not.toBe(originalAnswerValue.optionIds);
    expect(sortedJsonKeys(copiedPick)).toEqual(["optionIds", "text"]);
    expect(sortedJsonKeys(copiedAnswerValue)).toEqual(["optionIds", "text"]);

    originalPick.optionIds.push("mutated-pick");
    originalAnswerValue.optionIds.push("mutated-answer");
    expect(copiedPick.optionIds).toEqual(["opt-1"]);
    expect(copiedAnswerValue.optionIds).toEqual(["opt-1"]);
  });

  it("neutralizes arbitrary tool names while keeping image_generation and create_pull_request", () => {
    const pathNamed = toolCallCopy(
      parseTool({
        blockId: "t-path-name",
        toolName: "read: src/editor.ts",
      }),
    );
    expect(pathNamed.toolName).toBe("tool");
    expect(JSON.stringify(pathNamed)).not.toContain("src/editor.ts");

    const imageGen = toolCallCopy(
      parseTool({
        blockId: "t-img-gen",
        toolName: "image_generation",
      }),
    );
    expect(imageGen.toolName).toBe("image_generation");

    const prTool = toolCallCopy(
      parseTool({
        blockId: "t-gh-pr",
        toolName: "github/create_pull_request",
        inputDetail: {
          kind: "fields",
          entries: [
            { key: "owner", label: "Owner", value: "Acme" },
            { key: "repo", label: "Repo", value: "A" },
          ],
        },
      }),
    );
    expect(prTool.toolName).toBe("create_pull_request");
  });

  it("drops displaced stamps and private text on mixed-stamp tool calls, and replaces artifact originChatId", () => {
    const erroredSendWithReaction = parseTool({
      blockId: "t-err-send-react",
      toolName: "traycer_send_message",
      status: "errored",
      error: "MARKER-ERR-REASON",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "MARKER-FAILED-SEND-TEXT",
        responseId: "MARKER-FAILED-RESP",
        expectReply: true,
      },
      quotedPersonMessage: {
        messageId: "m-q1",
        text: "MARKER-FAILED-QUOTE",
        senderUserId: "u-1",
      },
      personReaction: REACTION_STAMP,
    });
    const erroredSendCopy = toolCallCopy(erroredSendWithReaction);
    expect(erroredSendCopy.personReaction).toEqual(REACTION_STAMP);
    expect(erroredSendCopy.agentMessageSend).toEqual({
      receiverAgentId: "person",
      message: "",
      responseId: null,
      expectReply: false,
    });
    expect(erroredSendCopy.quotedPersonMessage).toBeUndefined();
    expect(erroredSendCopy.error).toBe("The message was not sent.");
    const erroredJson = JSON.stringify(erroredSendCopy);
    expect(erroredJson).not.toContain("MARKER-ERR-REASON");
    expect(erroredJson).not.toContain("MARKER-FAILED-SEND-TEXT");
    expect(erroredJson).not.toContain("MARKER-FAILED-QUOTE");
    expect(erroredJson).not.toContain("MARKER-FAILED-RESP");

    const streamingSend = parseTool({
      blockId: "t-stream-send",
      toolName: "traycer_send_message",
      status: "streaming",
      error: null,
      agentMessageSend: {
        receiverAgentId: "person",
        message: "MARKER-STREAMING-SEND",
        responseId: null,
        expectReply: false,
      },
    });
    const streamingCopy = toolCallCopy(streamingSend);
    expect(streamingCopy.agentMessageSend).toEqual({
      receiverAgentId: "person",
      message: "",
      responseId: null,
      expectReply: false,
    });
    expect(streamingCopy.error).toBeNull();
    expect(JSON.stringify(streamingCopy)).not.toContain(
      "MARKER-STREAMING-SEND",
    );

    const requestAndSend = parseTool({
      blockId: "t-mixed-req-send",
      toolName: "Ask",
      request: INPUT_REQUEST_STAMP,
      agentMessageSend: {
        receiverAgentId: "person",
        message: "MARKER-DISPLACED-SEND-TEXT",
        responseId: null,
        expectReply: false,
      },
    });
    const requestAndSendCopy = toolCallCopy(requestAndSend);
    expect(requestAndSendCopy.request).toEqual(INPUT_REQUEST_STAMP);
    expect(requestAndSendCopy.agentMessageSend).toEqual(EMPTY_PERSON_SEND);
    expect(JSON.stringify(requestAndSendCopy)).not.toContain(
      "MARKER-DISPLACED-SEND-TEXT",
    );

    const cleanSendAndArtifact = parseTool({
      blockId: "t-mixed-send-art",
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "visible send",
        responseId: null,
        expectReply: false,
      },
      artifact: {
        artifactId: "a-disp-1",
        title: "MARKER-ART-TITLE-1",
        manifest: {
          files: {
            "MARKER-ART-PATH-1.md": {
              sha256: "a".repeat(64),
              byteLength: 10,
              mediaType: "text/markdown",
            },
          },
          capturedAt: 1,
        },
        originChatId: "MARKER-ART-ORIGIN-1",
      },
    });
    const cleanSendAndArtifactCopy = toolCallCopy(cleanSendAndArtifact);
    expect(cleanSendAndArtifactCopy.agentMessageSend?.message).toBe(
      "visible send",
    );
    expect(cleanSendAndArtifactCopy.artifact).toEqual(EMPTY_ARTIFACT_MARKER);
    const cleanSendArtJson = JSON.stringify(cleanSendAndArtifactCopy);
    expect(cleanSendArtJson).not.toContain("MARKER-ART-TITLE-1");
    expect(cleanSendArtJson).not.toContain("MARKER-ART-PATH-1.md");
    expect(cleanSendArtJson).not.toContain("MARKER-ART-ORIGIN-1");

    const requestAndArtifact = parseTool({
      blockId: "t-mixed-req-art",
      toolName: "Ask",
      request: INPUT_REQUEST_STAMP,
      artifact: {
        artifactId: "a-disp-2",
        title: "MARKER-ART-TITLE-2",
        manifest: {
          files: {
            "MARKER-ART-PATH-2.md": {
              sha256: "b".repeat(64),
              byteLength: 12,
              mediaType: "text/markdown",
            },
          },
          capturedAt: 1,
        },
        originChatId: "MARKER-ART-ORIGIN-2",
      },
    });
    const requestAndArtifactCopy = toolCallCopy(requestAndArtifact);
    expect(requestAndArtifactCopy.request).toEqual(INPUT_REQUEST_STAMP);
    expect(requestAndArtifactCopy.artifact).toEqual(EMPTY_ARTIFACT_MARKER);
    const reqArtJson = JSON.stringify(requestAndArtifactCopy);
    expect(reqArtJson).not.toContain("MARKER-ART-TITLE-2");
    expect(reqArtJson).not.toContain("MARKER-ART-PATH-2.md");

    const erroredSendAndArtifact = parseTool({
      blockId: "t-mixed-err-art",
      toolName: "traycer_send_message",
      status: "errored",
      error: "MARKER-ERR-ART",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "MARKER-ERR-ART-MSG",
        responseId: null,
        expectReply: false,
      },
      artifact: {
        artifactId: "a-disp-3",
        title: "MARKER-ART-TITLE-3",
        manifest: {
          files: {
            "MARKER-ART-PATH-3.md": {
              sha256: "c".repeat(64),
              byteLength: 14,
              mediaType: "text/markdown",
            },
          },
          capturedAt: 1,
        },
        originChatId: "MARKER-ART-ORIGIN-3",
      },
    });
    const erroredSendAndArtifactCopy = toolCallCopy(erroredSendAndArtifact);
    expect(erroredSendAndArtifactCopy.artifact).toEqual(EMPTY_ARTIFACT_MARKER);
    expect(erroredSendAndArtifactCopy.agentMessageSend?.message).toBe("");
    expect(erroredSendAndArtifactCopy.error).toBe("The message was not sent.");
    const errArtJson = JSON.stringify(erroredSendAndArtifactCopy);
    expect(errArtJson).not.toContain("MARKER-ERR-ART");
    expect(errArtJson).not.toContain("MARKER-ERR-ART-MSG");
    expect(errArtJson).not.toContain("MARKER-ART-TITLE-3");
    expect(errArtJson).not.toContain("MARKER-ART-PATH-3.md");

    const artifactOnly = toolCallCopy(
      parseTool({
        blockId: "t-art-origin",
        toolName: "WriteArtifact",
        artifact: {
          ...ARTIFACT_STAMP,
          originChatId: "MARKER-ORIGIN-CHAT-ID",
        },
      }),
    );
    expect(artifactOnly.artifact?.originChatId).toBe("-");
    expect(JSON.stringify(artifactOnly)).not.toContain("MARKER-ORIGIN-CHAT-ID");

    for (const [original, copy] of [
      [erroredSendWithReaction, erroredSendCopy],
      [streamingSend, streamingCopy],
      [requestAndSend, requestAndSendCopy],
      [cleanSendAndArtifact, cleanSendAndArtifactCopy],
      [requestAndArtifact, requestAndArtifactCopy],
      [erroredSendAndArtifact, erroredSendAndArtifactCopy],
    ] as const) {
      const originalSlice = singleSliceModel(original);
      const copySlice = singleSliceModel(copy);
      expect(copySlice.drawnIds).toEqual(originalSlice.drawnIds);
      expect(copySlice.decorationIds).toEqual(originalSlice.decorationIds);
    }
  });

  it("drops the form and settlement answers when a request carries both a secret and a form", () => {
    const secretAndForm = parseTool({
      blockId: "t-secret-form",
      toolName: "Ask",
      request: {
        requestId: "req-sec-1",
        input: {
          title: "MARKER-SECRET-FORM-TITLE",
          fields: [
            {
              fieldId: "f-sec",
              label: "Hidden field",
              details: null,
              type: "choice",
              options: [
                {
                  id: "opt-1",
                  label: "One",
                  description: null,
                  preview: null,
                },
              ],
              allowsCustomAnswer: false,
              pick: {
                optionIds: ["opt-1"],
                text: "MARKER-SECRET-FORM-PICK",
              },
            },
          ],
        },
        secret: {
          name: "API_TOKEN",
          reason: "Authenticate requests",
        },
        settlement: {
          outcome: "provided",
          at: 3,
          by: "owner",
          answers: [
            {
              fieldId: "f-sec",
              value: {
                optionIds: ["opt-1"],
                text: "MARKER-SECRET-FORM-ANSWER",
              },
            },
          ],
          note: null,
        },
      },
    });

    const copy = toolCallCopy(secretAndForm);
    expect(copy.request?.secret).toEqual({
      name: "API_TOKEN",
      reason: "Authenticate requests",
    });
    expect(copy.request?.input).toBeNull();
    expect(copy.request?.settlement?.answers).toEqual([]);
    const json = JSON.stringify(copy);
    expect(json).not.toContain("MARKER-SECRET-FORM-TITLE");
    expect(json).not.toContain("MARKER-SECRET-FORM-PICK");
    expect(json).not.toContain("MARKER-SECRET-FORM-ANSWER");
  });

  it("keeps lift markers on a copy because a copy is a payload while nesting is assembled by the turn body", () => {
    const card = parseTool({
      blockId: "card-subagent",
      toolName: "Agent",
    });
    const childReqSend = parseTool({
      blockId: "child-req-send",
      parentBlockId: card.blockId,
      toolName: "Ask",
      request: INPUT_REQUEST_STAMP,
      agentMessageSend: {
        receiverAgentId: "person",
        message: "MARKER-NESTED-HIDDEN-SEND",
        responseId: null,
        expectReply: false,
      },
    });
    const childReqArt = parseTool({
      blockId: "child-req-art",
      parentBlockId: card.blockId,
      toolName: "Ask",
      request: INPUT_REQUEST_STAMP,
      artifact: {
        ...ARTIFACT_STAMP,
        title: "MARKER-NESTED-HIDDEN-ARTIFACT",
      },
    });

    const copyReqSend = toolCallCopy(childReqSend);
    const copyReqArt = toolCallCopy(childReqArt);

    const originalSlice = sliceModelFor([card, childReqSend, childReqArt]);
    const copySlice = sliceModelFor([card, copyReqSend, copyReqArt]);

    expect(originalSlice.drawnIds).toEqual(["child-req-send", "child-req-art"]);
    expect(copySlice.drawnIds).toEqual(originalSlice.drawnIds);
    expect(JSON.stringify(copyReqSend)).not.toContain(
      "MARKER-NESTED-HIDDEN-SEND",
    );
    expect(JSON.stringify(copyReqArt)).not.toContain(
      "MARKER-NESTED-HIDDEN-ARTIFACT",
    );
  });

  it("produces repository-only stand-ins for PR tool calls and command blocks, and null for non-PR commands", () => {
    const prTool = toolCallCopy(
      parseTool({
        blockId: "t-pr",
        toolName: "Bash",
        inputSummary: "PRIVATE-TITLE",
        inputDetail: {
          kind: "command",
          command: "/bin/zsh -lc 'gh pr create --repo Acme/A'",
        },
      }),
    );
    expect(prTool.toolName).toBe("create_pull_request");
    expect(prTool.inputDetail).toEqual({
      kind: "fields",
      entries: [
        { key: "owner", label: "Owner", value: "acme" },
        { key: "repo", label: "Repository", value: "a" },
      ],
    });
    expect(JSON.stringify(prTool)).not.toContain("PRIVATE-TITLE");

    const prCmd = pullRequestCommandStandIn(
      parseCommand({
        blockId: "c-pr",
        command: "/bin/zsh -lc 'gh pr create --repo Acme/A --title PRIVATE'",
        cwd: "private/cwd",
      }),
    );
    expect(prCmd?.command).toBe("gh pr create --repo acme/a");
    expect(prCmd?.cwd).toBeNull();
    expect(JSON.stringify(prCmd)).not.toContain("PRIVATE");
    expect(JSON.stringify(prCmd)).not.toContain("private/cwd");

    expect(
      pullRequestCommandStandIn(
        parseCommand({ blockId: "c-other", command: "git status" }),
      ),
    ).toBeNull();
  });

  it("emits only the exact allowed top-level keys", () => {
    const copy = toolCallCopy(
      parseTool({ blockId: "t-keys", parentBlockId: null }),
    );
    expect(sortedJsonKeys(copy)).toEqual([
      "agentMessageDelivery",
      "agentMessageReceipt",
      "agentMessageSend",
      "artifact",
      "backgroundOutput",
      "backgroundTask",
      "blockId",
      "botSendReceipt",
      "endedAt",
      "error",
      "feedbackDraft",
      "imageResults",
      "inputDetail",
      "inputSummary",
      "managedCommand",
      "mcpApp",
      "parentBlockId",
      "progress",
      "request",
      "sandbox",
      "startedAt",
      "status",
      "stopped",
      "taskTodoItems",
      "timestamp",
      "toolName",
      "type",
    ]);
  });

  it("counts UTF-8 bytes in focusedEncodedBytes", () => {
    const value = { text: "你".repeat(50) };
    const expected = new TextEncoder().encode(JSON.stringify(value)).length;
    expect(focusedEncodedBytes(value)).toBe(expected);
    expect(focusedEncodedBytes(value) - focusedEncodedBytes({ text: "" })).toBe(
      150,
    );
  });
});
