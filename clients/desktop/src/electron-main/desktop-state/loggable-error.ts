/**
 * What a desktop-state, draft-image or undelivered-send log line says about a
 * failure: its errno code and error class. A filesystem error's message and
 * stack name the file, and account record files carry the account hash, so
 * neither is logged.
 */
export interface LoggableError {
  readonly code: string | null;
  readonly name: string | null;
}

export function loggableError(error: unknown): LoggableError {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : null;
  return { code, name: error instanceof Error ? error.name : null };
}
