import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import type {
  EntityMentionAttachment,
  MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";

/** What an @-mention in a sent message names. */
export type MentionTarget =
  | { readonly kind: "task"; readonly taskId: string }
  | {
      readonly kind: "chat";
      readonly taskId: string;
      readonly chatId: string;
    }
  | {
      readonly kind: "artifact";
      readonly taskId: string;
      readonly artifactId: string;
    }
  | {
      readonly kind: "terminal";
      readonly taskId: string;
      readonly terminalId: string;
    }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "link"; readonly url: string }
  | {
      readonly kind: "browser-tab";
      readonly sessionId: string;
      readonly tabId: string;
    };

/**
 * What an @-mention in a sent message opens, or `null` for one that names
 * nothing the app can open: a folder, a git ref, a worktree, a computer, a
 * dashboard request (its state shows on the dashboard).
 */
export function mentionTarget(
  mention: MentionAttachment,
): MentionTarget | null {
  switch (mention.contextType) {
    case "file":
      return { kind: "file", path: mention.absolutePath ?? mention.path };
    case "github_pull_request":
    case "github_issue":
      return mention.url === "" ? null : { kind: "link", url: mention.url };
    case "browser-tab":
      return {
        kind: "browser-tab",
        sessionId: mention.sessionId,
        tabId: mention.tabId,
      };
    case "folder":
    case "git":
    case "worktree":
    case "host":
    case "dashboard-request":
      return null;
    default:
      return entityTarget(mention);
  }
}

/** A task, or a chat, an artifact or a terminal of a task. */
function entityTarget(mention: EntityMentionAttachment): MentionTarget {
  const taskId = mention.epicId;
  // A chat, a bot or a terminal the mention does not record opens its task.
  const inTask = (chatId: string | null): MentionTarget =>
    chatId === null
      ? { kind: "task", taskId }
      : { kind: "chat", taskId, chatId };
  switch (mention.contextType) {
    case "epic":
      return { kind: "task", taskId };
    case "chat":
      return inTask(
        mention.chatId === null ? null : cloudChatIdOf(mention.chatId),
      );
    case "terminal-agent":
      return inTask(mention.terminalAgentId);
    case "bot":
      return inTask(mention.botTrunkChatId);
    case "terminal":
      return mention.terminalId === null
        ? { kind: "task", taskId }
        : { kind: "terminal", taskId, terminalId: mention.terminalId };
    default:
      return mention.artifactId === null
        ? { kind: "task", taskId }
        : { kind: "artifact", taskId, artifactId: mention.artifactId };
  }
}
