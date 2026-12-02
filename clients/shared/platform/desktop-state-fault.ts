export const DESKTOP_STATE_FAULT_LOG_EVERY = 10;

export type LoggableError = {
  readonly code: string | null;
  readonly name: string | null;
};

const ERROR_CODE = /^E[A-Z0-9_]{1,39}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,59}$/;
const IPC_FAULT =
  /(?:^|Error: )(?:Desktop state|Runner host) fault: ([A-Za-z][A-Za-z0-9]{0,59})(?: \((E[A-Z0-9_]{1,39})\))?$/;

/** Filesystem messages and stacks can contain paths and account hashes. */
export function loggableError(error: unknown): LoggableError {
  const code =
    errnoCode(error) ??
    (error instanceof Error ? errnoCode(error.cause) : null);
  const name =
    error instanceof Error && ERROR_NAME.test(error.name) ? error.name : null;
  return { code, name };
}

function errnoCode(error: unknown): string | null {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    ERROR_CODE.test(error.code)
    ? error.code
    : null;
}

export function readLoggableError(error: unknown): LoggableError {
  const name =
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof error.name === "string" &&
    ERROR_NAME.test(error.name)
      ? error.name
      : null;
  return { code: errnoCode(error), name };
}

export function desktopStateFaultMessage(error: LoggableError): string {
  return `Desktop state fault: ${error.name ?? "UnknownError"}${error.code === null ? "" : ` (${error.code})`}`;
}

/** Also accepts Electron's prefix on a rejected invoke. */
export function parseDesktopStateFault(message: string): LoggableError | null {
  const match = IPC_FAULT.exec(message);
  return match === null
    ? null
    : { code: match[2] ?? null, name: match[1] ?? null };
}

export function runnerHostFaultMessage(error: LoggableError): string {
  return `Runner host fault: ${error.name ?? "UnknownError"}${error.code === null ? "" : ` (${error.code})`}`;
}

export function loggableIpcError(error: unknown): LoggableError {
  return (
    (error instanceof Error ? parseDesktopStateFault(error.message) : null) ??
    loggableError(error)
  );
}

export const loggableDesktopStateIpcError = loggableIpcError;
