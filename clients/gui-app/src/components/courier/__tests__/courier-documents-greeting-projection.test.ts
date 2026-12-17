import { describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
} from "@/stores/composer/chat-store";

describe("document lines in a failed greeting turn", () => {
  it("keeps the document line and drops the recovery error", () => {
    const greeting: ChatMessage = {
      ...makeMessage(0, "user"),
      id: botGreetingMessageId("chat-1"),
      content: "Greet the person.",
      agentSenderInfo: {
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    };
    const operation: ArtifactOperationSegment = {
      id: "document-edit",
      kind: "artifact_operation",
      operation: "update",
      artifactKind: "ticket",
      artifactId: "ticket-1",
      title: "Release notes",
      change: null,
      changedAt: 3,
    };
    const error: MessageSegment = {
      id: "failed",
      kind: "error",
      message: "The model could not be reached.",
      recoverable: false,
      code: null,
      failure: null,
      hostTimestamp: null,
    };
    const assistant: ChatMessage = {
      ...makeMessage(1, "assistant"),
      segments: [operation, error],
      manualRungAnchorId: error.id,
      completedAt: 4,
    };
    const projected = projectCourierTranscript({
      messages: [greeting, assistant],
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    const turn = projected.at(0);
    if (turn === undefined)
      throw new Error("expected the greeting document line");
    expect(turn.segments.map((segment) => segment.kind)).toEqual([
      "artifact_operation",
    ]);
    const line = turn.segments.at(0);
    if (line === undefined) throw new Error("expected document line metadata");
    expect(
      courierDocumentsOf(line)?.documents.map((item) => item.artifactId),
    ).toEqual(["ticket-1"]);
  });
});
