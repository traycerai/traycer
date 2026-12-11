import { redactSensitiveText, SENSITIVE_KEY_PATTERN } from "./redaction";

/**
 * The support-specific scrubber (ticket 09 / tech-plan T6): applied at
 * serialization to every private string, log tail, local diagnostic bundle,
 * and derived title before any of it can leave the machine (Sentry, the
 * local diagnostic bundle file, or the public GitHub draft).
 *
 * It lives in the protocol package because two senders use it: the desktop's
 * "Report an issue" and the host's agent-feedback diagnostics. Both ship the
 * same kind of text to the same kind of place, so they must scrub it the
 * same way.
 *
 * Deliberately does NOT reuse `logger.ts`'s `redactLogText`: that helper caps
 * output at 1,000 chars, which would silently truncate exactly the 500-line /
 * 512 KB log tails and multi-KB stack traces this scrubber exists to protect.
 * It reuses the same detection leaf
 * (`@traycer/protocol/utils/text/redaction`) so detection never drifts
 * between the two call sites, then adds a pass `redactLogText` has never had: absolute-path pseudonymization.
 * `host.log` is written with zero redaction at source
 * (`traycer-host/src/bootstrap/host-logger.ts`), so this module is its only
 * line of defense, and paths - workspace directories, usernames, install
 * locations - are the dominant leak vector in that file and in stack traces.
 */

// Bracketed and parenthesized qualifiers and embedded apostrophes can
// belong to a pathname. Unmatched stack-frame punctuation still delimits it.
const PATH_CHAR = String.raw`[^\s\/\\"'` + "`" + String.raw`<>|()[\]{},;]`;
const PATH_WORD = String.raw`(?:${PATH_CHAR}|(?<=\w)'(?=\w)|\([^()\r\n\\/]+\)|\[[^\[\]\r\n\\/]+\])+`;
const WORD_SEPARATOR = String.raw`(?:[ \t]+|,[ \t]*|;(?=\S))`;
const PATH_SEGMENT = String.raw`${PATH_WORD}(?:${WORD_SEPARATOR}${PATH_WORD})*`;
// A semicolon followed by spaces can also occur inside a directory name.
const PATH_DIRECTORY = String.raw`${PATH_SEGMENT}(?:;[ \t]+${PATH_SEGMENT})*`;
const FILE_WORD = String.raw`(?=${PATH_WORD}\.[A-Za-z0-9]{1,16}\b)${PATH_WORD}`;
// Prefer a filename ending in a later word over a dotted word within it.
const PATH_END = String.raw`(?:(?:${PATH_WORD}${WORD_SEPARATOR})*${FILE_WORD}|${PATH_SEGMENT})`;
const POSIX_START = String.raw`(?:file:\/\/(?:[^\/\s]+)?\/+|~\/+|(?<!:)\/{2,}|\/(?!\/))`;
const WINDOWS_START = String.raw`(?:[A-Za-z]:[\\/]+|\\{2,})`;
const POSIX_BODY = String.raw`(?:${PATH_DIRECTORY}\/)*${PATH_END}`;
const WINDOWS_BODY = String.raw`(?:${PATH_DIRECTORY}[\\/]+)*${PATH_END}`;

const ABSOLUTE_PATH = new RegExp(
  String.raw`(?<![\w./\\@%+-])(?:${POSIX_START}${POSIX_BODY}|${WINDOWS_START}(?:${WINDOWS_BODY})?)`,
  "g",
);

const STANDALONE_PATH = new RegExp(
  String.raw`^(?:${POSIX_START}|${WINDOWS_START})`,
);

// Quoted paths can contain spaces in the last component as well. A quote
// must enclose a path at the start of its value.
const QUOTED_PATH = new RegExp(
  String.raw`(["'` +
    "`" +
    String.raw`])((?:${POSIX_START}|${WINDOWS_START})(?:(?!\1(?=$|[\s,.:;)>}\]]))[^\r\n])+)\1`,
  "g",
);

// A route in an HTTP request line is distinguishable from a local path.
const HTTP_REQUEST_ROUTE =
  /\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) \/api\/[^\s]+ (?=\d{3}\b)/g;

/**
 * Scrubs one line of free text: token/secret/bearer/api-key redaction (same
 * patterns as `redactLogText`), then absolute-path pseudonymization. No
 * length cap - callers enforce their own field bounds AFTER calling this,
 * never before, so a byte/char budget always measures the scrubbed text that
 * will actually ship (see `support.ts`'s log-tail capture and
 * `support-public-draft.ts`'s URL budget).
 */
export function scrubSupportText(text: string): string {
  const pathPseudonyms = new Map<string, string>();
  return scrubSupportTextWithPseudonyms(text, pathPseudonyms);
}

/** Scrub prose that can start with a pathname followed by an explanation. */
export function scrubSupportMessage(text: string): string {
  const paths = new Map<string, string>();
  return text
    .split("\n")
    .map((line) => scrubLine(line, paths, false))
    .join("\n");
}

/**
 * The header every log entry starts with, in both logs a report attaches:
 * `host.log` writes `[YYYY-MM-DD HH:MM:SS.mmm] [LEVEL] ` (traycer-host's
 * `host-logger.ts`), and electron-log's default file format writes the same
 * shape with a lowercase level. The host's writer guarantees no payload line
 * starts with this header, so it is the only entry boundary there is.
 */
const LOG_ENTRY_HEADER =
  /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] \[([A-Za-z]+)\]/;

/**
 * Scrubs a log tail for egress: drops every DEBUG entry, then applies
 * {@link scrubSupportText} to what is left.
 *
 * DEBUG is the one level allowed to carry account and user identifiers, so
 * no DEBUG entry leaves the machine. An entry is its header line plus every
 * line after it up to the next header (an indented stack, or raw output
 * written between entries), and the whole entry is dropped with its header.
 * Lines before the first header belong to an entry whose header the tail cut
 * off, so they are dropped too: their level is unknown and might be DEBUG.
 *
 * No length cap, for the same reason as `scrubSupportText`: the caller caps
 * the result, so the budget measures what ships.
 */
export function scrubLogTail(text: string): string {
  const kept: string[] = [];
  let keepEntry = false;
  for (const line of text.split("\n")) {
    const header = LOG_ENTRY_HEADER.exec(line);
    if (header !== null) {
      keepEntry = header[1]?.toLowerCase() !== "debug";
    }
    if (keepEntry) kept.push(line);
  }
  return scrubSupportText(kept.join("\n"));
}

function scrubSupportTextWithPseudonyms(
  text: string,
  pathPseudonyms: Map<string, string>,
): string {
  // Split-map-join per line rather than one global replace over the whole
  // blob: the ticket calls this out explicitly ("applied line-wise") because
  // a multi-hundred-KB log tail is exactly the input `redactLogText`'s
  // whole-string cap was breaking on, and per-line application keeps the
  // regexes working against bounded input regardless of overall tail size.
  return text
    .split("\n")
    .map((line) => scrubLine(line, pathPseudonyms, true))
    .join("\n");
}

function scrubLine(
  line: string,
  pathPseudonyms: Map<string, string>,
  allowCompletePath: boolean,
): string {
  return pseudonymizeAbsolutePaths(
    redactSensitiveText(line),
    pathPseudonyms,
    allowCompletePath,
  );
}

/**
 * Replaces every absolute path with an opaque `<path-N>` pseudonym, stable
 * per unique path within one `scrubSupportText` call (the same file
 * appearing in two stack frames collapses to the same token, which keeps
 * "same file in both frames" legible to a maintainer without the path text
 * itself ever surviving). Never keeps the basename: a workspace path's most
 * sensitive segment is routinely the project/client directory name, not just
 * the leading username, so partial retention does not make this safe.
 */
function pseudonymizeAbsolutePaths(
  text: string,
  pathPseudonyms: Map<string, string>,
  allowCompletePath: boolean,
): string {
  const replace = (match: string): string => {
    const existing = pathPseudonyms.get(match);
    if (existing !== undefined) return existing;
    const pseudonym = `<path-${pathPseudonyms.size + 1}>`;
    pathPseudonyms.set(match, pseudonym);
    return pseudonym;
  };
  // A complete path field has no surrounding prose to disambiguate. In
  // free text an unquoted, extensionless name can be ambiguous, so scrub
  // the whole segment up to the next delimiter rather than keep its tail.
  const trimmed = text.trim();
  if (allowCompletePath && STANDALONE_PATH.test(trimmed))
    return text.replace(trimmed, replace(trimmed));

  const scrubPaths = (line: string): string =>
    line
      .replace(
        QUOTED_PATH,
        (_match: string, quote: string, path: string) =>
          `${quote}${replace(path)}${quote}`,
      )
      .replace(ABSOLUTE_PATH, replace);

  let start = 0;
  let result = "";
  for (const route of text.matchAll(HTTP_REQUEST_ROUTE)) {
    result += scrubPaths(text.slice(start, route.index)) + route[0];
    start = route.index + route[0].length;
  }
  return result + scrubPaths(text.slice(start));
}

const MAX_DEEP_SCRUB_DEPTH = 6;
const MAX_DEEP_SCRUB_ARRAY_ITEMS = 200;
const MAX_DEEP_SCRUB_OBJECT_KEYS = 100;

/**
 * Recursively scrubs every string value in an arbitrary JSON-like structure -
 * the mechanism behind "every private string and context", not just the flat
 * log-tail text `scrubSupportText` handles alone. Used on the Sentry
 * `contexts` record and the local diagnostic bundle, both of which nest
 * error causes, layer0 records, and process metrics several levels deep.
 *
 * Structural bounds (depth/array/key count) guard against a pathological
 * input, not against a legitimate one - every type this runs over
 * (`SupportPrivateDiagnosticsCause`, layer0 snapshots, process metrics) is
 * flat and small by contract, so these limits are a backstop, never a
 * expected-to-trigger truncation. This is deliberately unlike
 * `sanitizeLogValue`: there is no per-string length cap here, ever - a
 * `deepScrubSupportValue` string leaf can be arbitrarily long (a full stack
 * trace) and stays whole.
 */
export function deepScrubSupportValue<T>(value: T): T {
  return scrubValueAtDepth(value, 0, new Map<string, string>()) as T;
}

function scrubValueAtDepth(
  value: unknown,
  depth: number,
  pathPseudonyms: Map<string, string>,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return scrubSupportTextWithPseudonyms(value, pathPseudonyms);
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  // Fail closed at the structural bound. Returning a container here would
  // expose every unsanitized string nested below it.
  if (depth >= MAX_DEEP_SCRUB_DEPTH) return "<depth-limit>";
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_DEEP_SCRUB_ARRAY_ITEMS)
      .map((entry) => scrubValueAtDepth(entry, depth + 1, pathPseudonyms));
  }
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, MAX_DEEP_SCRUB_OBJECT_KEYS)
        .map(([key, entry]) => [
          scrubSupportTextWithPseudonyms(key, pathPseudonyms),
          SENSITIVE_KEY_PATTERN.test(key)
            ? "<redacted>"
            : scrubValueAtDepth(entry, depth + 1, pathPseudonyms),
        ]),
    );
  }
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
