import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";
import { MENTION_TOKEN_REGEX } from "@/lib/composer/segments";
import type { MentionAttachment } from "@/lib/composer/types";
import { basenameOfPath } from "@/lib/path";

/**
 * The names a task open in this window gives the things a mention points at,
 * or `null` for one it does not hold: not loaded here, someone else's, or gone.
 */
export interface MentionNameLookup {
  readonly chatTitle: (epicId: string, chatId: string) => string | null;
  readonly artifactTitle: (epicId: string, artifactId: string) => string | null;
  readonly taskTitle: (epicId: string) => string | null;
}

/**
 * `text` with each mention written into it as its token (`@chat:<task>/<chat>`,
 * `@src/app.ts`), as a message's plain text holds one, read as the name its
 * chip shows instead: `@` and the agent's, task's or artifact's title, or a
 * file's or folder's own name. A mention whose name is not known here reads as
 * what it is (`@agent`), never as an id.
 */
export function mentionNamesInText(
  text: string,
  lookup: MentionNameLookup,
): string {
  if (!text.includes("@")) return text;
  return text.replace(
    MENTION_TOKEN_REGEX,
    (_token, prefix: string, path: string) =>
      `${prefix}@${mentionName(createLegacyMentionAttachment(path), lookup)}`,
  );
}

/** The tasks the mentions in `text` belong to, each once. */
export function mentionedEpicIds(text: string): ReadonlyArray<string> {
  if (!text.includes("@")) return [];
  const ids = new Set<string>();
  for (const match of text.matchAll(MENTION_TOKEN_REGEX)) {
    const mention = createLegacyMentionAttachment(match[2]);
    if ("epicId" in mention) ids.add(mention.epicId);
  }
  return [...ids];
}

function mentionName(
  mention: MentionAttachment,
  lookup: MentionNameLookup,
): string {
  switch (mention.contextType) {
    case "chat":
    case "terminal-agent": {
      const chatId = mention.chatId ?? mention.terminalAgentId;
      const title =
        chatId === null ? null : lookup.chatTitle(mention.epicId, chatId);
      return title ?? "agent";
    }
    case "epic":
      return lookup.taskTitle(mention.epicId) ?? "task";
    case "terminal":
      return "terminal";
    case "bot":
      return "bot";
    case "browser-tab":
      return "tab";
    case "file":
    case "folder":
      return pathMentionName(mention.path);
    default: {
      if (!("artifactId" in mention) || mention.artifactId === null) {
        return pathMentionName(mention.path);
      }
      return (
        lookup.artifactTitle(mention.epicId, mention.artifactId) ?? "artifact"
      );
    }
  }
}

/**
 * A token that names no task's record: a file or folder by its own name, a
 * GitHub pull request or issue by its repository and number, a branch or
 * commit by itself, and the working tree's changes as such.
 */
function pathMentionName(path: string): string {
  const github = /^github-(?:pr|issue):.*?([^/\s]+#\d+)/u.exec(path);
  if (github !== null) return github[1];
  if (path.startsWith("git:")) {
    const branch = /^git:branch:(.+)$/u.exec(path);
    if (branch !== null) return branch[1];
    const commit = /^git:commit:(.+)$/u.exec(path);
    if (commit !== null) return commit[1].slice(0, 7);
    return "uncommitted changes";
  }
  return basenameOfPath(path) || path;
}
