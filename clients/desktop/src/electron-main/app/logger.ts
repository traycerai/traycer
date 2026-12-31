import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import log from "electron-log";
import { app } from "electron";
import { basename, join } from "node:path";
import { isDevBuild } from "../../config";
import {
  applyDesktopLogLevel,
  readDesktopLogLevelSync,
} from "./desktop-log-level";
import { SENSITIVE_KEY_PATTERN } from "@traycer/protocol/utils/text/redaction";

export type SafeLogValue =
  | string
  | number
  | boolean
  | null
  | readonly SafeLogValue[]
  | { readonly [key: string]: SafeLogValue };

export type SafeLogFields = Readonly<Record<string, SafeLogValue>>;

const MAX_LOG_STRING_LENGTH = 1_000;
const MAX_CRASH_COMPONENT_STACK_LENGTH = 32_000;
const MAX_LOG_DEPTH = 4;
const MAX_LOG_ARRAY_ITEMS = 20;
const MAX_LOG_OBJECT_KEYS = 40;

export function isDebugEnabled(): boolean {
  return (
    log.transports.file.level === "debug" ||
    log.transports.file.level === "silly" ||
    log.transports.console.level === "debug" ||
    log.transports.console.level === "silly"
  );
}

/**
 * Configures `electron-log` so the desktop shell, the renderer, and any
 * spawned host-lifecycle diagnostics flow through a single sink.
 *
 * The host itself writes to `~/.traycer/host/host.log` in production and
 * `~/.traycer/host/dev/host.log` in dev - see `host-paths.ts`. Our own
 * main-process log is kept separate at
 * `userData/traycer-desktop.log` so the two are easy to differentiate in
 * support bundles.
 */
export function initLogger(): void {
  const logPath = resolveDesktopLogPath();
  log.transports.file.resolvePathFn = () => logPath;
  // The file transport — which persists both our own logs and the renderer's
  // forwarded console logs — follows the configured desktop level (default
  // info), so Settings → log level controls what lands in traycer-desktop.log.
  applyDesktopLogLevel(readDesktopLogLevelSync());
  // Console transport is noisy by design (every IPC + lifecycle log).
  // Shipped builds get the same `info` level the file transport does so
  // electron-log's stdout/stderr capture doesn't leak debug payloads to a
  // user's system console; the dev slot keeps `debug`.
  log.transports.console.level = isDevBuild ? "debug" : "info";
  installSanitizingHook();
  log.info("[desktop] logger initialised", { file: basename(logPath) });
}

/**
 * Stops printing to an output whose reader has gone, such as a closed terminal
 * or a launcher that ended. Every line written there fails with an `error` event
 * on the stream. Unheard, that is an uncaught exception, and logging it prints
 * the next line to the same dead output, without end. `traycer-desktop.log`
 * still gets every line.
 */
export function stopPrintingToClosedOutputs(): void {
  const closed = new Set<NodeJS.WriteStream>();
  const { stdout, stderr } = process;
  for (const output of [stdout, stderr]) {
    output.on("error", (error: Error) => {
      if (closed.has(output)) return;
      closed.add(output);
      log.warn("[desktop] output closed - no longer printing to it", {
        output: output === stderr ? "stderr" : "stdout",
        error: describeLogError(error),
      });
    });
  }
  const { console: transport } = log.transports;
  const print = transport.writeFn;
  transport.writeFn = (options) => {
    const { level } = options.message;
    const output = level === "error" || level === "warn" ? stderr : stdout;
    if (!closed.has(output)) print(options);
  };
}

/**
 * Runs {@link sanitizeLogValue} over every structured argument of every log
 * call, in one place, before any transport sees it.
 *
 * Redaction used to be per-call-site opt-in, which is the wrong shape for a
 * guarantee: it holds only where someone remembered, and a log line that
 * carries a token is written by the site that did NOT remember. A hook is
 * the only version of this that a new call site inherits.
 *
 * Strings go through the shared leaf's `scrubSupportText` and NOT the
 * capped {@link redactLogText}: a template-literal log line is the most common leak
 * shape there is (`log.info(\`… ${cookieHeader}\`)`), so leaving strings alone
 * would exempt exactly the argument that leaks most - while truncating the
 * developer's own message would rewrite what the log says. Objects, arrays
 * and `Error`s take the structured path, which does cap.
 *
 * Idempotent, so a site that still sanitizes on its own is unaffected: a
 * value already rendered `<redacted>` re-renders to itself.
 */
function installSanitizingHook(): void {
  log.hooks.push((message) => {
    message.data = message.data.map(sanitizeLogArgument);
    return message;
  });
}

const LOG_CONTINUATION_INDENT = "  ";

/**
 * Indent every line after the first of a string argument. electron-log writes
 * a string as itself, so a line break followed by `[<timestamp>] [info]` would
 * be a forged entry header in `traycer-desktop.log` - and the support scrubber
 * (`scrubLogTail`) drops DEBUG entries by header, so a forged non-DEBUG header
 * inside a DEBUG message would carry the rest of that message off the machine.
 * Indented, no continuation line starts at column 0, so none can be a header.
 * Objects and Errors need nothing: electron-log renders them with
 * `util.inspect`, which escapes the line breaks inside their strings.
 */
function renderLogString(value: string): string {
  return /[\r\n]/.test(value)
    ? value.replace(/\r\n|\r|\n/g, `\n${LOG_CONTINUATION_INDENT}`)
    : value;
}

function sanitizeLogArgument(value: unknown): unknown {
  if (typeof value === "string")
    return renderLogString(scrubSupportText(value));
  if (value === null || typeof value !== "object") return value;
  return sanitizeLogValue(value, 0);
}

export function resolveDesktopLogPath(): string {
  return join(app.getPath("userData"), "traycer-desktop.log");
}

/**
 * The shared path and credential scrubber plus the single-log-line length cap.
 * The cap is a log-line policy and lives here, not in the leaf: folding it in
 * is what made the previous copy of this function unusable anywhere else.
 */
export function redactLogText(value: string): string {
  return redactLogTextWithLimit(value, MAX_LOG_STRING_LENGTH);
}

export function redactCrashComponentStack(value: string): string {
  return redactLogTextWithLimit(value, MAX_CRASH_COMPONENT_STACK_LENGTH);
}

function redactLogTextWithLimit(value: string, maxLength: number): string {
  const redacted = scrubSupportText(value);
  return redacted.length > maxLength
    ? `${redacted.slice(0, maxLength)}...<truncated>`
    : redacted;
}

export function sanitizeLogFields(
  fields: Record<string, unknown>,
): SafeLogFields {
  return sanitizeLogRecord(fields, 0);
}

export function sanitizeLogValue(value: unknown, depth: number): SafeLogValue {
  if (value === null) return null;
  if (typeof value === "string") return redactLogText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_LOG_DEPTH) return "<max-depth>";
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_LOG_ARRAY_ITEMS)
      .map((entry) => sanitizeLogValue(entry, depth + 1));
  }
  if (value instanceof Error) {
    return describeLogError(value);
  }
  if (isRecord(value)) {
    return sanitizeLogRecord(value, depth);
  }
  if (typeof value === "undefined") return "<undefined>";
  return redactLogText(String(value));
}

export function describeLogError(error: unknown): SafeLogFields {
  if (error instanceof Error) {
    if ("path" in error || "dest" in error) return loggableError(error);
    return {
      name: scrubSupportText(error.name),
      message: redactLogText(error.message),
      stack:
        typeof error.stack === "string" ? redactLogText(error.stack) : null,
    };
  }
  return {
    name: typeof error,
    message: redactLogText(String(error)),
    stack: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeLogRecord(
  value: Record<string, unknown>,
  depth: number,
): Record<string, SafeLogValue> {
  const sanitized: Record<string, SafeLogValue> = {};
  for (const [key, entry] of Object.entries(value).slice(
    0,
    MAX_LOG_OBJECT_KEYS,
  )) {
    sanitized[scrubSupportText(key)] = SENSITIVE_KEY_PATTERN.test(key)
      ? "<redacted>"
      : sanitizeLogValue(entry, depth + 1);
  }
  return sanitized;
}

export { log };
