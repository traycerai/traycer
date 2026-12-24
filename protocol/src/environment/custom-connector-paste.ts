import { isCustomHeaderName } from "./custom-connector-requests";

/**
 * Reads what a person pasted into the custom connector form: an address, a
 * command, a key, a client's settings or an email with any of them. It never
 * guesses, so a field it is unsure about stays empty. It runs in the form
 * only: nothing it reads is sent or logged.
 */

export interface PastedHeader {
  readonly name: string;
  readonly value: string;
}

/** One of several keys in a paste, with the words that stood before it. */
export interface PastedKey {
  readonly label: string;
  readonly key: string;
}

/** Something in the paste that the form can't use. */
export type PasteNote =
  | "private-key"
  | "client-secret"
  | "user-password"
  | "password"
  | "split-key"
  | "link-not-server";

export interface PastedServer {
  readonly kind: "web" | "command";
  readonly address: string;
  /** Empty when the paste names none. */
  readonly name: string;
  readonly key: string;
  /** The paste says a key is needed, whether or not it holds one. */
  readonly wantsKey: boolean;
  /** Null when the paste names no header for the key. */
  readonly keyHeader: string | null;
  readonly headers: readonly PastedHeader[];
  /** Names only: a command's variables are never saved. */
  readonly variables: readonly string[];
  /** More than one key, and nothing to tell which is meant. */
  readonly keys: readonly PastedKey[];
  readonly notes: readonly PasteNote[];
}

export interface PasteReading {
  readonly servers: readonly PastedServer[];
  /** A key without a server. */
  readonly key: {
    readonly value: string;
    readonly header: string | null;
  } | null;
  readonly keys: readonly PastedKey[];
  readonly notes: readonly PasteNote[];
  /** What to show when nothing was read. Null when it holds an unused secret. */
  readonly text: string | null;
}

type ServerDraft = {
  -readonly [Field in keyof PastedServer]: PastedServer[Field];
};

interface HeaderDraft {
  headers: PastedHeader[];
  key: string;
  keyHeader: string | null;
  wantsKey: boolean;
}

const PLACEHOLDER =
  /^(?:<.*>|\[.*\]|\{.*\}|\$.*|%.*%|\*+|\.+|x{3,}|(?:your|my|insert|replace|enter|example|changeme|todo|some|the)(?:[-_ ].*)?|[A-Z]+(?:_[A-Z]+)+)$/i;
const KEY_PREFIX =
  /^(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[a-z]|xapp|pat|lin|key|tok|token|ntn|secret|figd|shpat|npm|hf|api|dop|pypi)[-_]/i;
const TOKEN_START = /^(?:eyJ|AKIA|AIza)/;
const LAUNCHER =
  /^(?:npx|uvx|bunx|pnpx|node|python3?|docker|podman|deno|uv|pnpm|yarn|npm|bun|go|cargo|dotnet|java|pipx|sh|bash|zsh)$/;
const SITE_ENDING =
  "com|net|org|io|ai|dev|app|co|so|sh|xyz|cloud|tech|me|us|uk|de|in|eu|ca|fr|jp|au|nl|run|tools|info|biz|gg|to|ly|example|internal|local|corp|lan";
const SITE = new RegExp(
  `^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${SITE_ENDING})(?::\\d+)?(?:/\\S*)?$`,
  "i",
);
const LOCAL_SITE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/\S*)?$/;
const SECRET_LABEL =
  /(?:api[-_]?key|apikey|access[-_]?key|private[-_]?key|token|secret|passw(?:or)?d|passcode|passphrase|credential|^pat$|_pat$|^key$|[-_]key$|^sig$|^auth$|^authorization$)/i;
const ENV_ASSIGNMENT = /^[A-Z_][A-Z0-9_]*=/;
const AUTHORIZATION = /^authorization$/i;
/** `sam@acme.example:password` */
const EMAIL_LOGIN = /(?<![^\s@:])[^\s@:]+@[^\s@:]+\.[a-z]+:([^\s/]{6,})/gi;
const MARK = "•";

function digitCount(value: string): number {
  return value.replace(/\D/g, "").length;
}

export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return text === "" || (PLACEHOLDER.test(text) && !/\d{3}/.test(text));
}

/** A site without `https://`. A long mixed run in it is a key, whatever it ends with. */
function isBareSite(value: string): boolean {
  if (!SITE.test(value)) return false;
  const [site = ""] = value.split(/[/:]/);
  return !site
    .split(".")
    .some(
      (label) =>
        label.length >= 10 &&
        digitCount(label) >= 3 &&
        /[A-Z]/.test(label) &&
        /[a-z]/.test(label),
    );
}

/** Whether one word reads as a key. */
export function looksLikeKey(value: string): boolean {
  if (
    !/^[\w.\-+/=~:]{8,4096}$/.test(value) ||
    isPlaceholder(value) ||
    value.includes("://") ||
    isBareSite(value) ||
    LOCAL_SITE.test(value)
  )
    return false;
  if (TOKEN_START.test(value)) return true;
  if (KEY_PREFIX.test(value))
    return digitCount(value) > 0 || value.length >= 24;
  if (
    value.length >= 16 &&
    /^[A-Za-z]+$/.test(value) &&
    (value.match(/[a-z][A-Z]/g) ?? []).length >= 4
  )
    return true;
  return (
    /[a-z]/i.test(value) &&
    (digitCount(value) >= 3 ||
      (value.length >= 24 && /[a-z]/.test(value) && /[A-Z]/.test(value))) &&
    !value.includes("/mcp")
  );
}

/** Sure enough to hide even in a command, where a file name or a version may look odd. */
function isSurelyKey(value: string): boolean {
  if (!looksLikeKey(value)) return false;
  if (TOKEN_START.test(value)) return true;
  if (KEY_PREFIX.test(value) && value.length >= 12) return true;
  return (
    value.length >= 16 &&
    !/[.:]/.test(value) &&
    (/^[0-9a-f]{24,}$/i.test(value) ||
      (/[a-z]/.test(value) && /[A-Z]/.test(value)) ||
      (digitCount(value) >= 5 && /^[a-z0-9]+$/i.test(value)))
  );
}

/** Whether a value under this name is a secret, such as `--api-key` or `ACME_TOKEN`. */
function isSecretLabel(label: string): boolean {
  return SECRET_LABEL.test(label.replace(/^[^A-Za-z]+/, ""));
}

const AUTH_SCHEME = /^(?:bearer|basic|token)\s+/i;

/** Reads the characters that match from one place on. */
function readAt(text: string, at: number, characters: RegExp): string {
  const sticky = new RegExp(characters, "y");
  sticky.lastIndex = at;
  return sticky.exec(text)?.[0] ?? "";
}

/** The rest of a quoted text, whose opening quote stands before `at`. */
function quotedAt(text: string, at: number, quote: string): string {
  return readAt(
    text,
    at,
    quote === '"' ? /(?:\\.|[^"\\\n])+/ : new RegExp(`[^${quote}\\n]+`),
  );
}

/**
 * The value behind a label that starts at `label` and is followed by the value
 * at `at`. A quoted value is read to its closing quote, spaces included, and
 * one in an address to the next parameter.
 */
function valueAt(text: string, label: number, at: number): string {
  const before = text.charAt(label - 1);
  const first = text.charAt(at);
  if (/["'`]/.test(first)) return quotedAt(text, at + 1, first);
  if (/["'`]/.test(before) && !text.slice(label, at).includes(before))
    return quotedAt(text, at, before);
  return /[?&#]/.test(before)
    ? readAt(text, at, /[^\s"'`<>&#]+/)
    : readAt(text, at, /[^\s"'`]+/).replace(/[,;)}\]>]+$/, "");
}

/**
 * Every secret a text holds, longest first. Each pattern starts only where a
 * run of characters starts and no value is read twice, so a long paste is read
 * in one pass.
 */
function secretsIn(text: string): readonly string[] {
  const found = new Set<string>();
  const add = (value: string): void => {
    if (value.length >= 6 && !value.includes(MARK) && !isPlaceholder(value))
      found.add(value);
  };
  const addLabelled = (
    labels: RegExp,
    take: (value: string) => string,
  ): void => {
    let read = 0;
    for (const match of text.matchAll(labels)) {
      const [whole, label = ""] = match;
      const at = match.index + whole.length;
      if (match.index < read || !isSecretLabel(label)) continue;
      const value = valueAt(text, match.index, at);
      read = at + value.length;
      add(take(value));
    }
  };
  addLabelled(
    /(?<![\w-])([\w-]+)["']?\s*(?:=|:(?!\/\/))\s*(?:(?:bearer|basic|token)\s+)?/gi,
    (value) => value.replace(AUTH_SCHEME, ""),
  );
  addLabelled(/(?<![\w-])([\w-]+)\s+is\s+/gi, (value) =>
    digitCount(value) > 0 ? value.replace(/[.!?]+$/, "") : "",
  );
  addLabelled(/(?<!\S)(--?[A-Za-z][\w-]*)\s+(?=[^\s-])/g, (value) => value);
  for (const [, phrase = ""] of text.matchAll(
    /^[^\n:"'{]{0,40}\bpass(?:word|code|phrase)[ \t]*:[ \t]*([^\s"'].*)$/gim,
  ))
    add(phrase.trim());
  for (const [, password = ""] of text.matchAll(
    /:\/\/[^\s/:@"']*:([^\s/"']+)@/g,
  ))
    add(password);
  for (const match of text.matchAll(/(?<!\S)-u\s+(["']?)[^\s:"']+:/g)) {
    const at = match.index + match[0].length;
    const [, quote = ""] = match;
    add(quote === "" ? valueAt(text, 0, at) : quotedAt(text, at, quote));
  }
  for (const chunk of text.split(/[\s"'`<>,]+/)) {
    const word = chunk.replace(/[.,;!?)]+$/, "");
    if (isSurelyKey(word)) add(word);
    else
      for (const part of word.split(/[=/&?#:@]+/))
        if (isSurelyKey(part)) add(part);
  }
  for (const [, password = ""] of text.matchAll(EMAIL_LOGIN)) add(password);
  return [...found].sort((a, b) => b.length - a.length);
}

/** Each mark a hidden text shows, and the secret it stands for. */
export type SecretMarks = Readonly<Record<string, string>>;

/**
 * Replaces every secret in a text by a mark that keeps a long one's last four
 * characters. `whole` hides all of the text, for a word nobody recognised.
 */
export function hideSecrets(
  text: string,
  whole: boolean,
): { readonly text: string; readonly marks: SecretMarks } {
  const marks: Record<string, string> = {};
  let shown = text;
  for (const secret of whole ? [text] : secretsIn(text)) {
    let mark = MARK.repeat(4) + (secret.length >= 12 ? secret.slice(-4) : "");
    while (Object.hasOwn(marks, mark) && marks[mark] !== secret)
      mark = MARK + mark;
    marks[mark] = secret;
    shown = shown.split(secret).join(mark);
  }
  return { text: shown, marks };
}

export function revealSecrets(text: string, marks: SecretMarks): string {
  return Object.entries(marks)
    .sort(([a], [b]) => b.length - a.length)
    .reduce((shown, [mark, secret]) => shown.split(mark).join(secret), text);
}

/** Part of a mark is left where someone edited one: the secret is gone. */
export function holdsBrokenMark(revealed: string): boolean {
  return revealed.includes(MARK);
}

/** The last four characters of a key, long enough that they give nothing away. */
export function keyEnding(key: string): string | null {
  return key.length >= 12 ? key.slice(-4) : null;
}

function isAddress(value: string): boolean {
  try {
    return new URL(value).hostname !== "";
  } catch {
    return false;
  }
}

/** The web address a text is, with its scheme, or null. */
export function webAddress(text: string): string | null {
  const value = text.trim();
  if (value.length > 2048 || /\s/.test(value)) return null;
  if (/^https?:\/\//i.test(value)) return isAddress(value) ? value : null;
  if (value.includes("@")) return null;
  if (LOCAL_SITE.test(value)) return `http://${value}`;
  return isBareSite(value) ? `https://${value}` : null;
}

/** Splits a command line as a shell would, without running or expanding any of it. */
export function commandWords(line: string): readonly string[] {
  const text = line.replace(/\\\r?\n/g, " ");
  const words: string[] = [];
  let word = "";
  let quote = "";
  let open = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (quote !== "") {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && /["\\$`]/.test(next)) {
        word += next;
        i += 1;
      } else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      open = true;
    } else if (char === "\\" && /[\s"'$&|;]/.test(next)) {
      word += next;
      i += 1;
      open = true;
    } else if (/\s/.test(char)) {
      if (open || word !== "") words.push(word);
      word = "";
      open = false;
    } else word += char;
  }
  if (open || word !== "") words.push(word);
  return words;
}

/** Whether a line asks a shell for more than one plain command. */
export function hasShellOperators(line: string): boolean {
  return /&&|\|\||[;|<>`]|\$\(/.test(
    line.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""'),
  );
}

function quotedWord(word: string): string {
  // Read with a word behind it, which a last backslash would swallow.
  const [first, second] = commandWords(`${word} x`);
  if (!hasShellOperators(word) && first === word && second === "x") return word;
  if (!/["\\$`]/.test(word)) return `"${word}"`;
  if (!word.includes("'")) return `'${word}'`;
  return `"${word.replace(/["\\$`]/g, "\\$&")}"`;
}

/** The command line that `commandWords` splits back into these words. */
export function commandLine(words: readonly string[]): string {
  return words.map(quotedWord).join(" ");
}

function withoutAssignments(words: readonly string[]): readonly string[] {
  const first = words.findIndex((word) => !ENV_ASSIGNMENT.test(word));
  return first < 0 ? [] : words.slice(first);
}

/** Whether a line starts a program this form knows, or names one by its path. */
export function isCommandLine(line: string): boolean {
  const words = withoutAssignments(commandWords(line.trim()));
  const [program = ""] = words;
  return (
    (LAUNCHER.test(program) && words.length > 1) ||
    /^(?:\/|~\/|\.\.?\/|[A-Z]:\\)\S/.test(program)
  );
}

/** A connector's name from an id such as `acme-tools`. Empty for a key. */
export function readableName(id: string): string {
  const text = id
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 128);
  return text === "" || looksLikeKey(id)
    ? ""
    : text.charAt(0).toUpperCase() + text.slice(1);
}

function packageWord(words: readonly string[]): string {
  const [program = "", ...rest] = words;
  if (/^(?:docker|podman)$/.test(program))
    return (
      rest
        .filter((word) => /^[\w.-]+\/[\w./-]+(?::[\w.-]+)?$/.test(word))
        .at(-1) ?? ""
    );
  if (!LAUNCHER.test(program)) return program;
  return (
    rest.find(
      (word, index) =>
        !word.startsWith("-") &&
        !/^(?:run|exec|tool|dlx|x|install)$/.test(word) &&
        !/^--?(?:directory|project|cwd|from|with|package)$/.test(
          rest[index - 1] ?? "",
        ),
    ) ?? ""
  );
}

/** A connector's name from the package or program a command runs. */
export function commandName(words: readonly string[]): string {
  const parts = packageWord(words)
    .replace(/(.)@[^/@]*$/, "$1")
    .replace(/:[\w.-]+$/, "")
    .replace(/^@/, "")
    .split(/[/\\]/)
    .filter((part) => part !== "");
  let name = (parts.pop() ?? "").replace(/\.(?:m?js|ts|py|sh|exe|cmd)$/, "");
  if (/^(?:mcp|server|mcp-server|index|main|cli)$/.test(name))
    name = parts.pop() ?? name;
  return readableName(
    name
      .replace(/^(?:mcp-server-|server-|mcp-)/, "")
      .replace(/(?:-mcp-server|-mcp|-server)$/, ""),
  );
}

function webDraft(address: string, name: string): ServerDraft {
  return {
    kind: "web",
    address,
    name: readableName(name),
    key: "",
    wantsKey: false,
    keyHeader: null,
    headers: [],
    variables: [],
    keys: [],
    notes: [],
  };
}

function headerDraft(): HeaderDraft {
  return { headers: [], key: "", keyHeader: null, wantsKey: false };
}

/** Headers every MCP client sends by itself, so a pasted one says nothing. */
const CLIENT_HEADER =
  /^(?:accept|accept-encoding|content-type|content-length|user-agent|mcp-.*)$/i;

/** Takes a header as the key when its name says so, else as a header of its own. */
function takeHeader(
  draft: HeaderDraft,
  rawName: string,
  rawValue: string,
): void {
  const name = rawName.trim();
  const value = rawValue.trim();
  if (CLIENT_HEADER.test(name)) return;
  if (AUTHORIZATION.test(name)) {
    if (!/^bearer(?:\s|$)/i.test(value) && /^\w+\s/.test(value)) {
      draft.headers.push({ name, value });
      return;
    }
    const key = value.replace(/^bearer\s*/i, "");
    draft.wantsKey = true;
    draft.keyHeader = "Authorization";
    if (!isPlaceholder(key)) draft.key = key;
    return;
  }
  if (
    /(?:api-?key|token|secret)$/i.test(name) &&
    isCustomHeaderName(name) &&
    !draft.wantsKey
  ) {
    draft.wantsKey = true;
    draft.keyHeader = name;
    if (!isPlaceholder(value)) draft.key = value;
    return;
  }
  const unfilled = isPlaceholder(value) && /[$<{]|^your/i.test(value);
  draft.headers.push({ name, value: unfilled ? "" : value });
}

/** Takes a header written as one text, such as `X-Workspace: acme`. */
function takeHeaderLine(draft: HeaderDraft, line: string): void {
  const [, name, value] = /^([^:]+):\s*(.*)$/s.exec(line) ?? [];
  if (name !== undefined && value !== undefined) takeHeader(draft, name, value);
}

type Variables = Readonly<Record<string, string>>;

function assignment(text: string): readonly [string, string] {
  const at = text.indexOf("=");
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
}

/** `-e NAME=value` and `--env=NAME=value` of a container, cut to the name. */
function containerVariables(words: readonly string[]): {
  readonly words: readonly string[];
  readonly variables: Variables;
} {
  const kept = [...words];
  const variables: Record<string, string> = {};
  for (let i = 1; i < kept.length; i += 1) {
    const word = kept[i] ?? "";
    const joined = word.startsWith("--env=");
    if (!joined && word !== "-e" && word !== "--env") continue;
    const at = joined ? i : i + 1;
    const [name, value] = assignment(
      joined ? word.slice("--env=".length) : (kept[at] ?? ""),
    );
    if (!/^[A-Za-z_]\w*$/.test(name) || isSurelyKey(name)) continue;
    kept[at] = joined ? `--env=${name}` : name;
    variables[name] = value;
    i = at;
  }
  return { words: kept, variables };
}

/** The web server behind a command that only forwards to one. */
function forwardedServer(
  words: readonly string[],
  variables: Variables,
  name: string,
): ServerDraft | null {
  const forwarder = words.findIndex((word) =>
    /^(?:mcp-remote|supergateway)(?:@.*)?$/.test(word),
  );
  if (forwarder < 1) return null;
  const rest = words.slice(forwarder);
  const address = rest.find((word) => /^https?:\/\//.test(word));
  if (address === undefined) return null;
  const draft = headerDraft();
  rest.forEach((word, index) => {
    if (word === "--header")
      takeHeaderLine(
        draft,
        (rest[index + 1] ?? "").replace(
          /\$\{(\w+)\}/g,
          (whole, variable: string) => variables[variable] ?? whole,
        ),
      );
  });
  return { ...webDraft(address, name), ...draft };
}

function commandServer(
  line: readonly string[],
  given: Variables,
  name: string,
): ServerDraft {
  const forwarded = forwardedServer(line, given, name);
  if (forwarded !== null) return forwarded;
  let words = withoutAssignments(line);
  let variables: Variables = {
    ...given,
    ...Object.fromEntries(
      line.slice(0, line.length - words.length).map(assignment),
    ),
  };
  const [program = "", flag = "", script = ""] = words;
  if (
    /^(?:sh|bash|zsh)$/.test(program) &&
    /^-l?c$/.test(flag) &&
    script !== "" &&
    !hasShellOperators(script)
  )
    return commandServer(commandWords(script), variables, name);
  if (/^(?:docker|podman)$/.test(program)) {
    const container = containerVariables(words);
    words = container.words;
    variables = { ...container.variables, ...variables };
  }
  return {
    ...webDraft(commandLine(words), name),
    kind: "command",
    name: readableName(name) || commandName(words),
    variables: Object.keys(variables),
  };
}

/** What a parsed settings file may hold under a name. */
type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstText(
  fields: Fields,
  names: readonly string[],
): string | undefined {
  return names
    .map((name) => fields[name])
    .find(
      (value): value is string => typeof value === "string" && value !== "",
    );
}

function firstFields(fields: Fields, names: readonly string[]): Fields {
  return names.map((name) => fields[name]).find(isFields) ?? {};
}

function texts(fields: Fields): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [name, String(value)]),
  );
}

/** One server of a client's settings, under the name it has there. */
function settingsServer(name: string, value: unknown): ServerDraft | null {
  if (!isFields(value)) return null;
  const address = firstText(value, ["url", "serverUrl", "httpUrl", "uri"]);
  if (address !== undefined) {
    const draft = headerDraft();
    const headers = firstFields(
      { ...value, inner: firstFields(value, ["requestInit"]).headers },
      ["headers", "http_headers", "inner"],
    );
    for (const [header, text] of Object.entries(texts(headers)))
      takeHeader(draft, header, text);
    const bearer = firstText(value, ["bearer_token"]);
    if (bearer !== undefined && !isPlaceholder(bearer)) draft.key = bearer;
    if (
      bearer !== undefined ||
      Boolean(value.bearer_token_env_var) ||
      Boolean(value.env_http_headers)
    )
      draft.wantsKey = true;
    return { ...webDraft(address, name), ...draft };
  }
  const nested = isFields(value.command) ? value.command : {};
  const command = nested.path ?? value.command;
  const args = nested.args ?? value.args;
  let words: readonly string[];
  if (Array.isArray(command)) words = command.map(String);
  else if (typeof command !== "string" || command === "") return null;
  else words = /\s/.test(command) ? commandWords(command) : [command];
  return commandServer(
    [...words, ...(Array.isArray(args) ? args.map(String) : [])],
    texts(
      firstFields({ ...value, inner: nested.env }, [
        "inner",
        "env",
        "environment",
      ]),
    ),
    name,
  );
}

function settingsServers(entries: Fields): readonly ServerDraft[] {
  return Object.entries(entries).flatMap(
    ([name, value]) => settingsServer(name, value) ?? [],
  );
}

/** JSON as people paste it: single quotes, comments, trailing commas. */
function looseJson(text: string): unknown {
  const quoted = text.includes('"')
    ? text
    : text.replace(/'/g, '"').replace(/([{,]\s*)([\w-]+)\s*:/g, '$1"$2":');
  try {
    return JSON.parse(
      quoted.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"),
    );
  } catch {
    return null;
  }
}

function jsonServers(text: string): readonly ServerDraft[] | null {
  const end = text.lastIndexOf("}");
  if (end < 0 || !/["'\w]\s*:/.test(text)) return null;
  const brace = text.indexOf("{");
  const quote = text.indexOf('"');
  const whole = brace < 0 ? null : text.slice(brace, end + 1);
  const inner = quote < 0 ? null : `{${text.slice(quote, end + 1)}}`;
  const tries = /^\s*"[^"]+"\s*:\s*\{/.test(text)
    ? [inner, whole]
    : [whole, inner];
  for (const attempt of tries) {
    const read = attempt === null ? null : looseJson(attempt);
    if (!isFields(read)) continue;
    const nested = isFields(read.mcp)
      ? firstFields({ servers: read.mcp.servers, mcp: read.mcp }, [
          "servers",
          "mcp",
        ])
      : undefined;
    const listed = [
      read.mcpServers,
      read.mcp_servers,
      read.servers,
      nested,
    ].find(isFields);
    const single =
      firstText(read, ["url", "serverUrl", "httpUrl"]) !== undefined ||
      Boolean(read.command);
    const servers =
      listed === undefined && single
        ? settingsServers({ [firstText(read, ["name"]) ?? ""]: read })
        : settingsServers(listed ?? read);
    if (servers.length > 0) return servers;
  }
  return null;
}

function tomlValue(text: string): unknown {
  const json = text
    .replace(
      /^\{(.*)\}$/s,
      (_whole, inside: string) =>
        `{${inside.replace(/("?)([\w-]+)\1\s*=\s*/g, '"$2":')}}`,
    )
    .replace(/,\s*]$/, "]");
  try {
    return JSON.parse(json);
  } catch {
    return text.replace(/^['"]|['"]$/g, "");
  }
}

function tomlServers(text: string): readonly ServerDraft[] | null {
  const servers: Record<string, Record<string, unknown>> = {};
  let table: Record<string, unknown> | null = null;
  for (const line of text.split(/\r?\n/)) {
    const heading =
      /^\s*\[mcp_servers\.(?:"([^"]+)"|([\w-]+))(?:\.(\w+))?\]/.exec(line);
    if (heading !== null) {
      const [, quoted, plain = "", part] = heading;
      const server = (servers[quoted ?? plain] ??= {});
      table = server;
      if (part !== undefined) {
        table = {};
        server[part] = table;
      }
      continue;
    }
    const [, name, value] =
      /^\s*"?([\w-]+)"?\s*=\s*(.*\S)\s*$/.exec(line) ?? [];
    if (table !== null && name !== undefined && value !== undefined)
      table[name] = tomlValue(value);
  }
  const read = settingsServers(servers);
  return read.length > 0 ? read : null;
}

/** `claude mcp add …` and the same command of other clients. */
function clientCommandServers(
  words: readonly string[],
): readonly ServerDraft[] | null {
  if (words[2] === "add-json") {
    const settings = looseJson(words[4] ?? "");
    return isFields(settings)
      ? settingsServers({ [words[3] ?? ""]: settings })
      : null;
  }
  const draft = headerDraft();
  const variables: Record<string, string> = {};
  const plain: string[] = [];
  let address: string | undefined;
  let run: readonly string[] | null = null;
  for (let i = 3; i < words.length; i += 1) {
    const word = words[i] ?? "";
    const next = words[i + 1] ?? "";
    if (word === "--") {
      run = words.slice(i + 1);
      break;
    }
    if (!word.startsWith("-")) plain.push(word);
    else if (/^(?:-H|--header)$/.test(word)) takeHeaderLine(draft, next);
    else if (/^(?:-e|--env)$/.test(word)) {
      const [name, value] = assignment(next);
      variables[name] = value;
    } else if (word === "--url") address = next;
    else if (word === "--bearer-token-env-var") draft.wantsKey = true;
    if (
      /^(?:-H|--header|-e|--env|--url|--bearer-token-env-var|-t|--transport|-s|--scope|--type)$/.test(
        word,
      )
    )
      i += 1;
  }
  address ??= plain.find((word) => /^https?:\/\//.test(word));
  const name = plain.find((word) => word !== address) ?? "";
  if (run === null && address !== undefined)
    return [{ ...webDraft(address, name), ...draft }];
  const command = run ?? plain.slice(1);
  return command.length > 0 ? [commandServer(command, variables, name)] : null;
}

function basicLogin(login: string): string {
  return `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(login)))}`;
}

function curlServers(words: readonly string[]): readonly ServerDraft[] | null {
  const draft = headerDraft();
  let address: string | null = null;
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i] ?? "";
    const next = words[i + 1] ?? "";
    const [, attached] = /^(?:-H|--header=?)(.*)$/s.exec(word) ?? [];
    if (attached !== undefined) {
      takeHeaderLine(draft, attached === "" ? next : attached);
      if (attached === "") i += 1;
    } else if (/^(?:-u|--user)$/.test(word)) {
      if (next.includes(":"))
        draft.headers.push({ name: "Authorization", value: basicLogin(next) });
      i += 1;
    } else if (/^(?:-X|--request|-d|--data(?:-raw)?)$/.test(word)) i += 1;
    else address ??= webAddress(word.replace(/^--url=/, ""));
  }
  return address === null ? null : [{ ...webDraft(address, ""), ...draft }];
}

function toolServers(text: string): readonly ServerDraft[] | null {
  const words = commandWords(text.replace(/^\s*[$>%]\s+/, ""));
  const [program = "", group = "", verb = ""] = words;
  if (program === "curl") return curlServers(words);
  return /^(?:claude|codex|gemini|cursor-agent|amp|droid)$/.test(program) &&
    group === "mcp" &&
    verb.startsWith("add")
    ? clientCommandServers(words)
    : null;
}

interface Link {
  readonly address: string;
  readonly raw: string;
  readonly score: number;
}

/** Every address in a text, scored by how much it reads as an MCP server. */
function linksIn(text: string): readonly Link[] {
  const links: Link[] = [];
  for (const line of text.split(/\r?\n/))
    for (const match of line.matchAll(
      /https?:\/\/[^\s"'<>`)\]|]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>`)\]|]*)?/gi,
    )) {
      const raw = match[0].replace(/[.,;:!?*_]+$/, "");
      const address = webAddress(raw);
      if (
        address === null ||
        line.charAt(match.index + match[0].length) === "@" ||
        links.some((link) => link.address === address)
      )
        continue;
      const before = line.slice(0, match.index);
      const endpoint = /\/(?:mcp|sse)\b/i.test(address);
      let score = endpoint ? 4 : 0;
      if (/^https?:\/\/mcp[.-]/i.test(address)) score += 3;
      if (score === 0 && !/^https?:/i.test(raw) && !raw.includes("/"))
        score -= 2;
      if (/\b(?:server|endpoint|connect|url|address)\b/i.test(before))
        score += 1;
      if (
        !endpoint &&
        /guide|docs?\b|help|support|setup|getting.?started|read more|website|www\.|unsubscribe/i.test(
          before + address,
        )
      )
        score -= 3;
      links.push({ address, raw, score });
    }
  return links;
}

/** The links that are servers: every sure one, else the best guess. */
function serverLinks(links: readonly Link[]): readonly Link[] {
  const sure = links.filter((link) => link.score >= 3);
  if (sure.length > 0) return sure;
  const best = Math.max(...links.map((link) => link.score));
  return links.filter((link) => link.score === best && best >= -1);
}

/** The words before a key on its line, when they are short and hold no secret. */
function keyLabel(text: string, key: string): string {
  const line = text.split(/\r?\n/).find((each) => each.includes(key)) ?? "";
  const label = line
    .slice(0, line.indexOf(key))
    .replace(/[\s:=>*-]+$/, "")
    .trim();
  return label.length > 32 || secretsIn(label).length > 0 ? "" : label;
}

/** A mixed value right after "API key:" is one, whatever characters it uses. */
function isLabelledKey(value: string): boolean {
  return (
    /^[!-~]{8,4096}$/.test(value) &&
    !isPlaceholder(value) &&
    digitCount(value) >= 2 &&
    /[a-z]/i.test(value) &&
    (/[^\w.:/-]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)))
  );
}

/** Every key in a text without its links, in reading order. */
function keysIn(text: string, original: string): readonly PastedKey[] {
  const keys = new Set<string>();
  for (const [, word = ""] of text.matchAll(
    /\b(?:api[ _-]?key|access[ _-]?token|auth[ _-]?token|token|secret|password|passcode|bearer|key)\b[^\n]{0,40}?(?:\bis\b|[:=]|\bbearer\b)?\s*["'`*]*([^\s"'`*<>]{8,})/gi,
  )) {
    const key = word.replace(/[.,;!?)]+$/, "");
    if (looksLikeKey(key)) keys.add(key);
  }
  for (const [, word = ""] of text.matchAll(
    /\b(?:api[ _-]?key|token|key)\b[ \t]*[:=][ \t]*["'`*]*([^\s"'`]{8,})/gi,
  )) {
    const key = word.replace(/[.,;*]+$/, "");
    if (![...keys].some((read) => key.includes(read)) && isLabelledKey(key))
      keys.add(key);
  }
  for (const word of text.split(/[\s"'`*<>(),]+/)) {
    const key = word.replace(/[.,;!?]+$/, "");
    if (looksLikeKey(key) && (KEY_PREFIX.test(key) || key.startsWith("eyJ")))
      keys.add(key);
  }
  if (keys.size === 0)
    for (const line of text.split(/\r?\n/))
      if (looksLikeKey(line.trim())) keys.add(line.trim());
  return [...keys].map((key) => ({ label: keyLabel(original, key), key }));
}

/** Whether a mail program broke the key over two lines. */
function isSplitKey(text: string, key: string): boolean {
  const [, rest] =
    /^[ \t]*\r?\n[ \t]*([\w-]{6,})[ \t]*(?:\r?\n|$)/.exec(
      text.slice(text.indexOf(key) + key.length),
    ) ?? [];
  return rest !== undefined && digitCount(rest) > 0 && looksLikeKey(key + rest);
}

function unusableLogin(text: string, original: string): PasteNote | null {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(original)) return "private-key";
  if (/\bclient[ _-]?id\b/i.test(text) && /\bclient[ _-]?secret\b/i.test(text))
    return "client-secret";
  if (
    (/\buser(?:name)?\b\s*[:=]/i.test(text) &&
      /\bpass(?:word|code)?\b\s*[:=]/i.test(text)) ||
    original.search(EMAIL_LOGIN) >= 0
  )
    return "user-password";
  return null;
}

/** An email, a chat message or a note. */
function readProse(text: string): PasteReading {
  const links = linksIn(text);
  const servers = serverLinks(links);
  const rest = links.reduce(
    (left, link) => left.split(link.raw).join(" "),
    text,
  );
  const draft = webDraft("", "");
  const unusable = unusableLogin(rest, text);
  if (unusable !== null) draft.notes = [unusable];
  if (unusable !== "private-key") {
    const headers = headerDraft();
    for (const [, name = "", value = ""] of rest.matchAll(
      /^[ \t>*-]*((?:x-[\w-]+)|authorization|api-?key)[ \t]*:[ \t]*(\S.*)$/gim,
    ))
      takeHeader(headers, name, value);
    Object.assign(draft, headers);
  }
  if (unusable === null && draft.key === "") {
    const keys = keysIn(rest, text);
    const [only] = keys;
    draft.wantsKey ||=
      keys.length > 0 || /\b(?:key|token)\b\s*[:=]/i.test(rest);
    if (keys.length > 1) draft.keys = keys;
    else if (only !== undefined && isSplitKey(text, only.key))
      draft.notes = ["split-key"];
    else if (only !== undefined) draft.key = only.key;
    else if (/\bpass(?:word|code|phrase)\b[ \t]*[:=][ \t]*\S/i.test(rest))
      draft.notes = ["password"];
  }
  if (servers.length > 0)
    return {
      servers: servers.map((link) => ({ ...draft, address: link.address })),
      key: null,
      keys: [],
      notes: [],
      text: null,
    };
  const found = draft.key !== "" || draft.keys.length > 0;
  return {
    servers: [],
    key:
      draft.key === "" ? null : { value: draft.key, header: draft.keyHeader },
    keys: draft.keys,
    notes: links.length > 0 && found ? ["link-not-server"] : draft.notes,
    text: found || draft.notes.length > 0 ? null : text,
  };
}

function serversOnly(servers: readonly PastedServer[]): PasteReading {
  return { servers, key: null, keys: [], notes: [], text: null };
}

function keyOnly(value: string): PasteReading {
  return {
    servers: [],
    key: { value, header: null },
    keys: [],
    notes: [],
    text: null,
  };
}

export function readPaste(pasted: string): PasteReading {
  const text = pasted
    .replace(/[\u200b\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[“”]/g, '"')
    .trim();
  const [, fenced] = /```[\w-]*\s*\n([\s\S]*?)```/.exec(text) ?? [];
  const body = (fenced ?? text).trim().replace(/^`([^`]+)`$/, "$1");

  const [, variable = "", , assigned = ""] =
    /^(?:export\s+|set\s+)?([A-Za-z_]\w*)=(["']?)(\S+?)\2;?$/.exec(body) ?? [];
  if (
    (SECRET_LABEL.test(variable) || looksLikeKey(assigned)) &&
    !isPlaceholder(assigned)
  )
    return keyOnly(assigned);

  const word = body.replace(/^bearer\s+/i, "");
  if (looksLikeKey(word)) return keyOnly(word);

  const address = webAddress(body.replace(/^<|>$/g, ""));
  if (address !== null && !/[[\]()]/.test(body))
    return serversOnly([webDraft(address, "")]);

  const line = body.replace(/^\s*[$>%]\s+/, "");
  const command =
    isCommandLine(line) && !line.replace(/\\\r?\n/g, " ").includes("\n");
  if (command && hasShellOperators(line))
    return { servers: [], key: null, keys: [], notes: [], text: line };

  const servers =
    toolServers(body) ??
    jsonServers(body) ??
    tomlServers(body) ??
    (command ? [commandServer(commandWords(line), {}, "")] : null);
  return servers === null ? readProse(text) : serversOnly(servers);
}
