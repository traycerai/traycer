import type { MentionAttachment } from "@/lib/composer/types";

/** The chip of the chat `chatId` of `epic-1`, as the @-menu's chat entries make it. */
export function chatMention(chatId: string): MentionAttachment {
  return {
    kind: "mention",
    contextType: "chat",
    path: `chat:${chatId}`,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: `Chat ${chatId}`,
    description: "Task",
    epicId: "epic-1",
    artifactId: null,
    artifactType: null,
    chatId,
    terminalAgentId: null,
    terminalId: null,
    botId: null,
    botTrunkChatId: null,
    status: null,
  };
}
