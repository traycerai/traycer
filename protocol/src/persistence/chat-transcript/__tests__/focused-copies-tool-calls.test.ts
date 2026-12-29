import type { DeferredTriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { beforeEach, describe, expect, it } from "vitest";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import {
  focusedEncodedBytes,
  neutralToolCallCopy,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  focusedTurnSlices,
  type FocusedSliceModel,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  ARTIFACT_STAMP,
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

const SKILL_CHANGE_STAMP = {
  operation: "create",
  environmentId: "env-1",
  skillId: "skill-1",
  version: "v1",
  name: "MARKER-SKILL-NAME",
  waiting: true,
};

const SKILL_CHANGE_MARKER = {
  operation: "update",
  environmentId: "-",
  skillId: "-",
  version: "-",
  name: "-",
  waiting: false,
};

const CONNECTOR_PROPOSAL_STAMP = {
  catalogueId: "github",
  reason: "PRIVATE-CONNECTOR-REASON",
  dismissed: true,
  channel: {
    state: "asked",
    name: null,
    url: null,
    server: { id: "1100000000000000001", name: "Acme" },
  },
  place: { name: "Launch team", state: "added" },
};

const TRIGGER_PROPOSAL_STAMP = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal", "error"] },
  reason: "PRIVATE-TRIGGER-REASON",
  instruction: "Label it.",
  installSnapshot: {
    state: "connected",
    installKeys: ["install-a", "install-b"],
  },
  dismissed: false,
};

const DEFERRED_STAMP: DeferredTriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal", "error"] },
  reason: "PRIVATE-DEFERRED-REASON",
  state: "waiting",
};

const SANDBOX_SETUP_PROPOSAL_STAMP = {
  versionId: "00000000-0000-4000-8000-000000000001",
  environmentId: "environment-private",
  repositories: [{ owner: "traycerai", repo: "traycer" }],
};

const CREATED_SANDBOX_STAMP = {
  sandboxId: "sandbox-private",
  hostId: "host-private",
  name: "private sandbox",
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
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
      sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
      sandbox: CREATED_SANDBOX_STAMP,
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
    expect(nonPersonCopy.agentMessageSend).toEqual({
      receiverAgentId: "worker-1",
      message: "",
      responseId: null,
      expectReply: false,
    });
    expect(nonPersonCopy.sandboxSetupProposal).toBeUndefined();
    expect(nonPersonCopy.sandbox).toBeNull();
    expect(JSON.stringify(nonPersonCopy)).not.toContain("environment-private");
    expect(JSON.stringify(nonPersonCopy)).not.toContain("sandbox-private");
  });

  it("keeps a person send's message and quote with neutral routing, and only the receiver of a send to an agent", () => {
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
    expect(toolCallCopy(agentSend).agentMessageSend).toEqual({
      receiverAgentId: "worker-1",
      message: "",
      responseId: null,
      expectReply: false,
    });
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

  it("neutralizes arbitrary tool names while keeping those the app reads", () => {
    const pathNamed = toolCallCopy(
      parseTool({
        blockId: "t-path-name",
        toolName: "read: src/editor.ts",
      }),
    );
    expect(pathNamed.toolName).toBe("tool");
    expect(JSON.stringify(pathNamed)).not.toContain("src/editor.ts");

    for (const toolName of [
      "image_generation",
      "traycer_finish_skill_review",
      "traycer_reconcile_skill",
    ])
      expect(
        toolCallCopy(parseTool({ blockId: `t-${toolName}`, toolName }))
          .toolName,
      ).toBe(toolName);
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

  it("keeps a skill change as the call's card, and leaves only a marker where a request takes the card", () => {
    const skillCall = parseTool({
      blockId: "t-skill",
      toolName: "traycer_save_skill",
      skillChange: SKILL_CHANGE_STAMP,
    });
    expect(toolCallCopy(skillCall).skillChange).toEqual(SKILL_CHANGE_STAMP);
    expect(neutralToolCallCopy(skillCall).skillChange).toBeUndefined();

    const displaced = toolCallCopy(
      parseTool({
        blockId: "t-skill-req",
        toolName: "Ask",
        request: INPUT_REQUEST_STAMP,
        skillChange: SKILL_CHANGE_STAMP,
      }),
    );
    expect(displaced.skillChange).toEqual(SKILL_CHANGE_MARKER);
    expect(JSON.stringify(displaced)).not.toContain("MARKER-SKILL-NAME");
  });

  it("draws a skill change call top-level and lifts one out of a card, as the copy of it does", () => {
    const plain = parseTool({ blockId: "t-plain", toolName: "Read" });
    const card = parseTool({ blockId: "card-subagent", toolName: "Agent" });
    const topLevel = parseTool({
      blockId: "t-skill-top",
      toolName: "traycer_save_skill",
      skillChange: SKILL_CHANGE_STAMP,
    });
    const nested = parseTool({
      blockId: "t-skill-nested",
      parentBlockId: card.blockId,
      toolName: "traycer_delete_skill",
      skillChange: SKILL_CHANGE_STAMP,
    });

    const original = sliceModelFor([plain, topLevel, card, nested]);
    const copied = sliceModelFor([
      plain,
      toolCallCopy(topLevel),
      card,
      toolCallCopy(nested),
    ]);

    expect(original.drawnIds).toEqual(["t-skill-top", "t-skill-nested"]);
    expect(copied.drawnIds).toEqual(original.drawnIds);
  });

  it("copies only the winning trigger or connector proposal without private inputs or aliased fields", () => {
    const trigger = parseTool({
      blockId: "t-trigger-proposal",
      toolName: "traycer_propose_trigger",
      inputSummary: "PRIVATE-RAW-SUMMARY",
      inputDetail: { kind: "command", command: "PRIVATE-RAW-INPUT" },
      triggerProposal: TRIGGER_PROPOSAL_STAMP,
    });
    const connector = parseTool({
      blockId: "t-connector-proposal",
      toolName: "traycer_propose_connector",
      inputSummary: "PRIVATE-CONNECTOR-SUMMARY",
      connectorProposal: CONNECTOR_PROPOSAL_STAMP,
    });

    const triggerCopy = toolCallCopy(trigger);
    const connectorCopy = toolCallCopy(connector);
    expect(triggerCopy.triggerProposal).toEqual({
      ...TRIGGER_PROPOSAL_STAMP,
      reason: "-",
    });
    expect(connectorCopy.connectorProposal).toEqual({
      ...CONNECTOR_PROPOSAL_STAMP,
      reason: "-",
    });
    expect(triggerCopy.triggerProposal).not.toBe(trigger.triggerProposal);
    expect(triggerCopy).toMatchObject({
      blockId: trigger.blockId,
      status: trigger.status,
      timestamp: trigger.timestamp,
    });
    expect(triggerCopy.triggerProposal?.filters).not.toBe(
      trigger.triggerProposal?.filters,
    );
    expect(triggerCopy.triggerProposal?.filters.levels).not.toBe(
      trigger.triggerProposal?.filters.levels,
    );
    expect(triggerCopy.triggerProposal?.installSnapshot).not.toBe(
      trigger.triggerProposal?.installSnapshot,
    );
    if (
      trigger.triggerProposal?.installSnapshot.state !== "connected" ||
      triggerCopy.triggerProposal?.installSnapshot.state !== "connected"
    ) {
      throw new Error("expected connected install snapshots");
    }
    expect(triggerCopy.triggerProposal.installSnapshot.installKeys).not.toBe(
      trigger.triggerProposal.installSnapshot.installKeys,
    );

    for (const copy of [triggerCopy, connectorCopy]) {
      const json = JSON.stringify(copy);
      for (const marker of [
        "PRIVATE-RAW-SUMMARY",
        "PRIVATE-RAW-INPUT",
        "PRIVATE-CONNECTOR-SUMMARY",
        "PRIVATE-CONNECTOR-REASON",
        "PRIVATE-TRIGGER-REASON",
      ]) {
        expect(json).not.toContain(marker);
      }
      expect(copy.sandboxSetupProposal).toBeUndefined();
      expect(copy.sandbox).toBeNull();
    }
  });

  it("copies a webhook card whole, as a new object", () => {
    const webhook = {
      kind: "added",
      bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      name: "Deploys",
      instruction: "Say what shipped.",
      receiverChatId: "worker-1",
      state: "waiting",
      reason: null,
      forkedWithoutAnswer: true,
    };
    const block = parseTool({
      blockId: "t-webhook",
      toolName: "traycer_webhook",
      webhook,
    });

    const copy = toolCallCopy(block);

    expect(copy.webhook).toEqual(webhook);
    expect(copy.webhook).not.toBe(block.webhook);
  });

  it("copies the exact sandbox card stamps without aliases or raw tool payloads", () => {
    const setup = parseTool({
      blockId: "t-setup-copy",
      toolName: "Propose",
      inputSummary: "PRIVATE-SETUP-SUMMARY",
      inputDetail: { kind: "command", command: "PRIVATE-SETUP-DETAIL" },
      progress: "PRIVATE-SETUP-PROGRESS",
      sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
    });
    const created = parseTool({
      blockId: "t-created-copy",
      toolName: "traycer_sandbox_create",
      inputSummary: "PRIVATE-CREATED-SUMMARY",
      inputDetail: { kind: "command", command: "PRIVATE-CREATED-DETAIL" },
      sandbox: CREATED_SANDBOX_STAMP,
    });

    const setupCopy = toolCallCopy(setup);
    const createdCopy = toolCallCopy(created);

    expect(setupCopy.sandboxSetupProposal).toStrictEqual(
      SANDBOX_SETUP_PROPOSAL_STAMP,
    );
    expect(setupCopy.sandboxSetupProposal).not.toBe(setup.sandboxSetupProposal);
    expect(setupCopy.sandboxSetupProposal?.repositories).not.toBe(
      setup.sandboxSetupProposal?.repositories,
    );
    expect(setupCopy.sandboxSetupProposal?.repositories[0]).not.toBe(
      setup.sandboxSetupProposal?.repositories[0],
    );
    expect(createdCopy.sandbox).toStrictEqual(CREATED_SANDBOX_STAMP);
    expect(createdCopy.sandbox).not.toBe(created.sandbox);
    for (const copy of [setupCopy, createdCopy]) {
      expect(copy.toolName).toBe("tool");
      expect(JSON.stringify(copy)).not.toContain("PRIVATE-");
    }
    const neutral = neutralToolCallCopy(setup);
    expect(neutral.sandboxSetupProposal).toBeUndefined();
    expect(neutralToolCallCopy(created).sandbox).toBeNull();
  });

  it("withholds both stamps when a request or connector wins", () => {
    const stamps = {
      sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
      sandbox: CREATED_SANDBOX_STAMP,
    };
    const request = toolCallCopy(
      parseTool({ ...stamps, request: INPUT_REQUEST_STAMP }),
    );
    const connector = toolCallCopy(
      parseTool({ ...stamps, connectorProposal: CONNECTOR_PROPOSAL_STAMP }),
    );
    expect(request.request?.requestId).toBe(INPUT_REQUEST_STAMP.requestId);
    expect(connector.connectorProposal?.catalogueId).toBe("github");
    for (const copy of [request, connector]) {
      expect(copy.sandboxSetupProposal).toBeUndefined();
      expect(copy.sandbox).toBeNull();
    }
  });

  it("keeps the repository a connector proposal asks for", () => {
    const repository = { state: "added", owner: "acme", name: "billing" };

    const copy = toolCallCopy(
      parseTool({
        blockId: "t-repository-proposal",
        toolName: "traycer_propose_connector",
        connectorProposal: { ...CONNECTOR_PROPOSAL_STAMP, repository },
      }),
    );

    expect(copy.connectorProposal?.repository).toEqual(repository);
  });

  it("uses renderer precedence for competing proposal, send, artifact, and skill stamps", () => {
    const triggerWins = toolCallCopy(
      parseTool({
        blockId: "t-trigger-wins",
        toolName: "traycer_propose_trigger",
        triggerProposal: TRIGGER_PROPOSAL_STAMP,
        connectorProposal: CONNECTOR_PROPOSAL_STAMP,
        artifact: ARTIFACT_STAMP,
        sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
        sandbox: CREATED_SANDBOX_STAMP,
      }),
    );
    expect(triggerWins.triggerProposal).toEqual({
      ...TRIGGER_PROPOSAL_STAMP,
      reason: "-",
    });
    expect(triggerWins.connectorProposal).toBeUndefined();
    expect(triggerWins.sandboxSetupProposal).toBeUndefined();
    expect(triggerWins.sandbox).toBeNull();
    expect(triggerWins.artifact?.artifactId).toBe("-");
    expect(JSON.stringify(triggerWins)).not.toContain(
      "PRIVATE-CONNECTOR-REASON",
    );

    const personSendWins = toolCallCopy(
      parseTool({
        blockId: "t-person-send-wins",
        toolName: "traycer_send_message",
        agentMessageSend: {
          receiverAgentId: "person",
          message: "public reply",
          responseId: "PRIVATE-ROUTING",
          expectReply: true,
        },
        triggerProposal: TRIGGER_PROPOSAL_STAMP,
        connectorProposal: CONNECTOR_PROPOSAL_STAMP,
        sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
        sandbox: CREATED_SANDBOX_STAMP,
      }),
    );
    expect(personSendWins.agentMessageSend?.message).toBe("public reply");
    expect(personSendWins.triggerProposal).toBeUndefined();
    expect(personSendWins.connectorProposal).toBeUndefined();
    expect(personSendWins.sandboxSetupProposal).toBeUndefined();
    expect(personSendWins.sandbox).toBeNull();
    expect(JSON.stringify(personSendWins)).not.toContain(
      "PRIVATE-TRIGGER-REASON",
    );
    expect(JSON.stringify(personSendWins)).not.toContain("PRIVATE-ROUTING");

    const skillWins = toolCallCopy(
      parseTool({
        blockId: "t-skill-wins",
        toolName: "traycer_save_skill",
        skillChange: SKILL_CHANGE_STAMP,
        connectorProposal: CONNECTOR_PROPOSAL_STAMP,
        sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
        sandbox: CREATED_SANDBOX_STAMP,
      }),
    );
    expect(skillWins.skillChange).toEqual(SKILL_CHANGE_STAMP);
    expect(skillWins.connectorProposal).toBeUndefined();
    expect(skillWins.sandboxSetupProposal).toBeUndefined();
    expect(skillWins.sandbox).toBeNull();
    expect(JSON.stringify(skillWins)).not.toContain("PRIVATE-CONNECTOR-REASON");

    const setupSource = parseTool({
      blockId: "t-setup-wins",
      toolName: "Propose",
      inputSummary: "PRIVATE-SETUP-INPUT",
      inputDetail: { kind: "command", command: "PRIVATE-SETUP-RAW" },
      sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP,
      artifact: ARTIFACT_STAMP,
      sandbox: CREATED_SANDBOX_STAMP,
    });
    const setupWins = toolCallCopy(setupSource);
    expect(setupWins.sandboxSetupProposal).toEqual(
      SANDBOX_SETUP_PROPOSAL_STAMP,
    );
    expect(setupWins.artifact).toEqual(EMPTY_ARTIFACT_MARKER);
    expect(setupWins.sandbox).toBeNull();
    expect(setupWins.sandboxSetupProposal).not.toBe(
      setupSource.sandboxSetupProposal,
    );
    expect(JSON.stringify(setupWins)).not.toContain("PRIVATE-SETUP-INPUT");
    expect(JSON.stringify(setupWins)).not.toContain("PRIVATE-SETUP-RAW");
    expect(JSON.stringify(setupWins)).not.toContain("sandbox-private");

    const artifactWins = toolCallCopy(
      parseTool({
        blockId: "t-artifact-wins-sandbox",
        toolName: "WriteArtifact",
        artifact: ARTIFACT_STAMP,
        sandbox: CREATED_SANDBOX_STAMP,
      }),
    );
    expect(artifactWins.artifact).toEqual({
      ...ARTIFACT_STAMP,
      originChatId: "-",
    });
    expect(artifactWins.sandbox).toBeNull();
    expect(artifactWins.sandboxSetupProposal).toBeUndefined();
  });

  it.each([
    {
      names: { requestId: "request-1" },
      made: { by: "request", requestId: "request-1" },
    },
    {
      names: { preview: "true", operationId: "operation-1" },
      made: { by: "operation", operationId: "operation-1" },
    },
  ])(
    "copies a dashboard preview $made.by and nothing else of the call",
    ({ names, made }) => {
      const preview = parseTool({
        blockId: "t-dashboard-preview",
        toolName: "mcp__traycer_a2a__traycer_dashboard",
        inputSummary: "PRIVATE-RAW-SUMMARY",
        inputDetail: {
          kind: "fields",
          entries: [
            { key: "action", label: "Action", value: "change" },
            ...Object.entries(names).map(([key, value]) => ({
              key,
              label: key,
              value,
            })),
            { key: "widgets", label: "Widgets", value: "PRIVATE-WIDGETS" },
          ],
        },
      });

      const copy = toolCallCopy(preview);

      expect(JSON.stringify(copy)).not.toContain("PRIVATE-");
      expect(dashboardPreviewCall(copy)).toEqual(made);
      expect(singleSliceModel(copy).drawnIds).toEqual(["t-dashboard-preview"]);
    },
  );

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

describe("focused copies of a waiting trigger card", () => {
  it("copies the stamp without its reason or aliasing, and none on a neutral copy", () => {
    const card = parseTool({
      blockId: "t-deferred",
      toolName: "traycer_propose_trigger",
      inputSummary: "PRIVATE-RAW-SUMMARY",
      deferredTriggerProposal: DEFERRED_STAMP,
    });

    const copy = toolCallCopy(card);

    expect(copy.deferredTriggerProposal).toEqual({
      ...DEFERRED_STAMP,
      reason: "-",
    });
    expect(copy.deferredTriggerProposal?.filters.levels).not.toBe(
      card.deferredTriggerProposal?.filters.levels,
    );
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-");
    expect(neutralToolCallCopy(card).deferredTriggerProposal).toBeUndefined();
  });

  it("lets a send to the person win over the waiting stamp", () => {
    const send = parseTool({
      blockId: "t-send",
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId: "person",
        message: "public reply",
        responseId: "PRIVATE-ROUTING",
        expectReply: true,
      },
    });
    // The two never parse together; the call is built past the schema.
    const both = { ...send, deferredTriggerProposal: DEFERRED_STAMP };

    const copy = toolCallCopy(both);

    expect(copy.agentMessageSend?.message).toBe("public reply");
    expect(copy.deferredTriggerProposal).toBeUndefined();
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-");
  });

  it("draws top-level and lifts out of a card, as the copy of it does", () => {
    const plain = parseTool({ blockId: "t-plain", toolName: "Read" });
    const card = parseTool({ blockId: "card-subagent", toolName: "Agent" });
    const top = parseTool({
      blockId: "t-top",
      toolName: "traycer_propose_trigger",
      deferredTriggerProposal: DEFERRED_STAMP,
    });
    const nested = parseTool({
      blockId: "t-nested",
      parentBlockId: card.blockId,
      toolName: "traycer_propose_trigger",
      deferredTriggerProposal: { ...DEFERRED_STAMP, state: "disconnected" },
    });

    const original = sliceModelFor([plain, top, card, nested]).drawnIds;

    expect(original).toEqual(["t-top", "t-nested"]);
    expect(
      sliceModelFor([plain, toolCallCopy(top), card, toolCallCopy(nested)])
        .drawnIds,
    ).toEqual(original);
  });

  it.each([
    {
      cards: "a setup proposal",
      stamps: { sandboxSetupProposal: SANDBOX_SETUP_PROPOSAL_STAMP },
    },
    { cards: "a created sandbox", stamps: { sandbox: CREATED_SANDBOX_STAMP } },
  ])(
    "lets the waiting stamp win over $cards, top-level and nested",
    ({ stamps }) => {
      const card = parseTool({ blockId: "card-subagent", toolName: "Agent" });
      // Wire parsing rejects mixed payloads. Exercise the projection on an in-memory block.
      const top = {
        ...parseTool({
          blockId: "t-top",
          toolName: "traycer_propose_trigger",
          ...stamps,
        }),
        deferredTriggerProposal: DEFERRED_STAMP,
      };
      const nested = {
        ...top,
        blockId: "t-nested",
        parentBlockId: card.blockId,
      };
      const copies = [toolCallCopy(top), toolCallCopy(nested)];
      for (const copy of copies) {
        expect(copy.deferredTriggerProposal).toEqual({
          ...DEFERRED_STAMP,
          reason: "-",
        });
        expect(copy.sandboxSetupProposal).toBeUndefined();
        expect(copy.sandbox).toBeNull();
      }
      const original = sliceModelFor([top, card, nested]).drawnIds;
      expect(original).toEqual(["t-top", "t-nested"]);
      expect(sliceModelFor([copies[0], card, copies[1]]).drawnIds).toEqual(
        original,
      );
    },
  );
});
