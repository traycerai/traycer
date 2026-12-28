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
  | "link-not-server"
  /** A key in a place that nothing here reads. */
  | "unused-key";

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
  headers: readonly PastedHeader[];
  key: string;
  keyHeader: string | null;
  wantsKey: boolean;
}

const PLACEHOLDER =
  /^(?:<.*>|\[.*\]|\{.*\}|\$.*|%.*%|\*+|\.+|x{3,}|(?:your|my|insert|replace|enter|example|changeme|todo|some|the)(?:[-_ ].*)?)$/i;
/** `ACME_API_KEY`. The same words in small letters may be a password. */
const VARIABLE_NAME = /^[A-Z]+(?:_[A-Z]+)+$/;
const PROVIDER_PREFIX =
  /^(?:(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[a-z]|xapp|lin|ntn|figd|shpat|hf|dop|pypi)[-_]|npm_)/i;
const TOKEN_START = /^(?:eyJ|AKIA|AIza)/;
const LAUNCHER =
  /^(?:npx|uvx|bunx|pnpx|node|python3?|docker|podman|deno|uv|pnpm|yarn|npm|bun|go|cargo|dotnet|java|pipx|sh|bash|zsh)$/;
const WINDOWS_SHELL = /^(?:cmd|powershell|pwsh)(?:\.exe)?$/i;
const SITE_ENDING =
  "com|net|org|io|ai|dev|app|co|so|sh|xyz|cloud|tech|me|us|uk|de|in|eu|ca|fr|jp|au|nl|run|tools|info|biz|gg|to|ly|example|internal|local|corp|lan";
const SITE = new RegExp(
  `^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${SITE_ENDING})(?::\\d+)?(?:/\\S*)?$`,
  "i",
);
const LOCAL_SITE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/\S*)?$/;
const SECRET_LABEL =
  /(?:api[-_]?key|access[-_]?(?:key|code)|private[-_]?key|token|secret|signature|passw(?:or)?d|passcode|passphrase|credential|bearer$|^(?:pat|key|sig|pass|pw|pwd|jwt|auth|authorization|cookie|session)$|_pat$|[-_]key$|(?<!by|com|tres)pass$|pwd$|^(?!no[-_]).*[-_]auth$)/i;
const ENV_ASSIGNMENT = /^[A-Z_][A-Z0-9_]*=/;
const AUTHORIZATION = /^authorization$/i;
/** `sam@acme.example:password`. Up to five digits alone there are a port. */
const EMAIL_LOGIN =
  /(?<![^\s@:])[^\s@:]+@[^\s@:]+\.[a-z]+:(?!\d{1,5}(?![^\s/]))([^\s/]+)/gi;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const MARK = "•";

function digitCount(value: string): number {
  return value.replace(/\D/g, "").length;
}

export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return (
    text === "" ||
    VARIABLE_NAME.test(text) ||
    (PLACEHOLDER.test(text) && !/\d{3}/.test(text))
  );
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

/**
 * Whether one word is a program's path. A key may start with a slash and hold
 * more, but then none of its parts is a folder's plain name, and one of them
 * mixes letters and digits as no file does.
 */
export function isPath(value: string): boolean {
  if (/^(?:~|\.\.?|[A-Za-z]:)[\\/]/.test(value)) return true;
  if (!value.startsWith("/") || /[+=]/.test(value)) return false;
  return (
    /^\/[A-Z]?[a-z]{2,}\//.test(value) ||
    !value
      .split("/")
      .some(
        (part) =>
          part.length >= 12 &&
          /\d/.test(part) &&
          (/^[0-9a-f]+$/i.test(part) ||
            (/[A-Z]/.test(part) && /[a-z]/.test(part))),
      )
  );
}

function hasKeyPrefix(word: string): boolean {
  return (
    PROVIDER_PREFIX.test(word) ||
    /^(?:pat|key|tok|token|secret|npm|api)[-_]/i.test(word)
  );
}

/** Whether one word reads as a key. */
export function looksLikeKey(value: string): boolean {
  if (
    !/^[\w.\-+/=~:]{8,4096}$/.test(value) ||
    isPlaceholder(value) ||
    value.includes("://") ||
    isBareSite(value) ||
    LOCAL_SITE.test(value) ||
    isPath(value)
  )
    return false;
  if (TOKEN_START.test(value)) return true;
  if (hasKeyPrefix(value)) return digitCount(value) > 0 || value.length >= 24;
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
  if (hasKeyPrefix(value) && value.length >= 12) return true;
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

/**
 * A name that says by itself that a short value under it is a secret:
 * `--password`, `DB_PASSWORD`, `--api-key`, but not `--max-tokens`.
 */
const SHORT_SECRET_LABEL =
  /(?:(?:api|access|secret|private|auth)[-_]?key|access[-_]?code|token|secret|passw(?:or)?d|passcode|passphrase|credential|authorization|(?<!by|com|tres)pass|pwd|(?:^|[-_])(?:pw|pat))$/i;
/** A setting, never a secret: `--require-token true`. */
const PLAIN_SETTING = /^(?:true|false|none|null|on|off|yes|no)$/i;

const AUTH_SCHEME = /^(?:bearer|basic|token)\s+/i;

/** A word as any sentence has it, without a digit, a symbol or a hyphen. */
function isPlainWord(value: string): boolean {
  return /^[A-Za-z]+[.,;:!?)]*$/.test(value);
}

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

/** Whether a quote that ends `text` opens a shell's `-c` script. */
function opensScript(text: string): boolean {
  return /(?:^|\s)-\w*c\s+["'`]$/.test(text);
}

/**
 * The value behind a label that starts at `label` and is followed by the value
 * at `at`. A quoted value is read to its closing quote, spaces included, one in
 * an address to the next parameter, and one in a script to its next word.
 */
function valueAt(text: string, label: number, at: number): string {
  const before = text.charAt(label - 1);
  const first = text.charAt(at);
  if (/["'`]/.test(first)) return quotedAt(text, at + 1, first);
  // `sh -c "acme --token \"value\""`: the quote of a script inside a quote.
  const [, inner] = /^\\(["'`])/.exec(text.slice(at, at + 2)) ?? [];
  if (inner !== undefined)
    return readAt(
      text,
      at + 2,
      new RegExp(`(?:[^${inner}\\\\\\n]|\\\\(?!${inner}))+`),
    );
  if (
    /["'`]/.test(before) &&
    !text.slice(label, at).includes(before) &&
    !opensScript(text.slice(Math.max(0, label - 16), label))
  )
    return quotedAt(text, at, before);
  return /[?&#]/.test(before)
    ? readAt(text, at, /[^\s"'`<>&#]+/)
    : readAt(text, at, /[^\s"'`]+/).replace(/[,;)}\]>]+$/, "");
}

/**
 * Every secret a text holds. A placeholder under a secret's name counts too:
 * hiding one costs nothing. Each pattern starts only where a run of characters
 * starts and no value is read twice, so a long paste is read in one pass.
 */
function secretsIn(text: string): readonly string[] {
  return secretsAndPlaces(text).secrets;
}

/**
 * The secrets a text holds, and where a short one stands under a secret's
 * name. A short one is hidden there only: elsewhere it is an ordinary letter.
 */
function secretsAndPlaces(text: string): {
  readonly secrets: readonly string[];
  readonly places: readonly (readonly [number, number])[];
} {
  const found = new Set<string>();
  const places: [number, number][] = [];
  // `${NAME}` names a variable, and a person has to see which.
  const add = (value: string): void => {
    if (
      value.length >= 6 &&
      !value.includes(MARK) &&
      !/^\$\{\w+\}?$/.test(value)
    )
      found.add(value);
  };
  // A short value is one under a name that says so, `$NAME` and settings aside.
  const addAt = (value: string, from: number, label: string): void => {
    if (value.length >= 6) add(value);
    else if (
      value !== "" &&
      from >= 0 &&
      SHORT_SECRET_LABEL.test(label) &&
      !PLAIN_SETTING.test(value) &&
      !value.includes(MARK) &&
      !/^\$\{?\w+\}?$/.test(value)
    )
      places.push([from, from + value.length]);
  };
  const addLabelled = (
    labels: RegExp,
    take: (value: string) => string,
  ): void => {
    let read = 0;
    for (const match of text.matchAll(labels)) {
      const [whole, label = ""] = match;
      const at = match.index + whole.length;
      const isSecret =
        isSecretLabel(label) ||
        (label === "code" && /[?&]/.test(text.charAt(match.index - 1)));
      if (match.index < read || !isSecret) continue;
      const value = valueAt(text, match.index, at);
      read = at + value.length;
      const taken = take(value);
      addAt(taken, text.indexOf(taken, at), label);
    }
  };
  addLabelled(
    /(?<![\w-])([\w-]+)\\?["']?\s*(?:=|:(?!\/\/))\s*(?:(?:bearer|basic|token)\s+)?/gi,
    (value) => value.replace(AUTH_SCHEME, ""),
  );
  addLabelled(/(?<![\w-])([\w-]+)\s+is\s+/gi, (value) =>
    isPlainWord(value) ? "" : value.replace(/[.!?]+$/, ""),
  );
  for (const [, value = ""] of text.matchAll(/\bbearer\s+([^\s"'`<>]+)/gi))
    if (!isPlainWord(value)) add(value.replace(/[.,;!?)]+$/, ""));
  addLabelled(/(?<!\S)(--?[A-Za-z][\w.:-]*)\s+(?=[^\s-])/g, (value) => value);
  for (const [, phrase = ""] of text.matchAll(
    /^[^\n:"'{]{0,40}\bpass(?:word|code|phrase)[ \t]*:[ \t]*([^\s"'].*)$/gim,
  ))
    add(phrase.trim());
  // A password that stands where a login does is one at any length.
  const addLogin = (value: string, from: number): void => {
    if (value.length >= 6) add(value);
    else if (
      value !== "" &&
      !value.includes(MARK) &&
      !/^\$\{?\w+\}?$/.test(value)
    )
      places.push([from, from + value.length]);
  };
  for (const match of text.matchAll(/:\/\/[^\s/:@"']*:([^\s/"']+)@/g)) {
    const [whole, password = ""] = match;
    addLogin(password, match.index + whole.length - 1 - password.length);
  }
  for (const [, login = ""] of text.matchAll(/:\/\/([^\s/:@"']+)@/g))
    if (!isPlainWord(login)) add(login);
  for (const match of text.matchAll(
    /(?<!\S)(?:-u\s*|--user[\s=]\s*)(["']?)([^\s:"'=/]+):/g,
  )) {
    const at = match.index + match[0].length;
    const [, quote = "", user = ""] = match;
    const value =
      quote === "" ? valueAt(text, 0, at) : quotedAt(text, at, quote);
    // `-u 1000:1000` names a user and a group, not a password.
    if (/^\d+$/.test(user) && /^\d+$/.test(value)) add(value);
    else addLogin(value, at);
  }
  // Some services give each person a host of their own, named by a key.
  const addLabels = (host: string): void => {
    for (const label of host.split(".")) if (isSurelyKey(label)) add(label);
  };
  for (const [, host = ""] of text.matchAll(
    /:\/\/(?:[^\s/?#@"'`<>]*@)?([^\s/?#:@"'`<>]+)/g,
  ))
    addLabels(host);
  for (const chunk of text.split(/[\s"'`<>,]+/)) {
    const word = chunk.replace(/[.,;!?)]+$/, "");
    // `--env=NAME=value`: the value is judged, not the name with it, unless
    // the name is a key itself.
    const [name = ""] =
      /^(?:--?[A-Za-z][\w-]*=)?(?:[A-Za-z_]\w*=)?(?=[^=])/.exec(word) ?? [];
    const value =
      digitCount(name) < 3 && !name.split("=").some(isSurelyKey)
        ? word.slice(name.length)
        : word;
    if (isSurelyKey(value)) add(value);
    else
      for (const part of value.split(/[=/&?#:@]+/))
        if (isSurelyKey(part)) add(part);
        // A host pasted without `https://`.
        else if (SITE.test(part)) addLabels(part);
  }
  for (const login of text.matchAll(EMAIL_LOGIN)) {
    const [whole, password = ""] = login;
    const to = login.index + whole.length;
    if (password.length >= 6) add(password);
    else if (!password.includes(MARK)) places.push([to - password.length, to]);
  }
  // An address with an id like this in it may need no other key.
  for (const [address] of text.matchAll(/:\/\/[^\s"'`<>]+/g))
    for (const [id] of address.matchAll(UUID)) add(id);
  return { secrets: [...found], places };
}

/**
 * Where a text holds its secrets and these. Those that overlap or touch are one
 * part.
 */
function hiddenParts(
  text: string,
  secrets: readonly string[],
  at: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
  const { secrets: own, places } = secretsAndPlaces(text);
  const parts = [...own, ...secrets].flatMap((secret) => {
    const found: [number, number][] = [];
    if (secret === "") return found;
    for (
      let at = text.indexOf(secret);
      at >= 0;
      at = text.indexOf(secret, at + secret.length)
    )
      found.push([at, at + secret.length]);
    return found;
  });
  const merged: [number, number][] = [];
  for (const [from, to] of [...parts, ...places, ...at].sort(
    ([a], [b]) => a - b,
  )) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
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
  return marked(
    text,
    whole ? [[0, text.length]] : hiddenParts(text, [], []),
    [],
  );
}

/**
 * As `hideSecrets`, and hides what a command's own rule finds too: `also`
 * wherever it stands, and the parts of the text `at` names. Their marks keep
 * no ending, which a value written with escapes would give away.
 */
export function hideSecretsWith(
  text: string,
  also: readonly string[],
  at: readonly (readonly [number, number])[],
): { readonly text: string; readonly marks: SecretMarks } {
  return marked(text, hiddenParts(text, also, at), also);
}

/** Keep the structure of an unreadable config for correction. Only show
 * values whose position is clear, even if the last string ends mid-escape. */
export function hideConfig(text: string): {
  readonly text: string;
  readonly marks: SecretMarks;
} {
  const parts: [number, number][] = [];
  const containers: string[] = [];
  let table = "";
  let field = "";
  const tokens =
    /"""|'''|^\[mcp_servers\.(?:[\w.-]+|"[^"\n]+"|'[^'\n]+')(?:\.\w+)?\]?|"((?:\\.|[^"\\\n])*\\?)"?|'([^'\n]*)'?|[{}[\],:=]|[^\s"'{}[\],:=]+/gm;
  for (
    let token = tokens.exec(text);
    token !== null;
    token = tokens.exec(text)
  ) {
    const raw = token[0];
    // A line inside a multiline value can look like a new assignment.
    if (raw === '"""' || raw === "'''") {
      const from = tokens.lastIndex;
      let end = from;
      while (end < text.length && !text.startsWith(raw, end)) {
        if (raw === '"""' && text[end] === "\\" && end + 1 < text.length) end++;
        end++;
      }
      if (end > from) parts.push([from, end]);
      tokens.lastIndex = end + raw.length;
      field = "";
      continue;
    }
    if (raw.startsWith("[mcp_servers.")) {
      table = raw;
      field = "";
      continue;
    }
    if (raw === ":" || raw === "=") continue;
    if (raw === "{" || raw === "[") {
      containers.push(raw === "[" ? "array" : field);
      if (raw !== "[" || field !== "command") field = "";
      continue;
    }
    if (raw === "}" || raw === "]" || raw === ",") {
      if (raw !== ",") containers.pop();
      field = "";
      continue;
    }
    const literal = token[1] ?? token[2];
    const value = literal ?? raw;
    const from = token.index + (literal === undefined ? 0 : 1);
    const to = from + value.length;
    const parent = containers.at(-1);
    if (
      parent !== "array" &&
      field === "" &&
      /^\s*[:=]/.test(text.slice(token.index + raw.length))
    ) {
      // An env variable or header called "command" is still a secret.
      field = /(?:^|\.)(?:env|environment|headers|http_headers)\]?$/i.test(
        parent ?? table,
      )
        ? "private"
        : value;
      continue;
    }
    const label = field;
    field = "";
    if (!value) continue;
    if (label === "command" && /^(?!-)(?:[A-Za-z]:)?[\w./~\\-]+$/.test(value))
      continue;
    if (label === "name" && /^[\w .-]+$/.test(value)) continue;
    if (label === "url") {
      const address =
        /^(https?:\/\/)(?:([^/?#\s]+)@)?(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?(?=[/?#]|$)/i.exec(
          value,
        );
      if (address) {
        const [origin, scheme = "", login] = address;
        // Without a delimiter a partial host could still be a login.
        const closed = token.index + raw.length > to;
        const end =
          !closed && origin.length === value.length
            ? scheme.length
            : origin.length;
        if (login && end > scheme.length)
          parts.push([
            from + scheme.length,
            from + scheme.length + login.length,
          ]);
        if (end < value.length) parts.push([from + end, to]);
        continue;
      }
    }
    parts.push([from, to]);
  }
  return marked(text, parts, "all");
}

function marked(
  text: string,
  parts: readonly (readonly [number, number])[],
  endless: readonly string[] | "all",
): { readonly text: string; readonly marks: SecretMarks } {
  const marks: Record<string, string> = {};
  let shown = "";
  let read = 0;
  for (const [from, to] of parts) {
    const secret = text.slice(from, to);
    const ending =
      secret.length >= 12 && endless !== "all" && !endless.includes(secret)
        ? secret.slice(-4)
        : "";
    let mark = MARK.repeat(4) + ending;
    while (Object.hasOwn(marks, mark) && marks[mark] !== secret)
      mark = MARK + mark;
    marks[mark] = secret;
    shown += text.slice(read, from) + mark;
    read = to;
  }
  return { text: shown + text.slice(read), marks };
}

export function revealSecrets(text: string, marks: SecretMarks): string {
  return Object.entries(marks)
    .sort(([a], [b]) => b.length - a.length)
    .reduce((shown, [mark, secret]) => shown.split(mark).join(secret), text);
}

/** How often each mark stands in a text. Part of a longer one is not a mark. */
function markCounts(
  text: string,
  marks: SecretMarks,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  Object.keys(marks)
    .sort((a, b) => b.length - a.length)
    .reduce((left, mark) => {
      const parts = left.split(mark);
      counts.set(mark, parts.length - 1);
      return parts.join(" ");
    }, text);
  return counts;
}

/**
 * Half of an erased mark can read as another one: `••••efgh` without its `e`
 * holds `••••`. Then one mark is gone and another stands more often than shown.
 */
export function mistakesMark(
  text: string,
  shown: string,
  marks: SecretMarks,
): boolean {
  const before = markCounts(shown, marks);
  const now = [...markCounts(text, marks)];
  return (
    now.some(([mark, count]) => count < (before.get(mark) ?? 0)) &&
    now.some(([mark, count]) => count > (before.get(mark) ?? 0))
  );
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
  if (/^https?:\/\//i.test(value)) {
    // URL would silently repair extra slashes and backslashes.
    if (/^https?:\/\/\//i.test(value) || value.includes("\\")) return null;
    return isAddress(value) ? value : null;
  }
  if (value.includes("@")) return null;
  const url = LOCAL_SITE.test(value)
    ? `http://${value}`
    : isBareSite(value)
      ? `https://${value}`
      : null;
  return url !== null && isAddress(url) ? url : null;
}

/** A space may split a host or start instructions after a complete address.
 * For a single-label host, only a key distinguishes the latter. */
export function invalidAddress(text: string): boolean {
  const [first = ""] = text.split(/\s/, 1);
  if (
    !/^(?:https?:|[a-z][\w+.-]+:\/\/|(?:localhost|[\w.-]+\.[\w-]+):)/i.test(
      first,
    ) &&
    !isBareSite(first) &&
    !LOCAL_SITE.test(first)
  )
    return false;
  const address = webAddress(first);
  if (address === null) return true;
  if (text === first) return false;
  const { hostname } = new URL(address);
  // URL normalizes IPv4 to dotted decimal and encloses IPv6 in brackets.
  if (
    hostname.includes(".") ||
    hostname === "localhost" ||
    hostname.startsWith("[")
  )
    return false;
  return !readProse(text).servers.some(
    (server) => server.key !== "" || server.keys.length > 0,
  );
}

/** Splits a command line as a shell would, without running or expanding any of it. */
export function commandWords(line: string): readonly string[] {
  return commandWordsAt(line.replace(/\\\r\n/g, "\\\n")).map(
    ({ value }) => value,
  );
}

/** Each word `commandWords` reads, and where it is written in the line. */
function commandWordsAt(text: string): readonly {
  readonly value: string;
  readonly from: number;
  readonly to: number;
}[] {
  const words: { value: string; from: number; to: number }[] = [];
  let word = "";
  let quote = "";
  let open = false;
  let from = -1;
  const end = (to: number): void => {
    if (open || word !== "") words.push({ value: word, from, to });
    word = "";
    open = false;
    from = -1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (quote !== "") {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && /["\\$`\n]/.test(next)) {
        if (next !== "\n") word += next;
        i += 1;
      } else word += char;
    } else if (/\s/.test(char) || (char === "\\" && next === "\n")) end(i);
    else {
      if (from < 0) from = i;
      if (char === '"' || char === "'") {
        quote = char;
        open = true;
      } else if (char === "\\" && /[^\S\n]|["'$&|;]/.test(next)) {
        word += next;
        i += 1;
        open = true;
      } else word += char;
    }
  }
  end(text.length);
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

/** `cmd /c …` or `powershell -File …`, and not a sentence about them. */
function startsWindowsShell(words: readonly string[]): boolean {
  const [program = "", ...rest] = words;
  if (!WINDOWS_SHELL.test(program)) return false;
  if (!/^cmd/i.test(program)) return /^-[a-z]+$|\.ps1$/i.test(rest[0] ?? "");
  // `/c` or `/k`, after nothing but other switches: `/d`, `/v:on`.
  const first = rest.find((word) => !/^\/(?![ck]$)[a-z](?::\w+)?$/i.test(word));
  return /^\/[ck]$/i.test(first ?? "");
}

/** Whether a line starts a program this form knows, or names one by its path. */
export function isCommandLine(line: string): boolean {
  const words = withoutAssignments(commandWords(line.trim()));
  const [program = ""] = words;
  return (
    (LAUNCHER.test(program) && words.length > 1) ||
    startsWindowsShell(words) ||
    /^(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])\S/.test(program)
  );
}

/** A connector's name from an id such as `acme-tools`. Empty when it holds a key. */
export function readableName(id: string): string {
  const text = id
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 128);
  return text === "" ||
    id.split(/[\s/]+/).some(looksLikeKey) ||
    secretsIn(id).length > 0
    ? ""
    : text.charAt(0).toUpperCase() + text.slice(1);
}

/** Options that take no value: the word behind any other one is its value. */
const PLAIN_OPTION =
  /^(?:-[yqitdAum]|-it|-jar|--(?:yes|quiet|silent|rm|init|interactive|tty|detach|privileged|read-only|bun|offline|isolated|frozen|locked)|--(?:prefer|no|allow|experimental)-[\w-]+)$/;

/** The package, image, file or program that a command runs. */
function packageWord(words: readonly string[]): string {
  const [program = "", ...rest] = words;
  if (WINDOWS_SHELL.test(program)) {
    // `cmd /c npx acme-mcp` and `powershell -File acme.ps1` run what follows.
    const runOption = rest.findIndex((word) =>
      /^(?:\/[ck]|-(?:c|command|f|file))$/i.test(word),
    );
    return runOption < 0 ? "" : packageWord(rest.slice(runOption + 1));
  }
  if (!LAUNCHER.test(program)) return program;
  const container = /^(?:docker|podman)$/.test(program);
  return (
    rest.find((word, index) => {
      const before = rest[index - 1] ?? "";
      return (
        !word.startsWith("-") &&
        !/^(?:run|exec|tool|dlx|x|install)$/.test(word) &&
        (!before.startsWith("-") ||
          before === "--" ||
          before.includes("=") ||
          PLAIN_OPTION.test(before)) &&
        (!container || word.includes("/"))
      );
    }) ?? ""
  );
}

/** A connector's name from what a command runs. Empty when that holds a secret. */
function commandName(words: readonly string[]): string {
  const word = packageWord(words);
  if (
    !/^[\w@.:~+/\\-]+$/.test(word) ||
    secretsIn(commandLine(words)).some((secret) => word.includes(secret))
  )
    return "";
  const parts = word
    .replace(/^[\w+]+:\/\/[^/]*/, "")
    .replace(/(.)@[^/@]*$/, "$1")
    .replace(/:[\w.-]+$/, "")
    .replace(/^@/, "")
    .split(/[/\\]/)
    .filter((part) => part !== "");
  let name = (parts.pop() ?? "").replace(
    /\.(?:[mc]?js|[mc]?ts|py|sh|exe|cmd|bat|ps1|jar|git|tgz)$/,
    "",
  );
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
    name,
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

/**
 * Takes a header as the key when its name says so, else as a header of its own.
 * Of two keys the one in `Authorization` is the key, whichever comes first.
 */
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
      draft.headers = [...draft.headers, { name, value }];
      return;
    }
    if (draft.keyHeader !== null && !AUTHORIZATION.test(draft.keyHeader)) {
      draft.headers = [
        ...draft.headers,
        { name: draft.keyHeader, value: draft.key },
      ];
      draft.key = "";
    }
    const key = value.replace(/^bearer\s*/i, "");
    draft.wantsKey = true;
    draft.keyHeader = "Authorization";
    if (draft.key === "" && !isPlaceholder(key)) draft.key = key;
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
  draft.headers = [...draft.headers, { name, value: unfilled ? "" : value }];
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

/**
 * The variables a command line sets, by name: in front of the program, in a
 * container's `-e`, and in a shell's `-c` script. A forwarder is read as a
 * command here: what it runs is still a command.
 */
export function commandVariables(
  line: string,
): Readonly<Record<string, string>> {
  return variablesOf(commandWords(line));
}

function variablesOf(line: readonly string[]): Variables {
  const words = withoutAssignments(line);
  const front = Object.fromEntries(
    line.slice(0, line.length - words.length).map(assignment),
  );
  const [program = "", flag = "", script = ""] = words;
  if (
    /^(?:sh|bash|zsh)$/.test(program) &&
    /^-l?c$/.test(flag) &&
    script !== "" &&
    !hasShellOperators(script)
  )
    return { ...front, ...variablesOf(commandWords(script)) };
  return /^(?:docker|podman)$/.test(program)
    ? { ...containerVariables(words).variables, ...front }
    : front;
}

/**
 * A command line without the variables named, as a pasted command leaves them
 * out: one set in front of the program, a container's `-e NAME=value` and
 * `--env=NAME=value`, and either inside a shell's `-c` script. Only their own
 * characters go; the rest stays as written, quotes and all. A container's
 * variable in `bare` keeps its `-e NAME`, which was there before its value.
 */
export function withoutVariables(
  line: string,
  names: readonly string[],
  bare: readonly string[],
): string {
  const text = line.replace(/\\\r\n/g, "\\\n");
  const words = commandWordsAt(text);
  const values = words.map(({ value }) => value);
  const lead = values.length - withoutAssignments(values).length;
  const edits: (readonly [number, number, string])[] = [];
  let last = false;
  // A word goes with the space after it, and the last one with the line's end.
  const cut = (first: number, to: number): void => {
    const next = words[to + 1];
    last ||= next === undefined;
    edits.push([words[first]?.from ?? 0, next?.from ?? text.length, ""]);
  };
  values.slice(0, lead).forEach((value, at) => {
    if (names.includes(assignment(value)[0])) cut(at, at);
  });
  const [program = "", flag = "", script = ""] = values.slice(lead);
  const scriptWord = words[lead + 2];
  if (
    /^(?:sh|bash|zsh)$/.test(program) &&
    /^-l?c$/.test(flag) &&
    script !== "" &&
    scriptWord !== undefined &&
    !hasShellOperators(script)
  ) {
    // The script is cut as the shell reads it, then quoted again as one word.
    edits.push([
      scriptWord.from,
      scriptWord.to,
      commandLine([withoutVariables(script, names, bare)]),
    ]);
  } else if (/^(?:docker|podman)$/.test(program))
    for (let at = lead + 1; at < values.length; at += 1) {
      const word = values[at] ?? "";
      const joined = word.startsWith("--env=");
      if (!joined && word !== "-e" && word !== "--env") continue;
      const value = joined ? at : at + 1;
      const [name] = assignment(
        joined ? word.slice("--env=".length) : (values[value] ?? ""),
      );
      const written = words[value];
      if (names.includes(name) && bare.includes(name) && written)
        edits.push([written.from, written.to, joined ? `--env=${name}` : name]);
      else if (names.includes(name)) cut(at, value);
      at = value;
    }
  let kept = text;
  for (const [from, to, written] of edits.sort(([a], [b]) => b - a))
    kept = kept.slice(0, from) + written + kept.slice(to);
  return last ? kept.trimEnd() : kept;
}

/** A login this form can't use, and the text without it. */
function unusableLogin(text: string): {
  readonly note: PasteNote | null;
  readonly rest: string;
} {
  const cut = (note: PasteNote, login: RegExp) => ({
    note,
    rest: text.replace(login, " "),
  });
  if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(text))
    return cut(
      "private-key",
      /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-*|$)/g,
    );
  if (/client[ _-]?id\b/i.test(text) && /client[ _-]?secret\b/i.test(text))
    return cut(
      "client-secret",
      /client[ _-]?(?:id|secret)\b["']?\s*[:=]?\s*["']?[^\s"',;}]+/gi,
    );
  if (
    /\buser(?:name)?\b["']?\s*[:=]/i.test(text) &&
    /\bpass(?:word|code)?\b["']?\s*[:=]/i.test(text)
  )
    return cut(
      "user-password",
      /\b(?:user(?:name)?|pass(?:word|code)?)\b["']?\s*[:=]\s*(?:"[^"\n]*"|\S+)/gi,
    );
  return { note: null, rest: text };
}

/** "Password: …", to the end of its line or its quotes. */
const PASSWORD_ENTRY =
  /\bpass(?:word|code|phrase)["']?[ \t]*[:=][ \t]*(?:"[^"\n]*"|[^\n"]+)/gi;

/** Sure enough to say a key was left out: "Key: required" and "auth: oauth" hold none. */
function isWorthNaming(secret: string): boolean {
  return (
    secret.length >= 8 &&
    !isPlaceholder(secret) &&
    !/^(?:\d+|oauth.*)$/i.test(secret) &&
    (digitCount(secret) > 0 ||
      /[^\w\s.-]/.test(secret) ||
      secret.split(/[-_\s]+/).length > 2)
  );
}

/** The login behind `Basic`, which a paste may hold as plain text. */
function basicText(value: string): string {
  const [, login] = /^basic\s+(\S+)$/i.exec(value) ?? [];
  if (login === undefined) return "";
  try {
    return new TextDecoder().decode(
      Uint8Array.from(atob(login), (char) => char.charCodeAt(0)),
    );
  } catch {
    return "";
  }
}

/** What to say about the secrets of a text that are nowhere in its reading. */
function leftOut(
  text: string,
  read: Pick<PastedServer, "address" | "key" | "keys" | "headers">,
): readonly PasteNote[] {
  const { note, rest } = unusableLogin(
    text
      .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, " ")
      .replace(/\bmcp-[\w-]+["']?\s*:\s*["']?[^\s"']+/gi, " "),
  );
  const keys = [
    read.key,
    ...read.keys.map(({ key }) => key),
    ...read.headers.map(({ value }) => value),
  ].map((key) => key.replace(/\\/g, ""));
  const held = [
    read.address,
    ...keys,
    ...read.headers.map(({ value }) => basicText(value)),
  ].join("\n");
  const unused = (from: string): number =>
    secretsIn(from).filter((secret) => {
      const value = secret.replace(/\\/g, "").replace(/[.,;:!?)\]}*]+$/, "");
      return (
        isWorthNaming(value) &&
        !held.includes(value) &&
        !keys.some((key) => key.length >= 6 && value.includes(key))
      );
    }).length;
  const all = unused(rest);
  const others = all === 0 ? 0 : unused(rest.replace(PASSWORD_ENTRY, " "));
  return [
    ...(note === null ? [] : [note]),
    ...(all > others ? (["password"] as const) : []),
    ...(others > 0 ? (["unused-key"] as const) : []),
  ];
}

/** A server with a note for each secret of `source` that it does not hold. */
function noted(server: ServerDraft, source: string): ServerDraft {
  return {
    ...server,
    notes: [...new Set([...server.notes, ...leftOut(source, server)])],
  };
}

/** The web server behind a command that only forwards to one. */
function forwardedServer(
  words: readonly string[],
  variables: Variables,
  name: string,
): ServerDraft | null {
  if (words[0] !== "npx") return null;
  const runner = packageWord(words);
  if (!/^(?:mcp-remote|supergateway)(?:@.*)?$/.test(runner)) return null;
  const rest = words.slice(words.indexOf(runner) + 1);
  const address = rest.find((word) => /^https?:\/\//.test(word));
  if (address === undefined) return null;
  const draft = headerDraft();
  rest.forEach((word, index) => {
    const [, option = "", attached] =
      /^(-H|--header|--oauth2Bearer)(?:=(.*))?$/s.exec(word) ?? [];
    if (option === "") return;
    const value = (attached ?? rest[index + 1] ?? "").replace(
      /\$\{(\w+)\}/g,
      (whole, variable: string) => variables[variable] ?? whole,
    );
    if (option === "--oauth2Bearer") takeHeader(draft, "Authorization", value);
    else takeHeaderLine(draft, value);
  });
  const given = Object.entries(variables).map((entry) => entry.join("="));
  return noted(
    { ...webDraft(address, name), ...draft },
    commandLine([...words, ...given]),
  );
}

function commandServer(
  line: readonly string[],
  given: Variables,
  name: string,
): ServerDraft {
  let words = withoutAssignments(line);
  let variables: Variables = {
    ...given,
    ...Object.fromEntries(
      line.slice(0, line.length - words.length).map(assignment),
    ),
  };
  const forwarded = forwardedServer(words, variables, name);
  if (forwarded !== null) return forwarded;
  const [program = "", flag = "", script = ""] = words;
  let suggested = "";
  if (
    /^(?:sh|bash|zsh)$/.test(program) &&
    /^-l?c$/.test(flag) &&
    script !== "" &&
    !hasShellOperators(script)
  ) {
    // The script can suggest a name, but the shell and its positional
    // arguments are part of the command that the person supplied.
    const inner = commandWords(script);
    const assigned = variablesOf(inner);
    const names = Object.keys(assigned);
    if (names.length > 0) {
      variables = { ...assigned, ...variables };
      words = [
        program,
        flag,
        withoutVariables(script, names, names),
        ...words.slice(3),
      ];
    }
    if (name === "") suggested = commandName(withoutAssignments(inner));
  }
  if (/^(?:docker|podman)$/.test(program)) {
    const container = containerVariables(words);
    words = container.words;
    variables = { ...container.variables, ...variables };
  }
  return {
    ...webDraft(commandLine(words), name),
    kind: "command",
    name: name || suggested || commandName(words),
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

const ADDRESS_FIELDS = ["url", "serverUrl", "httpUrl", "server_url"];

/** One server of a client's settings, under the name it has there. */
function settingsServer(name: string, value: unknown): ServerDraft | null {
  if (!isFields(value)) return null;
  const address = firstText(value, [...ADDRESS_FIELDS, "uri"]);
  if (address !== undefined) {
    const url = webAddress(address);
    if (url === null) return null;
    const draft = headerDraft();
    const headers = firstFields(
      { ...value, inner: firstFields(value, ["requestInit"]).headers },
      ["headers", "http_headers", "inner"],
    );
    for (const [header, text] of Object.entries(texts(headers)))
      takeHeader(draft, header, text);
    const bearer = firstText(value, [
      "bearer_token",
      "authorization_token",
      "authorization",
    ]);
    if (bearer !== undefined) takeHeader(draft, "Authorization", bearer);
    const key = firstText(value, ["apiKey", "api_key"]);
    if (key !== undefined && draft.key === "" && !isPlaceholder(key))
      draft.key = key;
    if (
      key !== undefined ||
      Boolean(value.bearer_token_env_var) ||
      Boolean(value.env_http_headers)
    )
      draft.wantsKey = true;
    return noted({ ...webDraft(url, name), ...draft }, JSON.stringify(value));
  }
  const nested = isFields(value.command) ? value.command : {};
  const command = nested.path ?? value.command;
  const args = nested.args ?? value.args;
  if (args !== undefined && !isWordList(args)) return null;
  let words: readonly string[];
  if (isWordList(command)) words = command;
  else if (typeof command !== "string" || command === "") return null;
  // Beside its arguments, a path is one program, spaces and all.
  else
    words =
      /\s/.test(command) &&
      !(
        args !== undefined &&
        /^(?:[/~]|\.\.?[\\/]|\\\\|[A-Za-z]:[\\/])/.test(command)
      )
        ? commandWords(command)
        : [command];
  if (!words[0]) return null;
  return commandServer(
    [...words, ...(args ?? [])],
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

function isWordList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((word) => typeof word === "string")
  );
}

/** Keep a supplied label verbatim, except when it contains a credential.
 * Generated names use a stricter guess because they come from arbitrary text. */
function configName(id: string): string {
  for (const word of id.split(/[\s/=:]+/))
    if (
      (PROVIDER_PREFIX.test(word) || TOKEN_START.test(word)) &&
      isSurelyKey(word)
    )
      return "";
  return /[:=]/.test(id) && secretsIn(id).length > 0 ? "" : id;
}

function settingsServers(entries: Fields): readonly ServerDraft[] {
  const servers: ServerDraft[] = [];
  for (const [id, value] of Object.entries(entries)) {
    const server = settingsServer(configName(id), value);
    if (server !== null) servers.push(server);
    else if (isFields(value) && ("command" in value || "url" in value))
      return [];
  }
  return servers;
}

/** JSON as people paste it: single quotes, comments, trailing commas. */
function looseJson(text: string): unknown {
  const quoted = text.includes('"')
    ? text
    : text.replace(/'/g, '"').replace(/([{,]\s*)([\w-]+)\s*:/g, '$1"$2":');
  return (
    (
      parsedJson(text) ??
      parsedJson(withoutTrailingCommas(quoted.replace(/^\s*\/\/.*$/gm, "")))
    )?.value ?? null
  );
}

function parsedJson(text: string): { readonly value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

/** JSON without a comma before a closing bracket. Strings stay as written. */
function withoutTrailingCommas(json: string): string {
  const closes = /\s*[}\]]/y;
  let out = "";
  let quoted = false;
  for (let i = 0; i < json.length; i += 1) {
    const char = json.charAt(i);
    if (quoted) {
      if (char === "\\") {
        out += json.slice(i, i + 2);
        i += 1;
        continue;
      }
      if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      closes.lastIndex = i + 1;
      if (closes.test(json)) continue;
    }
    out += char;
  }
  return out;
}

function jsonServers(text: string): readonly ServerDraft[] | null {
  const end = text.lastIndexOf("}");
  if (end < 0 || !/["'\w]\s*:/.test(text)) return null;
  const brace = text.indexOf("{");
  const quote = text.indexOf('"');
  const whole = { from: brace, json: text.slice(brace, end + 1) };
  const inner = { from: quote, json: `{${text.slice(quote, end + 1)}}` };
  const { from, json } = /^\s*"[^"]+"\s*:\s*\{/.test(text) ? inner : whole;
  const read = from < 0 ? null : looseJson(json);
  if (!isFields(read)) return null;
  const nested = isFields(read.mcp)
    ? firstFields({ servers: read.mcp.servers, mcp: read.mcp }, [
        "servers",
        "mcp",
      ])
    : undefined;
  const listed = [read.mcpServers, read.mcp_servers, read.servers, nested].find(
    isFields,
  );
  const single =
    firstText(read, [...ADDRESS_FIELDS, "uri"]) !== undefined ||
    Boolean(read.command);
  const servers =
    listed === undefined && single
      ? settingsServers({
          [firstText(read, ["name", "server_label"]) ?? ""]: read,
        })
      : settingsServers(listed ?? read);
  const around = `${text.slice(0, from)} ${text.slice(end + 1)}`;
  if (servers.length > 0) return servers.map((server) => noted(server, around));
  return null;
}

function tomlValue(text: string): unknown {
  // TOML's `'...'` has no escapes, and JSON has no such string.
  const quoted = /^[[{]/.test(text)
    ? text.replace(
        /("(?:\\.|[^"\\])*")|'([^']*)'/g,
        (_whole, double: string | undefined, literal: string) =>
          double ?? JSON.stringify(literal),
      )
    : text;
  const json = quoted
    .replace(
      /^\{(.*)\}$/s,
      (_whole, inside: string) =>
        // A name's `=` becomes `:`. A quoted value stays as it is, `=` and all.
        `{${inside.replace(
          /("?)([\w-]+)\1\s*=\s*|"(?:\\.|[^"\\])*"|'[^']*'/g,
          (whole, _quote, name: string | undefined) =>
            name === undefined ? whole : `"${name}":`,
        )}}`,
    )
    .replace(/,\s*]$/, "]");
  try {
    return JSON.parse(json);
  } catch {
    if (/^'[^']*'$/.test(text)) return text.slice(1, -1);
    return /^["'[{]/.test(text) ? undefined : text;
  }
}

/** The lines of a TOML text without comments, an array written over several
 * of them as one. */
function tomlLines(text: string): readonly string[] {
  const lines: string[] = [];
  let open = 0;
  for (const line of text.split(/\r?\n/)) {
    const array = open > 0 || /^\s*"?[\w-]+"?\s*=\s*\[/.test(line);
    const code = line.replace(/("(?:\\.|[^"\\])*"|'[^']*')|#.*/g, "$1");
    if (open > 0) lines[lines.length - 1] += ` ${code.trim()}`;
    else lines.push(code);
    const bare = array ? code.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, "") : "";
    open += bare.split("[").length - bare.split("]").length;
  }
  return lines;
}

function tomlServers(text: string): readonly ServerDraft[] | null {
  // Maps, so that a table named `__proto__` is a table like any other.
  const servers = new Map<string, Map<string, unknown>>();
  let table: Map<string, unknown> | null = null;
  let around = "";
  for (const line of tomlLines(text)) {
    const heading =
      /^\s*\[mcp_servers\.(?:"([^"]+)"|([\w-]+))(?:\.(\w+))?\]/.exec(line);
    if (heading !== null) {
      const [, quoted, plain = "", part] = heading;
      const name = quoted ?? plain;
      const server = servers.get(name) ?? new Map<string, unknown>();
      servers.set(name, server);
      table = server;
      if (part !== undefined) {
        table = new Map<string, unknown>();
        server.set(part, table);
      }
      continue;
    }
    // Any other heading ends the server's table.
    if (/^\s*\[\[?[^\]]*\]\]?\s*(?:#.*)?$/.test(line)) table = null;
    const [, name, value] =
      /^\s*"?([\w-]+)"?\s*=\s*(.*\S)\s*$/.exec(line) ?? [];
    if (table !== null && name !== undefined && value !== undefined) {
      const parsed = tomlValue(value);
      if (parsed === undefined) return null;
      table.set(name, parsed);
    } else if (table !== null && line.trim() !== "") return null;
    else around += `${line}\n`;
  }
  const read = settingsServers(tableFields(servers));
  return read.length > 0 ? read.map((server) => noted(server, around)) : null;
}

/** A TOML table as fields, each name its own field. */
function tableFields(table: ReadonlyMap<string, unknown>): Fields {
  return Object.fromEntries(
    [...table].map(([name, value]) => [
      name,
      value instanceof Map ? tableFields(value) : value,
    ]),
  );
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
      /^(?:-H|--header|-e|--env|--url|--bearer-token-env-var|-t|--transport|-s|--scope|--type|--client-id|--callback-port|--timeout|--description)$/.test(
        word,
      ) ||
      (/^--[\w-]+$/.test(word) && isSecretLabel(word))
    )
      i += 1;
  }
  address ??= plain.find((word) => /^https?:\/\//.test(word));
  const name = configName(plain.find((word) => word !== address) ?? "");
  if (run === null && address !== undefined)
    return [
      noted({ ...webDraft(address, name), ...draft }, commandLine(words)),
    ];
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
    } else if (/^(?:-u|--user=?)/.test(word)) {
      const [, given = ""] = /^(?:-u|--user=?)(.*)$/s.exec(word) ?? [];
      const login = given === "" ? next : given;
      if (login.includes(":"))
        takeHeader(draft, "Authorization", basicLogin(login));
      if (given === "") i += 1;
    } else if (word === "--oauth2-bearer") {
      takeHeader(draft, "Authorization", next);
      i += 1;
    } else if (/^(?:-X|--request|-d|--data(?:-raw)?)$/.test(word)) i += 1;
    else address ??= webAddress(word.replace(/^--url=/, ""));
  }
  return address === null
    ? null
    : [noted({ ...webDraft(address, ""), ...draft }, commandLine(words))];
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

/** The words before a key on its line, from the last key or odd word on. */
function keyLabel(
  text: string,
  key: string,
  keys: ReadonlySet<string>,
): string {
  const line = text.split(/\r?\n/).find((each) => each.includes(key)) ?? "";
  const words = line.slice(0, line.indexOf(key)).slice(-64).split(/\s+/);
  const last = words.findLastIndex((word) => {
    const bare = word.replace(/^["'`*(<]+|["'`*)>.,;:!?]+$/g, "");
    return keys.has(bare) || (bare.length >= 6 && /\d/.test(bare));
  });
  const label = words
    .slice(last + 1)
    .join(" ")
    .replace(/^\s*(?:and|or)\s+/i, "")
    .replace(/[\s:=>*-]+$/, "")
    .trim();
  return label.length > 32 || secretsIn(label).length > 0 ? "" : label;
}

/**
 * A mixed value right after "API key:" is one, whatever characters it uses, and
 * so are several words joined by `_`, which no sentence has.
 */
function isLabelledKey(value: string): boolean {
  if (!/^[!-~]{8,4096}$/.test(value) || isPlaceholder(value)) return false;
  if (value.length >= 16 && /^[a-z]+(?:_[a-z]+){2,}$/.test(value)) return true;
  return (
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
    if (looksLikeKey(key) && (hasKeyPrefix(key) || key.startsWith("eyJ")))
      keys.add(key);
  }
  if (keys.size === 0)
    for (const line of text.split(/\r?\n/))
      if (looksLikeKey(line.trim())) keys.add(line.trim());
  return [...keys].map((key) => ({
    label: keyLabel(original, key, keys),
    key,
  }));
}

/** Whether a mail program broke the key over two lines. */
function isSplitKey(text: string, key: string): boolean {
  const [, rest] =
    /^[ \t]*\r?\n[ \t]*([\w-]{6,})[ \t]*(?:\r?\n|$)/.exec(
      text.slice(text.indexOf(key) + key.length),
    ) ?? [];
  return rest !== undefined && digitCount(rest) > 0 && looksLikeKey(key + rest);
}

/** An email, a chat message or a note. */
function readProse(text: string): PasteReading {
  const emailLogin = text.search(EMAIL_LOGIN) >= 0;
  const links = linksIn(emailLogin ? text.replace(EMAIL_LOGIN, " ") : text);
  const servers = serverLinks(links);
  const login = unusableLogin(
    links.reduce(
      (left, link) => left.split(link.raw).join(" "),
      emailLogin ? text.replace(EMAIL_LOGIN, " ") : text,
    ),
  );
  const { rest } = login;
  const draft = { ...webDraft("", ""), ...headerDraft() };
  const notes = new Set<PasteNote>(login.note === null ? [] : [login.note]);
  if (emailLogin) notes.add("user-password");
  for (const [, name = "", value = ""] of rest.matchAll(
    /^[ \t>*-]*((?:x-[\w-]+)|authorization|api-?key)[ \t]*:[ \t]*(\S.*)$/gim,
  ))
    takeHeader(draft, name, value);
  if (draft.key === "") {
    const keys = keysIn(rest, text);
    const [only] = keys;
    draft.wantsKey ||=
      keys.length > 0 || /\b(?:key|token)\b\s*[:=]/i.test(rest);
    if (keys.length > 1) draft.keys = keys;
    else if (only !== undefined && isSplitKey(text, only.key))
      notes.add("split-key");
    else if (only !== undefined) draft.key = only.key;
    else if (/\bpass(?:word|code|phrase)\b[ \t]*[:=][ \t]*\S/i.test(rest))
      notes.add("password");
  }
  const found = draft.key !== "" || draft.keys.length > 0;
  // With nothing read the text stays in the box, and all it holds with it.
  if ((found || servers.length > 0) && !notes.has("split-key"))
    for (const note of leftOut(rest, draft)) notes.add(note);
  if (servers.length > 0) {
    // Nothing says which of several sites a key is for, so none of them gets it.
    const sites = new Set(
      servers.map(({ address }) => {
        const url = webAddress(address);
        return url === null ? address : new URL(url).origin;
      }),
    );
    const given =
      sites.size > 1 && (found || draft.headers.length > 0)
        ? { ...draft, key: "", keyHeader: null, headers: [], wantsKey: true }
        : draft;
    return serversOnly(
      servers.map(({ address }) => ({ ...given, address, notes: [...notes] })),
    );
  }
  if (links.length > 0 && found) notes.add("link-not-server");
  return {
    servers: [],
    key:
      draft.key === "" ? null : { value: draft.key, header: draft.keyHeader },
    keys: draft.keys,
    notes: [...notes],
    text: found || notes.size > 0 ? null : text,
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

/** What a command line runs, for one that was typed and not pasted. */
export function readCommand(line: string): PastedServer {
  return commandServer(commandWords(line), {}, "");
}

/** An incomplete config must not fall through to searching prose for keys or links. */
export function isConfigText(text: string): boolean {
  return /^(?:\{|\[mcp_servers\b|"[^"]+"\s*:\s*\{|\x60{3}(?:jsonc?|toml)\b)/i.test(
    text.trimStart(),
  );
}

export function readPaste(pasted: string): PasteReading {
  // Typography fixes for copied prose must not change quoted config values.
  if (/^\s*\{/.test(pasted)) {
    const servers = jsonServers(pasted);
    if (servers !== null) return serversOnly(servers);
  }
  const text = pasted
    .replace(/[\u200b\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u201c\u201d]/g, '"')
    .trim();
  const [, fenced] = /```[\w-]*\s*\n([\s\S]*?)```/.exec(text) ?? [];
  const body = (fenced ?? text).trim().replace(/^`([^`]+)`$/, "$1");

  if (invalidAddress(body))
    return { servers: [], key: null, keys: [], notes: [], text: body };

  const [, variable = "", , assigned = ""] =
    /^(?:export\s+|set\s+)?([A-Za-z_]\w*)=(["']?)(\S+?)\2;?$/.exec(body) ?? [];
  if (
    (SECRET_LABEL.test(variable) || looksLikeKey(assigned)) &&
    !isPlaceholder(assigned)
  )
    return keyOnly(assigned);

  const word = body.replace(/^bearer\s+/i, "");
  if (
    looksLikeKey(word) ||
    (word !== body &&
      /^[!-~]{8,}$/.test(word) &&
      !isPlainWord(word) &&
      !isPlaceholder(word))
  )
    return keyOnly(word);

  const address = webAddress(body.replace(/^<|>$/g, ""));
  if (address !== null && !/[[\]()]/.test(body))
    return serversOnly([webDraft(address, "")]);

  const line = body.replace(/^\s*[$>%]\s+/, "");
  const command =
    isCommandLine(line) && !line.replace(/\\\r?\n/g, " ").includes("\n");
  if (command && hasShellOperators(line))
    return { servers: [], key: null, keys: [], notes: [], text: line };

  const servers = command
    ? [commandServer(commandWords(line), {}, "")]
    : (toolServers(body) ?? jsonServers(body) ?? tomlServers(body));
  if (servers === null) {
    if (isConfigText(text))
      return { servers: [], key: null, keys: [], notes: [], text: pasted };
    return readProse(text);
  }
  const around = fenced === undefined ? "" : text.replace(fenced, " ");
  return serversOnly(servers.map((server) => noted(server, around)));
}
