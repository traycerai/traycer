import { STRUCTURED_LOG_PREFIX } from "@traycer-clients/shared/platform/console-breadcrumb";
import { hostErrorLabels } from "@traycer-clients/shared/platform/host-error-report";
import { readRunnerHostFailure } from "@traycer-clients/shared/platform/desktop-state-fault";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import {
  DEFAULT_LOG_LEVEL,
  logLevelAllows,
  type LogLevel,
} from "@traycer/protocol/config/log-level";
import { SENSITIVE_KEY_PATTERN } from "@traycer/protocol/utils/text/redaction";

export type AppLogLevel = "debug" | "info" | "warn" | "error";

export type AppLogValue =
  | string
  | number
  | boolean
  | null
  | readonly AppLogValue[]
  | { readonly [key: string]: AppLogValue };

export type AppLogFields = Readonly<Record<string, AppLogValue>>;

const MAX_LOG_STRING_LENGTH = 1_000;
const MAX_LOG_DEPTH = 4;
const MAX_LOG_ARRAY_ITEMS = 20;
const MAX_LOG_OBJECT_KEYS = 40;
const NOT_SCALAR_LOG_VALUE = Symbol("not-scalar-log-value");

// The renderer's threshold, hydrated from the desktop log level over IPC (see
// LogLevelBridge). Defaults to debug in dev for DX, info otherwise; in the
// desktop shell the configured `desktopLogLevel` takes over once it loads.
let appLogLevel: LogLevel = import.meta.env.DEV ? "debug" : DEFAULT_LOG_LEVEL;

export function setAppLogLevel(level: LogLevel): void {
  appLogLevel = level;
}

export const appLogger = {
  debug(message: string, fields: AppLogFields): void {
    emitLog("debug", message, fields);
  },
  info(message: string, fields: AppLogFields): void {
    emitLog("info", message, fields);
  },
  warn(message: string, fields: AppLogFields): void {
    emitLog("warn", message, fields);
  },
  errorWithFields(message: string, fields: AppLogFields): void {
    emitLog("error", message, fields);
  },
  error(message: string, fields: AppLogFields, error: unknown): void {
    emitLog("error", message, {
      ...fields,
      error: describeLogError(error),
    });
  },
  errorSummary(message: string, fields: AppLogFields, error: unknown): void {
    emitLog("error", message, {
      ...fields,
      error: describeLogErrorSummary(error),
    });
  },
};

/** The shared credential-detection leaf plus this app's log-line cap. */
export function redactLogText(value: string): string {
  const redacted = scrubSupportText(value);
  return redacted.length > MAX_LOG_STRING_LENGTH
    ? `${redacted.slice(0, MAX_LOG_STRING_LENGTH)}...<truncated>`
    : redacted;
}

export function sanitizeLogValue(value: unknown, depth: number): AppLogValue {
  const runnerHostFailure = readRunnerHostFailure(value);
  if (runnerHostFailure !== null) return runnerHostFailure.runnerHostFault;
  const scalar = sanitizeScalarLogValue(value);
  if (scalar !== NOT_SCALAR_LOG_VALUE) return scalar;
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
    const sanitized: Record<string, AppLogValue> = {};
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
  return safeLogTextFromUnknown(value);
}

/**
 * An error in full, for the log on this computer. The message can be a host's
 * own words, and support needs them; crash reports record console lines too,
 * and cut the text there: the desktop in
 * `clients/shared/platform/console-breadcrumb.ts`, the phone and the website in
 * `clients/shared/crash-reports/report-egress.ts`. A host's error is logged
 * with its code, method and request id, which is also how they know it as one.
 */
export function describeLogError(error: unknown): AppLogFields {
  const runnerHostFailure = readRunnerHostFailure(error);
  if (runnerHostFailure !== null) return runnerHostFailure.runnerHostFault;
  if (error instanceof Error) {
    return {
      name: scrubSupportText(error.name),
      message: redactLogText(error.message),
      stack:
        typeof error.stack === "string" ? redactLogText(error.stack) : null,
      ...hostErrorLabels(error),
    };
  }
  return {
    name: typeof error,
    message: safeLogTextFromUnknown(error),
    stack: null,
  };
}

export function describeLogErrorSummary(error: unknown): AppLogFields {
  const runnerHostFailure = readRunnerHostFailure(error);
  if (runnerHostFailure !== null) return runnerHostFailure.runnerHostFault;
  if (error instanceof Error) {
    return {
      name: scrubSupportText(error.name),
      messageLength: error.message.length,
      stack: null,
    };
  }
  return {
    name: typeof error,
    messageLength: String(error).length,
    stack: null,
  };
}

/** Whether the renderer actually wrote the sample a later message refers to. */
export function tryLogInfo(message: string, fields: AppLogFields): boolean {
  return emitLog("info", message, fields);
}

function emitLog(
  level: AppLogLevel,
  message: string,
  fields: AppLogFields,
): boolean {
  if (!logLevelAllows(appLogLevel, level)) return false;
  const payload = {
    source: "gui-app",
    level,
    message: redactLogText(message),
    fields: sanitizeLogValue(fields, 0),
  };
  const line = `${STRUCTURED_LOG_PREFIX} ${JSON.stringify(payload)}`;
  if (level === "error") {
    console.error(line);
    return true;
  }
  // Desktop production forwards renderer warning/error console messages only.
  // The structured payload preserves the logical level; desktop remaps it back
  // to info/warn/error when writing traycer-desktop.log.
  console.warn(line);
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeScalarLogValue(
  value: unknown,
): AppLogValue | typeof NOT_SCALAR_LOG_VALUE {
  if (value === null) return null;
  if (typeof value === "string") return redactLogText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "undefined") return "<undefined>";
  if (typeof value === "function") return "<function>";
  if (typeof value === "symbol") return value.description ?? "<symbol>";
  return NOT_SCALAR_LOG_VALUE;
}

function safeLogTextFromUnknown(value: unknown): string {
  if (typeof value === "string") return redactLogText(value);
  if (typeof value === "symbol") {
    return redactLogText(value.description ?? "<symbol>");
  }
  if (typeof value === "function") return "<function>";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "undefined") return "<undefined>";
  if (typeof value === "object") return Object.prototype.toString.call(value);
  return "<unknown>";
}
