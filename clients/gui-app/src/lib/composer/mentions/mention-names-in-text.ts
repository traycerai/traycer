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
 * `text` with each mention written into it as its token (`@chat:<task>/<chat>`),
 * as a message's plain text holds one, read as the name its chip shows instead:
 * `@` and the agent's, task's or artifact's title, a pull request's or issue's
 * repository and number, a branch or a commit. A mention whose name is not
 * known here reads as what it is (`@agent`), never as an id.
 *
 * Only a token whose prefix names its kind is read, wherever its `@` stands,
 * except inside a URL, a link's destination or another `@` word (a path, a
 * package, an address), which stay exactly as written. With `marks` dropped,
 * markdown's marks between words go; a path's, a branch's or a URL's own
 * characters never do, and nor does an underscore inside a word.
 *
 * One pass over `text`, each token read by its kind's grammar to a capped
 * length, so a line of any length costs time in proportion to it.
 */
export function mentionNamesInText(
  text: string,
  lookup: MentionNameLookup,
  marks: MentionLineMarks,
): string {
  const writer = new LineWriter(text, lookup, marks === "dropped");
  scanLine(text, writer);
  return writer.result();
}

/**
 * The tasks the mentions in `text` belong to, each once: a scoped token's
 * task, and each id a task token may name.
 */
export function mentionedEpicIds(text: string): ReadonlyArray<string> {
  if (!text.includes("@")) return [];
  const ids = new Set<string>();
  scanLine(text, {
    free: () => undefined,
    literal: () => undefined,
    token: (token) => {
      if (token.kind !== "record" || token.idStart === null) return;
      if (token.scope !== null) {
        if (token.record.names !== "none") ids.add(token.scope);
        return;
      }
      if (token.record.names !== "task") return;
      const run = text.slice(token.idStart, token.end);
      for (const id of idCandidates(run, trailingUnderscores(run))) {
        ids.add(id);
      }
    },
  });
  return [...ids];
}

/** What a record token's kind reads as unnamed, and where its name is found. */
interface RecordKind {
  readonly word: string;
  /** Whether its id follows its task's: `<kind>:<task>/<id>`. */
  readonly scoped: boolean;
  readonly names: "chat" | "artifact" | "task" | "none";
}

const CHAT: RecordKind = { word: "agent", scoped: true, names: "chat" };
const ARTIFACT: RecordKind = {
  word: "artifact",
  scoped: true,
  names: "artifact",
};

const RECORD_KINDS: Readonly<Record<string, RecordKind>> = {
  chat: CHAT,
  "terminal-agent": CHAT,
  terminal: { word: "terminal", scoped: true, names: "none" },
  epic: { word: "task", scoped: false, names: "task" },
  bot: { word: "bot", scoped: false, names: "none" },
  "browser-tab": { word: "tab", scoped: false, names: "none" },
  spec: ARTIFACT,
  ticket: ARTIFACT,
  story: ARTIFACT,
  review: ARTIFACT,
  html: ARTIFACT,
  canvas: ARTIFACT,
  "file-artifact": ARTIFACT,
};

/** A token's longest part of each kind; a longer one is read as no id. */
const MAX_KIND_CHARS = 16;
const MAX_ID_CHARS = 128;
const MAX_BRANCH_CHARS = 256;
const MAX_GITHUB_REF_CHARS = 300;
const MAX_COMMIT_CHARS = 64;
const MIN_COMMIT_CHARS = 4;
const MAX_ID_CANDIDATES = 16;

/** A mention token as the scan found it. */
type Token =
  | {
      readonly kind: "record";
      readonly start: number;
      readonly end: number;
      readonly record: RecordKind;
      readonly scope: string | null;
      /** Where its id starts; `null` for a token with no readable id. */
      readonly idStart: number | null;
    }
  | {
      readonly kind: "named";
      readonly start: number;
      readonly end: number;
      readonly name: string;
    }
  | {
      readonly kind: "branch";
      readonly start: number;
      readonly end: number;
      readonly nameStart: number;
      /** Where the branch ends and the sentence's punctuation after it starts. */
      readonly nameEnd: number;
    };

type RecordToken = Extract<Token, { kind: "record" }>;

interface LineSink {
  /** Text between tokens, as `[start, end)` of the line. */
  readonly free: (start: number, end: number) => void;
  /** Text that stays as written: a URL, a link's destination, an `@` word. */
  readonly literal: (start: number, end: number) => void;
  readonly token: (token: Token) => void;
}

const WHITESPACE = /\s/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && WHITESPACE.test(char);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

function isAsciiLetter(char: string | undefined): boolean {
  return (
    char !== undefined &&
    ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z"))
  );
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

/** A record id's characters: ASCII letters, digits, `_`, `-` and `.`. */
function isIdChar(char: string | undefined): boolean {
  return (
    isAsciiLetter(char) ||
    isDigit(char) ||
    char === "_" ||
    char === "-" ||
    char === "."
  );
}

function isHex(char: string | undefined): boolean {
  return (
    isDigit(char) ||
    (char !== undefined &&
      ((char >= "a" && char <= "f") || (char >= "A" && char <= "F")))
  );
}

function isMark(char: string | undefined): boolean {
  return char === "*" || char === "_" || char === "~" || char === "`";
}

/** What git does not allow in a branch's name, and backtick. */
const BRANCH_STOPS: ReadonlySet<string> = new Set([
  "~",
  "^",
  ":",
  "?",
  "*",
  "[",
  "\\",
  "`",
]);

/** Punctuation that closes a sentence or a bracket after a name or a word. */
const CLOSING_PUNCTUATION: ReadonlySet<string> = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  ")",
  "]",
  "}",
  '"',
  "'",
  "’",
  "”",
  "»",
  "」",
  "）",
  "！",
  "？",
  "，",
  "。",
]);

/**
 * Walks `text` once, telling `sink` its free text, the spans that stay as
 * written and its mention tokens, in order.
 */
function scanLine(text: string, sink: LineSink): void {
  const length = text.length;
  let at = 0;
  let freeStart = 0;
  let wordStart = 0;
  const flushFree = (end: number): void => {
    if (end > freeStart) sink.free(freeStart, end);
  };
  while (at < length) {
    const char = text[at];
    if (isWhitespace(char)) {
      at += 1;
      wordStart = at;
      continue;
    }
    if (char === "@" && startsToken(text, at, freeStart)) {
      flushFree(at);
      const token = readToken(text, at);
      if (token === null) {
        const end = wordEnd(text, at);
        sink.literal(at, end);
        at = end;
      } else {
        sink.token(token);
        at = token.end;
      }
      freeStart = at;
      continue;
    }
    if (char === ":" && text[at + 1] === "/" && text[at + 2] === "/") {
      const schemeStart = schemeStartBefore(
        text,
        at,
        Math.max(freeStart, wordStart),
      );
      if (schemeStart !== null) {
        flushFree(schemeStart);
        const end = wordEnd(text, at);
        sink.literal(schemeStart, end);
        at = end;
        freeStart = at;
        continue;
      }
    }
    if (char === "]" && text[at + 1] === "(") {
      flushFree(at + 1);
      const end = linkDestinationEnd(text, at + 1);
      sink.literal(at + 1, end);
      at = end;
      freeStart = at;
      continue;
    }
    at += 1;
  }
  flushFree(length);
}

/**
 * Whether the `@` at `at` can start a token: not escaped, and not after an
 * ASCII letter or digit of the free text, where it is an address's
 * (`name@host`). Right after another token, it starts one (`@chat:a/b@chat:a/c`).
 */
function startsToken(text: string, at: number, freeStart: number): boolean {
  if (at === freeStart) return true;
  const before = text[at - 1];
  return before !== "\\" && !isAsciiLetter(before) && !isDigit(before);
}

/** Where the whitespace-delimited word that `start` is in ends. */
function wordEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length && !isWhitespace(text[end])) end += 1;
  return end;
}

/** Where a URL's scheme before `colon` (`https` in `https://`) starts. */
function schemeStartBefore(
  text: string,
  colon: number,
  floor: number,
): number | null {
  let start = colon;
  while (start > floor && colon - start < MAX_KIND_CHARS) {
    const char = text[start - 1];
    if (!(isAsciiLetter(char) || isDigit(char) || "+.-".includes(char))) break;
    start -= 1;
  }
  while (start < colon && !isAsciiLetter(text[start])) start += 1;
  return start < colon ? start : null;
}

/** A link destination `(…)` from its `(`, to its `)` or the first space. */
function linkDestinationEnd(text: string, open: number): number {
  let end = open + 1;
  while (end < text.length && text[end] !== ")" && !isWhitespace(text[end])) {
    end += 1;
  }
  return text[end] === ")" ? end + 1 : end;
}

/** The mention token whose `@` is at `at`, or `null` for any other `@` word. */
function readToken(text: string, at: number): Token | null {
  const kindStart = at + 1;
  let kindEnd = kindStart;
  while (
    kindEnd < text.length &&
    kindEnd - kindStart <= MAX_KIND_CHARS &&
    ((text[kindEnd] >= "a" && text[kindEnd] <= "z") || text[kindEnd] === "-")
  ) {
    kindEnd += 1;
  }
  if (text[kindEnd] !== ":") return null;
  const kind = text.slice(kindStart, kindEnd);
  const body = kindEnd + 1;
  if (kind === "git") return readGitToken(text, at, body);
  if (kind === "github-pr" || kind === "github-issue") {
    return readGithubToken(text, at, body);
  }
  if (!Object.hasOwn(RECORD_KINDS, kind)) return null;
  return readRecordToken(text, at, body, RECORD_KINDS[kind]);
}

function readGitToken(text: string, at: number, body: number): Token | null {
  if (text.startsWith("working-tree", body)) {
    return {
      kind: "named",
      start: at,
      end: body + "working-tree".length,
      name: "uncommitted changes",
    };
  }
  if (text.startsWith("commit:", body)) {
    const hashStart = body + "commit:".length;
    let hashEnd = hashStart;
    while (
      hashEnd < text.length &&
      hashEnd - hashStart <= MAX_COMMIT_CHARS &&
      isHex(text[hashEnd])
    ) {
      hashEnd += 1;
    }
    const hashLength = hashEnd - hashStart;
    if (hashLength < MIN_COMMIT_CHARS || hashLength > MAX_COMMIT_CHARS) {
      return null;
    }
    return {
      kind: "named",
      start: at,
      end: hashEnd,
      name: text.slice(hashStart, Math.min(hashEnd, hashStart + 7)),
    };
  }
  if (!text.startsWith("branch:", body)) return null;
  const nameStart = body + "branch:".length;
  let runEnd = nameStart;
  while (
    runEnd < text.length &&
    runEnd - nameStart <= MAX_BRANCH_CHARS &&
    !isWhitespace(text[runEnd]) &&
    !BRANCH_STOPS.has(text[runEnd])
  ) {
    runEnd += 1;
  }
  if (runEnd - nameStart > MAX_BRANCH_CHARS) return null;
  const nameEnd = closingTailStart(text, nameStart, runEnd);
  if (nameEnd === nameStart) return null;
  return { kind: "branch", start: at, end: runEnd, nameStart, nameEnd };
}

function readGithubToken(text: string, at: number, body: number): Token | null {
  let refEnd = body;
  while (
    refEnd < text.length &&
    refEnd - body <= MAX_GITHUB_REF_CHARS &&
    (isAsciiLetter(text[refEnd]) ||
      isDigit(text[refEnd]) ||
      "._/-".includes(text[refEnd]))
  ) {
    refEnd += 1;
  }
  if (refEnd === body || refEnd - body > MAX_GITHUB_REF_CHARS) return null;
  if (text[refEnd] !== "#") return null;
  const numberStart = refEnd + 1;
  let numberEnd = numberStart;
  while (
    numberEnd < text.length &&
    numberEnd - numberStart < 10 &&
    isDigit(text[numberEnd])
  ) {
    numberEnd += 1;
  }
  if (numberEnd === numberStart) return null;
  const reference = text.slice(body, refEnd);
  const repository = reference.slice(reference.lastIndexOf("/") + 1);
  return {
    kind: "named",
    start: at,
    end: numberEnd,
    name: `${repository}#${text.slice(numberStart, numberEnd)}`,
  };
}

/**
 * A record token: its task (when scoped) and its id. A token with no readable
 * id, or one past the cap, is still a mention of its kind: it reads as the
 * kind's word, and what it consumed never shows.
 */
function readRecordToken(
  text: string,
  at: number,
  body: number,
  record: RecordKind,
): RecordToken {
  let idStart = body;
  let scope: string | null = null;
  if (record.scoped) {
    const scopeEnd = idRunEnd(text, body);
    const scopeLength = scopeEnd - body;
    if (
      scopeLength === 0 ||
      scopeLength > MAX_ID_CHARS ||
      text[scopeEnd] !== "/"
    ) {
      return {
        kind: "record",
        start: at,
        end: text[scopeEnd] === "/" ? scopeEnd + 1 : scopeEnd,
        record,
        scope: null,
        idStart: null,
      };
    }
    scope = text.slice(body, scopeEnd);
    idStart = scopeEnd + 1;
  }
  const idEnd = idRunEnd(text, idStart);
  const idLength = idEnd - idStart;
  const readable = idLength > 0 && idLength <= MAX_ID_CHARS;
  return {
    kind: "record",
    start: at,
    end: idLength === 0 ? unreadableIdEnd(text, idStart) : idEnd,
    record,
    scope: readable ? scope : null,
    idStart: readable ? idStart : null,
  };
}

/**
 * Where an id in no id characters (`你好`) ends: at a space, an `@` or the
 * sentence's closing punctuation, so none of it shows.
 */
function unreadableIdEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length && !isWhitespace(text[end]) && text[end] !== "@") {
    end += 1;
  }
  return closingTailStart(text, start, end);
}

/** The end of the run of id characters from `start`, read whole. */
function idRunEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length && isIdChar(text[end])) end += 1;
  return end;
}

/** The run of `_` that ends `run`, `""` for none. */
function trailingUnderscores(run: string): string {
  let start = run.length;
  while (start > 1 && run[start - 1] === "_") start -= 1;
  return run.slice(start);
}

/**
 * The ids a run may name, in order: the run as written; without `closer`, a
 * trailing `_` run that closes emphasis opened before the token; then the run
 * cut before each `.` from its end, since what follows one is the sentence's
 * (`b.`, `b...and`). `_` and `-` are an id's own characters otherwise.
 */
function idCandidates(run: string, closer: string): ReadonlyArray<string> {
  const candidates = [run];
  if (closer.length > 0 && run.length > closer.length && run.endsWith(closer)) {
    candidates.push(run.slice(0, run.length - closer.length));
  }
  for (
    let cut = run.length - 1;
    cut > 0 && candidates.length < MAX_ID_CANDIDATES;
    cut -= 1
  ) {
    if (run[cut] === ".") candidates.push(run.slice(0, cut));
  }
  return candidates;
}

/**
 * Where the sentence's closing punctuation and possessive (`'s`) at the end of
 * `[start, end)` begin, read back from `end`.
 */
function closingTailStart(text: string, start: number, end: number): number {
  let tail = end;
  while (tail > start) {
    const char = text[tail - 1];
    if (
      char === "s" &&
      tail - 2 > start &&
      (text[tail - 2] === "'" || text[tail - 2] === "’")
    ) {
      tail -= 2;
      continue;
    }
    if (!CLOSING_PUNCTUATION.has(char)) break;
    tail -= 1;
  }
  return tail;
}

/**
 * Writes a line from its scan: free text as written, or without its marks
 * between words; a span that stays as written whole, but for the marks that
 * close an opening before it; a mention as its name.
 */
class LineWriter implements LineSink {
  private readonly parts: string[] = [];
  /** Mark runs that opened emphasis and are not closed yet. */
  private readonly openers: string[] = [];

  constructor(
    private readonly text: string,
    private readonly lookup: MentionNameLookup,
    private readonly drop: boolean,
  ) {}

  result(): string {
    return this.parts.join("");
  }

  readonly free = (start: number, end: number): void => {
    const { text } = this;
    let from = start;
    let at = start;
    while (at < end) {
      if (!isMark(text[at])) {
        at += 1;
        continue;
      }
      let runEnd = at + 1;
      while (runEnd < end && text[runEnd] === text[at]) runEnd += 1;
      const before = text[at - 1];
      const after = text[runEnd];
      const intraword =
        text[at] === "_" && isWordChar(before) && isWordChar(after);
      if (!intraword) {
        this.parts.push(text.slice(from, at));
        this.markRun(text.slice(at, runEnd), before, after);
        from = runEnd;
      }
      at = runEnd;
    }
    this.parts.push(text.slice(from, end));
  };

  readonly literal = (start: number, end: number): void => {
    const { text } = this;
    const tail = closingTailStart(text, start + 1, end);
    let runStart = tail;
    while (
      runStart > start + 1 &&
      isMark(text[runStart - 1]) &&
      text[runStart - 1] === text[tail - 1]
    ) {
      runStart -= 1;
    }
    const run = text.slice(runStart, tail);
    if (run.length > 0 && this.openers.at(-1) === run) {
      this.openers.pop();
      this.parts.push(text.slice(start, runStart));
      if (!this.drop) this.parts.push(run);
      this.parts.push(text.slice(tail, end));
      return;
    }
    this.parts.push(text.slice(start, end));
  };

  readonly token = (token: Token): void => {
    if (token.kind === "named") {
      this.parts.push(`@${token.name}`);
      return;
    }
    if (token.kind === "branch") {
      this.branch(token.nameStart, token.nameEnd, token.end);
      return;
    }
    this.record(token);
  };

  /** A mark run in free text: kept or dropped, and opening or closing. */
  private markRun(
    run: string,
    before: string | undefined,
    after: string | undefined,
  ): void {
    if (!this.drop) this.parts.push(run);
    if (
      this.openers.at(-1) === run &&
      before !== undefined &&
      !isWhitespace(before)
    ) {
      this.openers.pop();
      return;
    }
    if (after !== undefined && !isWhitespace(after)) this.openers.push(run);
  }

  /** A branch by its name; a trailing `_` run is the text's only when it closes. */
  private branch(nameStart: number, nameEnd: number, end: number): void {
    const name = this.text.slice(nameStart, nameEnd);
    const closer = this.closer(trailingUnderscores(name));
    const shown =
      closer.length > 0 && name.length > closer.length
        ? name.slice(0, name.length - closer.length)
        : name;
    this.parts.push(`@${shown}`);
    this.free(nameStart + shown.length, end);
  }

  private record(token: RecordToken): void {
    const { record } = token;
    if (token.idStart === null) {
      this.parts.push(`@${record.word}`);
      return;
    }
    const run = this.text.slice(token.idStart, token.end);
    const closer = this.closer(trailingUnderscores(run));
    for (const id of idCandidates(run, closer)) {
      const title = this.title(record, token.scope, id);
      if (title === null) continue;
      this.parts.push(`@${title}`);
      this.free(token.idStart + id.length, token.end);
      return;
    }
    let idEnd = token.end;
    while (idEnd > token.idStart + 1 && this.text[idEnd - 1] === ".") {
      idEnd -= 1;
    }
    if (closer.length > 0 && idEnd === token.end) idEnd -= closer.length;
    this.parts.push(`@${record.word}`);
    this.free(idEnd, token.end);
  }

  /** The part of a trailing `_` run that closes the innermost open emphasis. */
  private closer(underscores: string): string {
    const open = this.openers.at(-1);
    return open !== undefined &&
      open.startsWith("_") &&
      underscores.endsWith(open)
      ? open
      : "";
  }

  private title(
    record: RecordKind,
    scope: string | null,
    id: string,
  ): string | null {
    if (record.names === "task") return this.lookup.taskTitle(id);
    if (scope === null) return null;
    if (record.names === "chat") return this.lookup.chatTitle(scope, id);
    if (record.names === "artifact") {
      return this.lookup.artifactTitle(scope, id);
    }
    return null;
  }
}
