import { describe, expect, it } from "vitest";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { movedAssistantTurnPartKey } from "@/stores/chats/assistant-turn-parts";
import { markCourierDocuments } from "@/components/courier/courier-documents";
import { courierDocumentChange } from "@/components/courier/__tests__/courier-document-test-support";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

function text(id: string): MessageSegment {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

function assistant(segments: ReadonlyArray<MessageSegment>): ChatMessage {
  return { ...makeMessage(3, "assistant"), segments: [...segments] };
}

describe("moved assistant turn part keys", () => {
  it("maps a saved cut to its new part and ignores unchanged, gone, or foreign keys", () => {
    const owner = "message-3";
    const moved = assistant([
      markCourierDocuments(
        {
          id: "artifact",
          kind: "artifact_operation",
          operation: "update",
          artifactKind: "ticket",
          artifactId: "ticket-1",
          title: "Release notes",
          change: null,
          changedAt: 1,
        },
        {
          documents: [
            courierDocumentChange({
              artifactId: "ticket-1",
              artifactKind: "ticket",
              title: "Release notes",
              change: "edited",
              changes: 1,
              changedAt: 1,
              diff: null,
            }),
          ],
        },
      ),
      text("send-long"),
    ]);
    expect(movedAssistantTurnPartKey(`${owner}#send-long`, owner, moved)).toBe(
      owner,
    );
    const unchanged = assistant([text("first"), text("second")]);
    expect(
      movedAssistantTurnPartKey(`${owner}#second`, owner, unchanged),
    ).toBeNull();
    expect(
      movedAssistantTurnPartKey(`${owner}#missing`, owner, moved),
    ).toBeNull();
    expect(
      movedAssistantTurnPartKey("message-2#send-long", owner, moved),
    ).toBeNull();
  });
});
