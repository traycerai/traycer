import type { AuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { appLogger, type AppLogValue } from "@/lib/logger";

/**
 * Adapt the app logger for the renderer selection kernel. Keeping this here
 * avoids coupling the kernel to provider or bridge internals.
 */
export const selectionAuthorityLog: AuthorityLog = {
  debug: (message, detail) => {
    appLogger.debug(message, loggable(detail));
  },
  warn: (message, detail) => {
    appLogger.warn(message, loggable(detail));
  },
};

/**
 * Keep diagnostic fields the app logger cannot represent directly. JSON
 * preserves object details that String would reduce to [object Object].
 */
function loggable(
  detail: Record<string, unknown>,
): Record<string, AppLogValue> {
  const fields: Record<string, AppLogValue> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      fields[key] = value;
      continue;
    }
    fields[key] = describeLogValue(value);
  }
  return fields;
}

function describeLogValue(value: unknown): string {
  // Name unsupported types such as functions, which JSON would omit. A failed
  // encoding must still yield a diagnostic.
  if (typeof value !== "object") {
    return `[${typeof value}]`;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return "unserializable";
  }
}
