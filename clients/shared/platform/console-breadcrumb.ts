/**
 * What a console line may carry into a crash report.
 *
 * The app's log keeps an error's whole text on the computer, a host's own
 * words included, because support needs them there. The Sentry SDK records
 * every console line as a breadcrumb and uploads it with the next report, so
 * the same text would leave the computer by itself. This is where it is cut:
 * a breadcrumb keeps what names a failure, and a text's length in its place.
 */

import { isPlainRecord } from "@traycer/protocol/utils/text/sentry-scrub";

/** Starts every line gui-app's logger writes, before its record as JSON. */
export const STRUCTURED_LOG_PREFIX = "[traycer-gui]";

/**
 * A string that reads as one name: an id, a code, a method, a state. Text has
 * spaces, a path has slashes and an address has an `@`.
 */
const NAME_LIKE = /^[A-Za-z0-9_.:-]{1,80}$/;

/** The fields that hold an error's own text, even when it is a single word. */
const ERROR_TEXT_KEYS: ReadonlySet<string> = new Set(["message", "stack"]);

export interface HostErrorLabels {
  readonly code: string;
  readonly method: string;
  readonly requestId: string;
}

/**
 * The labels of an error a host answered a request with (`HostRpcError`), or
 * of its log record, and `null` for any other. Read from the fields, so that
 * the logger and the report filters need no part of the RPC framework.
 */
export function hostErrorLabels(error: unknown): HostErrorLabels | null {
  if (typeof error !== "object" || error === null) return null;
  try {
    if (!("code" in error && "method" in error && "requestId" in error)) {
      return null;
    }
    const { code, method, requestId } = error;
    return typeof code === "string" &&
      typeof method === "string" &&
      typeof requestId === "string"
      ? { code, method, requestId }
      : null;
  } catch {
    // Any console argument is asked, and reading one may throw.
    return null;
  }
}

export interface ConsoleBreadcrumb {
  category?: string | undefined;
  message?: string | undefined;
  data?: { [key: string]: unknown } | undefined;
}

/**
 * `beforeBreadcrumb`, for a console line only: a line of gui-app's logger
 * keeps its label and the names and numbers in its fields, and an `Error` is
 * named without its text. Any other argument is left as it is.
 */
export function reduceConsoleBreadcrumbInPlace(
  breadcrumb: ConsoleBreadcrumb,
): void {
  if (breadcrumb.category !== "console") return;
  const args = breadcrumb.data?.arguments;
  if (!Array.isArray(args)) {
    if (breadcrumb.message !== undefined) {
      breadcrumb.message = reduceLogLine(breadcrumb.message);
    }
    return;
  }
  const reduced: unknown[] = args.map(reduceArgument);
  breadcrumb.data = { ...breadcrumb.data, arguments: reduced };
  // The SDK joined the original arguments into the message.
  breadcrumb.message = reduced.map(textOf).join(" ");
}

function reduceArgument(argument: unknown): unknown {
  if (typeof argument === "string") return reduceLogLine(argument);
  if (argument instanceof Error) return errorNameOf(argument);
  if (Array.isArray(argument)) {
    return argument.map((entry: unknown) =>
      entry instanceof Error ? errorNameOf(entry) : entry,
    );
  }
  return argument;
}

// These run inside the app's own console call, where an object that throws
// when it is read must not become that call's error.
function textOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    return `[${typeof value}]`;
  }
}

function errorNameOf(error: Error): string {
  try {
    const labels = hostErrorLabels(error);
    const host =
      labels === null
        ? ""
        : ` code=${labels.code} method=${labels.method} requestId=${labels.requestId}`;
    return `${error.name}${host} ${lengthOf(String(error.message))}`;
  } catch {
    return "[error]";
  }
}

function reduceLogLine(line: string): string {
  if (!line.startsWith(`${STRUCTURED_LOG_PREFIX} `)) return line;
  const text = line.slice(STRUCTURED_LOG_PREFIX.length + 1);
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return `${STRUCTURED_LOG_PREFIX} ${lengthOf(text)}`;
  }
  if (!isPlainRecord(record)) {
    return `${STRUCTURED_LOG_PREFIX} ${lengthOf(text)}`;
  }
  return `${STRUCTURED_LOG_PREFIX} ${JSON.stringify({
    ...record,
    fields: reduceField("fields", record["fields"]),
  })}`;
}

function reduceField(key: string, value: unknown): unknown {
  if (typeof value === "string") {
    return !ERROR_TEXT_KEYS.has(key) && NAME_LIKE.test(value)
      ? value
      : lengthOf(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => reduceField(key, entry));
  }
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        reduceField(name, entry),
      ]),
    );
  }
  return value;
}

function lengthOf(text: string): string {
  return `<${text.length} chars>`;
}
