import { appLogger } from "@/lib/logger";

/** Where a Start-page sandbox Send was refused, held or given back. */
export type LandingSendStop =
  | "hand-refused"
  | "consume-vetoed"
  | "issue-not-current"
  | "remove-source-refused"
  | "confirm-refused"
  | "recover-unissued-refused"
  | "place-task-refused"
  | "report-held"
  | "launch-gate"
  | "create-refused"
  | "create-rejected"
  | "create-lookup"
  | "settle-skipped"
  | "attach-refused"
  | "create-issue-not-current"
  | "left-send"
  | "finish-recorded-held"
  | "finish-unissued-held"
  | "prepare-unissued-held"
  | "record-unissued-held"
  | "epic-access-lost"
  | "driver-proof-null"
  | "dispatch-not-current"
  | "boundary-held";

/** Enum strings, booleans, check numbers and the pending id: never an account, host, token or message text. */
export type LandingSendStopFields = Readonly<
  Record<string, string | number | boolean | null>
>;

/**
 * One warn line where a Start-page sandbox Send stops short: refused, held,
 * or given back. Each stop is otherwise silent, and the line names which
 * check failed.
 */
export function logLandingSendStop(
  stop: LandingSendStop,
  fields: LandingSendStopFields,
): void {
  appLogger.warn(`[landing-send] ${stop}`, fields);
}
