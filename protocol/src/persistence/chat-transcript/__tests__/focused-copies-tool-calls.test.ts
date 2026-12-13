import { beforeEach, describe, expect, it } from "vitest";
import {
  focusedEncodedBytes,
  neutralToolCallCopy,
  pullRequestCommandStandIn,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  ARTIFACT_STAMP,
  commandBlock,
  INPUT_REQUEST_STAMP,
  parseBlock,
  REACTION_STAMP,
  resetBlockSeq,
  toolCall,
} from "./support/focused-records";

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

  it("preserves multiple stamps together on a single tool call", () => {
    const artifactAndReaction = toolCallCopy(
      parseTool({
        blockId: "t-art-react",
        toolName: "WriteArtifact",
        artifact: ARTIFACT_STAMP,
        personReaction: REACTION_STAMP,
      }),
    );
    expect(artifactAndReaction.artifact).toEqual(ARTIFACT_STAMP);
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
    expect(sendAndArtifact.artifact).toEqual(ARTIFACT_STAMP);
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
