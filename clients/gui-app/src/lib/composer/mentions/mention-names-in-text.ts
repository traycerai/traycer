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
 * what it is (`@agent`), never as an id. Punctuation that ends the sentence
 * after a token stays as text (`trailingTextOf`). `outside`, when given,
 * rewrites the text around the names and never a name itself.
 */
export function mentionNamesInText(
  text: string,
  lookup: MentionNameLookup,
  outside: ((text: string) => string) | null,
): string {
  const plain = outside ?? ((part: string) => part);
  if (!text.includes("@")) return plain(text);
  let result = "";
  let from = 0;
  for (const match of text.matchAll(MENTION_TOKEN_REGEX)) {
    const start = match.index + match[1].length;
    const { name, trailing } = mentionText(match[2], lookup);
    result += `${plain(text.slice(from, start))}@${name}${plain(trailing)}`;
    from = match.index + match[0].length;
  }
  return result + plain(text.slice(from));
}

/** The tasks the mentions in `text` belong to, each once. */
export function mentionedEpicIds(text: string): ReadonlyArray<string> {
  if (!text.includes("@")) return [];
  const ids = new Set<string>();
  for (const match of text.matchAll(MENTION_TOKEN_REGEX)) {
    const path = match[2];
    for (const candidate of [path, withoutTrailingText(path)]) {
      const mention = createLegacyMentionAttachment(candidate);
      if ("epicId" in mention) ids.add(mention.epicId);
    }
  }
  return [...ids];
}

/**
 * The token kinds that name a task's record. Their ids are minted from
 * letters, digits, `-` and `_`, so anything else at a token's end is the
 * sentence's.
 */
const RECORD_TOKEN =
  /^(?:epic|chat|terminal-agent|terminal|bot|browser-tab|spec|ticket|story|review|html|canvas|file-artifact):/u;
const RECORD_TRAILING_TEXT = /[^A-Za-z0-9_-]+$/u;

/**
 * Sentence punctuation after a path. A file's or folder's name can end in a
 * bracket, so only these are taken back as text.
 */
const PATH_TRAILING_TEXT = /[.,;:!?]+$/u;

/** A GitHub token ends at its reference's number. */
const GITHUB_TOKEN = /^github-(?:pr|issue):\S*?#\d+/u;

/**
 * What follows a token in the sentence rather than belonging to it: a token
 * runs to the next space, so `@chat:<task>/<chat>,` carries the comma.
 */
function trailingTextOf(path: string): string {
  const github = GITHUB_TOKEN.exec(path);
  if (github !== null) return path.slice(github[0].length);
  const trailing = RECORD_TOKEN.test(path)
    ? RECORD_TRAILING_TEXT
    : PATH_TRAILING_TEXT;
  return trailing.exec(path)?.[0] ?? "";
}

function withoutTrailingText(path: string): string {
  return path.slice(0, path.length - trailingTextOf(path).length);
}

/**
 * A token as its name, and the text after it that is the sentence's. A
 * record found by the token as written keeps it all, so an id is never cut
 * short.
 */
function mentionText(
  path: string,
  lookup: MentionNameLookup,
): { readonly name: string; readonly trailing: string } {
  const exact = mentionName(createLegacyMentionAttachment(path), lookup);
  const trailing = trailingTextOf(path);
  if (exact.found || trailing.length === 0) {
    return { name: exact.name, trailing: "" };
  }
  const token = createLegacyMentionAttachment(withoutTrailingText(path));
  return { name: mentionName(token, lookup).name, trailing };
}

/** A mention's name, and whether a task open here named it. */
interface MentionName {
  readonly name: string;
  readonly found: boolean;
}

function mentionName(
  mention: MentionAttachment,
  lookup: MentionNameLookup,
): MentionName {
  switch (mention.contextType) {
    case "chat":
    case "terminal-agent": {
      const chatId = mention.chatId ?? mention.terminalAgentId;
      return named(
        chatId === null ? null : lookup.chatTitle(mention.epicId, chatId),
        "agent",
      );
    }
    case "epic":
      return named(lookup.taskTitle(mention.epicId), "task");
    case "terminal":
      return named(null, "terminal");
    case "bot":
      return named(null, "bot");
    case "browser-tab":
      return named(null, "tab");
    case "file":
    case "folder":
      return named(null, pathMentionName(mention.path));
    default: {
      if (!("artifactId" in mention) || mention.artifactId === null) {
        return named(null, pathMentionName(mention.path));
      }
      return named(
        lookup.artifactTitle(mention.epicId, mention.artifactId),
        "artifact",
      );
    }
  }
}

/** `title` when a task named the record, else `fallback`. */
function named(title: string | null, fallback: string): MentionName {
  return title === null
    ? { name: fallback, found: false }
    : { name: title, found: true };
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
