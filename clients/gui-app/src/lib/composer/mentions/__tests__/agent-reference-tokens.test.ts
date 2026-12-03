import { describe, expect, it } from "vitest";

import { ContextType } from "@traycer/protocol/common/json-content-serializer";
import { createLegacyMentionAttachment } from "../legacy";
import { splitPromptIntoComposerSegments } from "@/lib/composer/segments";
import {
  mentionAttachmentFromAttrs,
  mentionAttrsFromAttachment,
} from "@/lib/composer/tiptap-json-content";

/**
 * The durable Agent reference syntax. `chat:` names a chat and is the syntax
 * already persisted in shipped messages. A historical `terminal-agent:` token
 * names that same chat.
 */
describe("Agent reference tokens", () => {
  it("keeps parsing persisted chat references unchanged", () => {
    expect(createLegacyMentionAttachment("chat:epic-1/chat-9")).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/chat-9",
      epicId: "epic-1",
      chatId: "chat-9",
      terminalAgentId: null,
    });
  });

  it("resolves a terminal-agent token to the chat with the same id", () => {
    expect(
      createLegacyMentionAttachment("terminal-agent:epic-1/tui-9"),
    ).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/tui-9",
      epicId: "epic-1",
      chatId: "tui-9",
      terminalAgentId: null,
    });
  });

  it("treats both Agent tokens as complete mentions at end of prompt", () => {
    expect(splitPromptIntoComposerSegments("ping @chat:epic-1/chat-9")).toEqual(
      [
        { type: "text", text: "ping " },
        { type: "mention", path: "chat:epic-1/chat-9" },
      ],
    );
    expect(
      splitPromptIntoComposerSegments("ping @terminal-agent:epic-1/tui-9"),
    ).toEqual([
      { type: "text", text: "ping " },
      { type: "mention", path: "terminal-agent:epic-1/tui-9" },
    ]);
  });

  it("round-trips a terminal-agent token as a chat mention through editor attrs", () => {
    const attachment = createLegacyMentionAttachment(
      "terminal-agent:epic-1/tui-9",
    );
    const restored = mentionAttachmentFromAttrs(
      mentionAttrsFromAttachment(attachment),
    );

    expect(restored).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/tui-9",
      epicId: "epic-1",
      chatId: "tui-9",
      terminalAgentId: null,
      artifactId: null,
    });
  });

  it("resolves a JSON terminal-agent mention to the chat with the same id", () => {
    expect(
      mentionAttachmentFromAttrs({
        contextType: "terminal-agent",
        epicId: "epic-1",
        id: "tui-9",
      }),
    ).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/tui-9",
      chatId: "tui-9",
      terminalAgentId: null,
    });
  });

  it("emits the chat contextType the protocol serializer switches on", () => {
    const attachment = createLegacyMentionAttachment(
      "terminal-agent:epic-1/tui-9",
    );
    expect(attachment.contextType).toBe(ContextType.Chat);
    expect(mentionAttrsFromAttachment(attachment).contextType).toBe(
      ContextType.Chat,
    );

    const chat = createLegacyMentionAttachment("chat:epic-1/chat-9");
    expect(chat.contextType).toBe(ContextType.Chat);
  });
});
