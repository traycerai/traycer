import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";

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
 * What a line does with markdown's inline marks (`*`, `_`, `~`, backtick):
 * `kept` as written, as a quote strip shows a message's text, or `dropped`,
 * as a thread's preview reads it.
 */
export type MentionLineMarks = "kept" | "dropped";

/** `text` without markdown's inline marks. */
export function withoutMarkdownMarks(text: string): string {
  return text.replace(/[*_~`]/gu, "");
}

/**
 * A token: `@` and what runs to the next space, after a space, the line's
 * start or an opening bracket or quote, and after any opening marks, which
 * are not the token's (`**@chat:<task>/<chat>**`). The body's chip parser
 * (`MENTION_TOKEN_REGEX`) takes only a space or the line's start before `@`;
 * a sent message's chip comes from its mention node, not from this text.
 */
const TOKEN = /(^|[\s([{"'“‘])([*_~`]*)@([^\s@]+)(?=\s|$)/gu;

/**
 * What closes around an `@` word that is no mention: the sentence's
 * punctuation and markdown's closing marks.
 */
const WORD_CLOSING = /[*_~`.,;:!?)\]}"'’”]*$/u;

/**
 * `text` with each mention written into it as its token (`@chat:<task>/<chat>`),
 * as a message's plain text holds one, read as the name its chip shows instead:
 * `@` and the agent's, task's or artifact's title, a pull request's or issue's
 * repository and number, a branch or a commit. A mention whose name is not
 * known here reads as what it is (`@agent`), never as an id. Only a token whose
 * kind its prefix names is read: any other `@` word, a file or folder among
 * them, stays as written. Punctuation that ends the sentence after a token
 * stays as text. With `marks` dropped, the marks around a name or an `@` word
 * go and the name or word itself is never touched.
 */
export function mentionNamesInText(
  text: string,
  lookup: MentionNameLookup,
  marks: MentionLineMarks,
): string {
  const plain =
    marks === "dropped" ? withoutMarkdownMarks : (part: string) => part;
  if (!text.includes("@")) return plain(text);
  let result = "";
  let from = 0;
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index + match[1].length;
    result += `${plain(text.slice(from, start))}${plain(match[2])}${tokenText(match[3], lookup, plain)}`;
    from = match.index + match[0].length;
  }
  return result + plain(text.slice(from));
}

/** The tasks the mentions in `text` belong to, each once. */
export function mentionedEpicIds(text: string): ReadonlyArray<string> {
  if (!text.includes("@")) return [];
  const ids = new Set<string>();
  for (const match of text.matchAll(TOKEN)) {
    const path = match[3];
    if (recordWord(path) === null) continue;
    for (const token of [path, withoutTrailingText(path)]) {
      const mention = createLegacyMentionAttachment(token);
      if ("epicId" in mention) ids.add(mention.epicId);
    }
  }
  return [...ids];
}

/**
 * A token as the line shows it: a mention as its name, with the text after
 * it through `plain`; any other `@` word as written, only what closes around
 * it through `plain`.
 */
function tokenText(
  path: string,
  lookup: MentionNameLookup,
  plain: (text: string) => string,
): string {
  const mention = mentionText(path, lookup);
  if (mention !== null) return `@${mention.name}${plain(mention.trailing)}`;
  const closing = WORD_CLOSING.exec(path)?.[0] ?? "";
  return `@${path.slice(0, path.length - closing.length)}${plain(closing)}`;
}

/**
 * What a token of each kind that names a task's record reads as while its
 * name is not known here.
 */
const RECORD_WORDS: Readonly<Record<string, string>> = {
  chat: "agent",
  "terminal-agent": "agent",
  epic: "task",
  terminal: "terminal",
  bot: "bot",
  "browser-tab": "tab",
  spec: "artifact",
  ticket: "artifact",
  story: "artifact",
  review: "artifact",
  html: "artifact",
  canvas: "artifact",
  "file-artifact": "artifact",
};

/**
 * What may follow a record's id in the sentence: punctuation, a possessive
 * `'s`, and markdown's closing marks, `_` among them. An id can hold `_`, so
 * this is taken off only when the id as written names no record.
 */
const RECORD_TRAILING_TEXT = /(?:['’]s|[^A-Za-z0-9-])+$/u;

/** A GitHub token ends at its reference's number; its name is `repo#12`. */
const GITHUB_TOKEN = /^github-(?:pr|issue):\S*?([^/\s]+#\d+)/u;
/**
 * After a git token, the sentence's punctuation and markdown's closing marks
 * are the text's, not the branch's.
 */
const GIT_BRANCH_TOKEN = /^git:branch:(.+?)([.,;:!?*_~`]*)$/u;
const GIT_COMMIT_TOKEN = /^git:commit:([0-9a-f]+)([.,;:!?*_~`]*)$/u;
const GIT_WORKING_TREE_TOKEN = /^git:working-tree([.,;:!?*_~`]*)$/u;

/** A token as its name, and the text after it that is the sentence's. */
interface MentionText {
  readonly name: string;
  readonly trailing: string;
}

/** `null` for a token of no kind read here, which stays as written. */
function mentionText(
  path: string,
  lookup: MentionNameLookup,
): MentionText | null {
  const github = GITHUB_TOKEN.exec(path);
  if (github !== null) {
    return { name: github[1], trailing: path.slice(github[0].length) };
  }
  const branch = GIT_BRANCH_TOKEN.exec(path);
  if (branch !== null) return { name: branch[1], trailing: branch[2] };
  const commit = GIT_COMMIT_TOKEN.exec(path);
  if (commit !== null) {
    return { name: commit[1].slice(0, 7), trailing: commit[2] };
  }
  const workingTree = GIT_WORKING_TREE_TOKEN.exec(path);
  if (workingTree !== null) {
    return { name: "uncommitted changes", trailing: workingTree[1] };
  }
  const word = recordWord(path);
  return word === null ? null : recordText(path, word, lookup);
}

/**
 * A record token as its name. One found as written keeps it all, so an id is
 * never cut short; otherwise the sentence's punctuation after the token stays
 * text after the name.
 */
function recordText(
  path: string,
  word: string,
  lookup: MentionNameLookup,
): MentionText {
  const exact = recordTitle(path, lookup);
  if (exact !== null) return { name: exact, trailing: "" };
  const token = withoutTrailingText(path);
  return {
    name: recordTitle(token, lookup) ?? word,
    trailing: path.slice(token.length),
  };
}

/** What a record token reads as unnamed, or `null` for any other token. */
function recordWord(path: string): string | null {
  const kind = /^([a-z-]+):/u.exec(path)?.[1] ?? "";
  return Object.hasOwn(RECORD_WORDS, kind) ? RECORD_WORDS[kind] : null;
}

function withoutTrailingText(path: string): string {
  const trailing = RECORD_TRAILING_TEXT.exec(path)?.[0] ?? "";
  return path.slice(0, path.length - trailing.length);
}

/** The title a task open here gives the record a token names. */
function recordTitle(path: string, lookup: MentionNameLookup): string | null {
  const mention = createLegacyMentionAttachment(path);
  if (!("epicId" in mention)) return null;
  if (mention.contextType === "epic") return lookup.taskTitle(mention.epicId);
  const chatId = mention.chatId ?? mention.terminalAgentId;
  if (chatId !== null) return lookup.chatTitle(mention.epicId, chatId);
  if (mention.artifactId !== null) {
    return lookup.artifactTitle(mention.epicId, mention.artifactId);
  }
  return null;
}
