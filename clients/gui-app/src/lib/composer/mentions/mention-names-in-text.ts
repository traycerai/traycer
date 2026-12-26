/**
 * A quote line's mentions read as names.
 *
 * Invariant: in `kept` mode no character outside a replaced token is lost or
 * reordered. A token is replaced only when its whole grammar parses within
 * its caps, and then reads as its record's title, or as its kind's neutral
 * word (`@agent`) when no task open here holds the record. A token that fails
 * its grammar or a cap stays fully literal.
 *
 * One pass over the line: each token is read by its kind's grammar, every run
 * is read once, and what is not a token is copied through, so a line of any
 * length costs time in proportion to it.
 */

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
 * repository and number, a branch or a commit.
 *
 * A token is read wherever its `@` stands, except inside a URL, a link's
 * destination or another `@` word (a path, a package, an address), which stay
 * exactly as written. With `marks` dropped, markdown's marks between words go;
 * a path's, a branch's or a URL's own characters never do, and nor does an
 * underscore inside a word.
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
 * The tasks the mentions in `text` belong to, each once: a scoped token's task,
 * and every id a task token could resolve to. Which id the writer settles on
 * depends on what is open (an id found as written keeps emphasis open for the
 * next token), so this holds every one it could try, whatever is found: a line
 * follows the rename of whatever it names. The tokens themselves do not depend
 * on what is open.
 */
export function mentionedEpicIds(text: string): ReadonlyArray<string> {
  if (!text.includes("@")) return [];
  const ids = new Set<string>();
  scanLine(text, {
    free: () => undefined,
    literal: () => undefined,
    token: (token) => {
      if (token.kind !== "record" || token.id === null) return;
      if (token.record.scoped) {
        if (token.scope !== null && token.record.names !== "none") {
          ids.add(token.scope);
        }
        return;
      }
      if (token.record.names !== "task") return;
      for (const id of possibleIds(token.id)) ids.add(id);
    },
  });
  return [...ids];
}

/**
 * Every id `idCandidates` could give for `run`, whatever emphasis is open: the
 * run itself and each prefix that ends before a `.` or a `_`, within the cap.
 * A prefix is fixed by its length, so there are at most as many as the cap.
 */
function possibleIds(run: string): ReadonlyArray<string> {
  const ids = run.length <= MAX_ID_CHARS ? [run] : [];
  for (
    let length = Math.min(run.length - 1, MAX_ID_CHARS);
    length > 0;
    length -= 1
  ) {
    if (run[length] === "." || run[length] === "_") {
      ids.push(run.slice(0, length));
    }
  }
  return ids;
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
  "dashboard-request": {
    word: "dashboard request",
    scoped: false,
    names: "none",
  },
  spec: ARTIFACT,
  ticket: ARTIFACT,
  story: ARTIFACT,
  review: ARTIFACT,
  html: ARTIFACT,
  canvas: ARTIFACT,
  "file-artifact": ARTIFACT,
};

const OTHER_KINDS: ReadonlySet<string> = new Set([
  "git",
  "github-pr",
  "github-issue",
]);

/** Each part's longest form; a longer one leaves its token literal. */
const MAX_KIND_CHARS = 17;
const MAX_ID_CHARS = 128;
const MAX_BRANCH_CHARS = 256;
const MAX_GITHUB_REF_CHARS = 300;
const MAX_GITHUB_NUMBER_DIGITS = 10;
const MAX_COMMIT_CHARS = 64;
const MIN_COMMIT_CHARS = 4;
const MAX_ID_CANDIDATES = 32;
/** The most closing mark runs a literal's end is matched against. */
const MAX_CLOSING_RUNS = 8;

/** A mention token as the scan found it. */
type Token =
  | {
      readonly kind: "record";
      readonly start: number;
      readonly end: number;
      readonly record: RecordKind;
      /** Its task, when scoped and written in id characters. */
      readonly scope: string | null;
      /**
       * Its id as written, to the end of its run of id characters; `null`
       * when the token names its record in no id characters, which reads as
       * the kind's word.
       */
      readonly id: string | null;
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
  "；",
  "、",
]);

/** What separates a word from a mention written right after it. */
const MENTION_DELIMITERS: ReadonlySet<string> = new Set([
  ",",
  ";",
  "，",
  "；",
  "、",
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
  const nextAngleClose = nextIndexOf(text, ">");
  const nextLineBreak = nextIndexOf(text, "\n");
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
        const end = failedRecordEnd(text, at) ?? atWordEnd(text, at);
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
      const end = linkDestinationEnd(
        text,
        at + 1,
        nextAngleClose,
        nextLineBreak,
      );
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

/**
 * Where a record token that fails its grammar ends (`@chat:`, `@chat:t/`): past
 * the kind and the characters its parts may hold, so it stays as written and
 * what follows it is read as text. `null` for any other `@` word.
 */
function failedRecordEnd(text: string, at: number): number | null {
  const end = kindEnd(text, at + 1);
  if (text[end] !== ":") return null;
  if (!Object.hasOwn(RECORD_KINDS, text.slice(at + 1, end))) return null;
  let partsEnd = end + 1;
  while (
    partsEnd < text.length &&
    (isIdChar(text[partsEnd]) ||
      isOtherScriptPartChar(text[partsEnd]) ||
      text[partsEnd] === "/")
  ) {
    partsEnd += 1;
  }
  return partsEnd;
}

/**
 * The index of `char` at or after `from`, or -1; asked with `from` never
 * going back, it reads each part of `text` once however often it is asked.
 */
function nextIndexOf(text: string, char: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found === -1 || found >= from) return found;
    found = text.indexOf(char, from);
    return found;
  };
}

/** Where the whitespace-delimited word that `start` is in ends. */
function wordEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length && !isWhitespace(text[end])) end += 1;
  return end;
}

/**
 * Where an `@` word that is no mention ends: at a space, or before a mention
 * written right after a delimiter in it (`@src/a.ts,@chat:t/b`). An `@` inside
 * the word otherwise is the word's own (`@scope/pkg@1.0`).
 */
function atWordEnd(text: string, start: number): number {
  let end = start + 1;
  while (end < text.length && !isWhitespace(text[end])) {
    if (startsMentionAfterDelimiter(text, end)) break;
    end += 1;
  }
  return end;
}

/** Whether a known token's `@` stands at `at`, right after a delimiter. */
function startsMentionAfterDelimiter(text: string, at: number): boolean {
  return (
    text[at] === "@" &&
    MENTION_DELIMITERS.has(text[at - 1]) &&
    knownKindAt(text, at + 1)
  );
}

/** Whether a known token kind and its `:` start at `start`. */
function knownKindAt(text: string, start: number): boolean {
  const end = kindEnd(text, start);
  if (text[end] !== ":") return false;
  const kind = text.slice(start, end);
  return Object.hasOwn(RECORD_KINDS, kind) || OTHER_KINDS.has(kind);
}

function kindEnd(text: string, start: number): number {
  let end = start;
  while (
    end < text.length &&
    end - start <= MAX_KIND_CHARS &&
    ((text[end] >= "a" && text[end] <= "z") || text[end] === "-")
  ) {
    end += 1;
  }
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

/**
 * A link destination `(…)` from its `(` to the `)` that balances it, past a
 * backslash-escaped bracket, or to the first space; one written `(<…>)` is
 * read to its first `>` whatever it holds but a line break.
 */
function linkDestinationEnd(
  text: string,
  open: number,
  nextAngleClose: (from: number) => number,
  nextLineBreak: (from: number) => number,
): number {
  let depth = 1;
  let end = open + 1;
  if (text[end] === "<") {
    const close = nextAngleClose(end + 1);
    const lineBreak = nextLineBreak(end + 1);
    if (close !== -1 && (lineBreak === -1 || close < lineBreak)) {
      end = close + 1;
    }
  }
  while (end < text.length && !isWhitespace(text[end])) {
    const char = text[end];
    if (char === "\\") {
      end += 2;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return end + 1;
    }
    end += 1;
  }
  return Math.min(end, text.length);
}

/**
 * The mention token whose `@` is at `at`, or `null` for any other `@` word and
 * for a token that fails its grammar or a cap, which stays literal.
 */
function readToken(text: string, at: number): Token | null {
  const kindStart = at + 1;
  const end = kindEnd(text, kindStart);
  if (text[end] !== ":") return null;
  const kind = text.slice(kindStart, end);
  const body = end + 1;
  if (kind === "git") return readGitToken(text, at, body);
  if (kind === "github-pr" || kind === "github-issue") {
    return readGithubToken(text, at, body);
  }
  if (!Object.hasOwn(RECORD_KINDS, kind)) return null;
  return readRecordToken(text, at, body, RECORD_KINDS[kind]);
}

/**
 * Whether the word goes on at `at` (`@git:working-treehouse`), so the token
 * before it is no token; punctuation or a mark ends it.
 */
function continuesWord(text: string, at: number): boolean {
  const char = text[at];
  return isAsciiLetter(char) || isDigit(char) || char === "-";
}

function readGitToken(text: string, at: number, body: number): Token | null {
  if (
    text.startsWith("working-tree", body) &&
    !continuesWord(text, body + "working-tree".length)
  ) {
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
    while (hashEnd < text.length && isHex(text[hashEnd])) hashEnd += 1;
    const hashLength = hashEnd - hashStart;
    if (
      hashLength < MIN_COMMIT_CHARS ||
      hashLength > MAX_COMMIT_CHARS ||
      continuesWord(text, hashEnd)
    ) {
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
    !isWhitespace(text[runEnd]) &&
    !BRANCH_STOPS.has(text[runEnd]) &&
    !startsMentionAfterDelimiter(text, runEnd)
  ) {
    runEnd += 1;
  }
  const nameEnd = closingTailStart(text, nameStart, runEnd);
  const nameLength = nameEnd - nameStart;
  if (nameLength === 0 || nameLength > MAX_BRANCH_CHARS) return null;
  return { kind: "branch", start: at, end: runEnd, nameStart, nameEnd };
}

function readGithubToken(text: string, at: number, body: number): Token | null {
  let refEnd = body;
  while (
    refEnd < text.length &&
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
  while (numberEnd < text.length && isDigit(text[numberEnd])) numberEnd += 1;
  const digits = numberEnd - numberStart;
  if (digits === 0 || digits > MAX_GITHUB_NUMBER_DIGITS) return null;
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
 * A record token: its task (when scoped), a `/`, and its id. Each part must be
 * there: a part written in id characters is read whole and keeps within the
 * cap once the sentence's punctuation after it is set aside; a part written
 * in another script (`任务`, `你好`) makes the token read as its kind's word.
 * A token missing a part or its `/` (`@chat:`, `@chat:t/`, `@chat:/b`) is
 * `null`, so it stays as written with the text around it.
 */
function readRecordToken(
  text: string,
  at: number,
  body: number,
  record: RecordKind,
): RecordToken | null {
  let idStart = body;
  let scope: string | null = null;
  let readable = true;
  if (record.scoped) {
    const scopePart = readRecordPart(text, body, false);
    if (scopePart === null || text[scopePart.end] !== "/") return null;
    readable = scopePart.ascii;
    scope = scopePart.ascii ? text.slice(body, scopePart.end) : null;
    idStart = scopePart.end + 1;
  }
  const idPart = readRecordPart(text, idStart, true);
  if (idPart === null) return null;
  const idReadable = readable && idPart.ascii;
  return {
    kind: "record",
    start: at,
    end: idPart.end,
    record,
    scope: idReadable ? scope : null,
    id: idReadable ? text.slice(idStart, idPart.end) : null,
  };
}

/**
 * A record token's part from `start`: a run of id characters, read whole, or
 * a run in another script, which may hold ASCII letters and digits but no
 * other ASCII. `null` for no part, for an id run with nothing but `.` and `_`,
 * and for a part past the cap. An id's trailing `.` and `_` may be the
 * sentence's, so they are set aside before its cap (`trailingMayBeText`); a
 * task's, followed by its `/`, are its own.
 */
function readRecordPart(
  text: string,
  start: number,
  trailingMayBeText: boolean,
): { readonly end: number; readonly ascii: boolean } | null {
  let end = start;
  if (isIdChar(text[start])) {
    while (end < text.length && isIdChar(text[end])) end += 1;
    let core = end;
    while (core > start && (text[core - 1] === "." || text[core - 1] === "_")) {
      core -= 1;
    }
    if (core === start) return null;
    if (!trailingMayBeText) core = end;
    const coreLength = core - start;
    return coreLength === 0 || coreLength > MAX_ID_CHARS
      ? null
      : { end, ascii: true };
  }
  while (end < text.length && isOtherScriptPartChar(text[end])) end += 1;
  const length = end - start;
  return length === 0 || length > MAX_ID_CHARS ? null : { end, ascii: false };
}

const PUNCTUATION = /\p{P}/u;

/**
 * A character of a record part in another script: any character outside
 * ASCII but a space or punctuation (`—`, `…`, `，`), or an ASCII letter or
 * digit.
 */
function isOtherScriptPartChar(char: string): boolean {
  if (isAsciiLetter(char) || isDigit(char)) return true;
  return (
    char.charCodeAt(0) > 0x7f && !isWhitespace(char) && !PUNCTUATION.test(char)
  );
}

/** The run of `_` that ends `run`, `""` for none. */
function trailingUnderscores(run: string): string {
  let start = run.length;
  while (start > 1 && run[start - 1] === "_") start -= 1;
  return run.slice(start);
}

/**
 * The ids a run may name, in the order they are tried. The run as written
 * first; then the run cut before each `.` from its end, since what follows
 * one is the sentence's (`b.`, `b...and`). Before each of these, when the run
 * ends in a `_` run that closes emphasis opened before the token (`closer`),
 * the same run without it (`_@chat:t/b_`, `_@chat:t/b_.`).
 */
function idCandidates(run: string, closer: string): ReadonlyArray<string> {
  const candidates: string[] = [];
  const add = (id: string): void => {
    if (
      id.length > 0 &&
      id.length <= MAX_ID_CHARS &&
      candidates.length < MAX_ID_CANDIDATES &&
      !candidates.includes(id)
    ) {
      candidates.push(id);
    }
  };
  const addWithCloser = (prefix: string, exactFirst: boolean): void => {
    const underscores = trailingUnderscores(prefix).length;
    const shortened: string[] = [];
    if (
      closer.length > 0 &&
      underscores >= closer.length &&
      prefix.length - closer.length <= MAX_ID_CHARS
    ) {
      shortened.push(prefix.slice(0, prefix.length - closer.length));
    }
    if (exactFirst) add(prefix);
    for (const id of shortened) add(id);
    add(prefix);
  };
  addWithCloser(run, true);
  // A cut past the cap names nothing, so only cuts within it are read.
  for (
    let cut = Math.min(run.length - 1, MAX_ID_CHARS + 1);
    cut > 0;
    cut -= 1
  ) {
    if (run[cut] === "." && run[cut - 1] !== ".") {
      addWithCloser(run.slice(0, cut), false);
    }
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
    const runs: Array<{ readonly start: number; readonly end: number }> = [];
    let position = tail;
    while (
      position > start + 1 &&
      runs.length < MAX_CLOSING_RUNS &&
      isMark(text[position - 1])
    ) {
      let runStart = position - 1;
      while (
        runStart > start + 1 &&
        text[runStart - 1] === text[position - 1]
      ) {
        runStart -= 1;
      }
      runs.unshift({ start: runStart, end: position });
      position = runStart;
    }
    // The longest run of closing marks at the end that matches what is open,
    // innermost first; the runs before it are the word's own.
    for (let first = 0; first < runs.length; first += 1) {
      const closing = runs.slice(first);
      if (closing.length > this.openers.length) continue;
      const matches = closing.every(
        (run, index) =>
          text.slice(run.start, run.end) ===
          this.openers[this.openers.length - 1 - index],
      );
      if (!matches) continue;
      this.openers.length -= closing.length;
      this.parts.push(text.slice(start, closing[0].start));
      if (!this.drop) this.parts.push(text.slice(closing[0].start, tail));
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
    const { record, id } = token;
    if (id === null) {
      this.parts.push(`@${record.word}`);
      return;
    }
    const idStart = token.end - id.length;
    for (const candidate of idCandidates(id, this.openUnderscores())) {
      const title = this.title(record, token.scope, candidate);
      if (title === null) continue;
      this.parts.push(`@${title}`);
      this.free(idStart + candidate.length, token.end);
      return;
    }
    // No task here holds it: the id is the run to its first `.`, without a
    // `_` run that closes emphasis; what follows is the sentence's.
    const dot = id.indexOf(".", 1);
    let shown = dot === -1 ? id : id.slice(0, dot);
    const shownCloser = this.closer(trailingUnderscores(shown));
    if (shownCloser.length > 0 && shown.length > shownCloser.length) {
      shown = shown.slice(0, shown.length - shownCloser.length);
    }
    this.parts.push(`@${record.word}`);
    this.free(idStart + shown.length, token.end);
  }

  /** The innermost open emphasis when it is a `_` run, else `""`. */
  private openUnderscores(): string {
    const open = this.openers.at(-1);
    return open?.startsWith("_") === true ? open : "";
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
