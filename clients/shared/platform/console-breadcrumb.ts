/**
 * What a console line may carry into a crash report.
 *
 * The app's log keeps an error's whole text on the computer, a host's own
 * words included, because support needs them there. The Sentry SDK records
 * every console line as a breadcrumb and uploads it with the next report, so
 * the same text would leave the computer by itself. This is where it is cut:
 * a breadcrumb keeps what names a failure, and a text's length in its place.
 */

import {
  MAX_SCRUB_DEPTH,
  isPlainRecord,
} from "@traycer/protocol/utils/text/sentry-scrub";
import { hostErrorSummary, lengthOf } from "./host-error-report";

/** Starts every line gui-app's logger writes, before its record as JSON. */
export const STRUCTURED_LOG_PREFIX = "[traycer-gui]";

/**
 * A string that reads as one name: an id, a code, a method, a state. Text has
 * spaces, a path has slashes and an address has an `@`.
 */
const NAME_LIKE = /^[A-Za-z0-9_.:-]{1,80}$/;

/** The fields that hold an error's own text, even when it is a single word. */
const ERROR_TEXT_KEYS: ReadonlySet<string> = new Set(["message", "stack"]);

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
  try {
    return nameErrors(argument, 0);
  } catch {
    return `[${typeof argument}]`;
  }
}

/** The value with every `Error` in its arrays and plain objects named. */
function nameErrors(value: unknown, depth: number): unknown {
  if (value instanceof Error) return errorNameOf(value);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= MAX_SCRUB_DEPTH) return "<depth-limit>";
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => nameErrors(entry, depth + 1));
  }
  // A plain object only: an element or a class instance can be a whole graph.
  if (
    isPlainRecord(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        nameErrors(entry, depth + 1),
      ]),
    );
  }
  return value;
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
    const summary = hostErrorSummary(error) ?? lengthOf(String(error.message));
    return `${error.name} ${summary}`;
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
