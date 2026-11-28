import { ACTIVITY_PROBE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/host-activity-probe";
import { WINDOWS_START_IDENTITY_TIMEOUT_MS } from "@traycer-clients/shared/host-lock/process-identity";
import { WINDOWS_TASKLIST_LIVENESS_TIMEOUT_MS } from "@traycer/protocol/config/process-liveness";

export const WINDOWS_RESTORE_UNCONFIRMED =
  "The service start could not be confirmed. Retry with 'traycer host start'.";
export const WINDOWS_RESTORE_RECEIPT_WRITE_FAILED =
  "E_WINDOWS_RESTORE_RECEIPT_WRITE_FAILED";
export const WINDOWS_RESTORE_RECEIPT_WRITE_WARNING = `Could not record the unconfirmed Windows service start (${WINDOWS_RESTORE_RECEIPT_WRITE_FAILED}).`;

// A longer local manifest or receipt operation indicates a filesystem fault.
export const WINDOWS_FINALIZE_FILE_IO_MS = 30_000;

// A readiness sample sandwiches HTTP between two foreign PID identity checks.
// Either stamp read can use the denied-read fallback after the primary probe.
export const WINDOWS_RESTART_READINESS_SAMPLE_MAX_MS =
  ACTIVITY_PROBE_TIMEOUT_MS +
  2 *
    (WINDOWS_TASKLIST_LIVENESS_TIMEOUT_MS +
      2 * WINDOWS_START_IDENTITY_TIMEOUT_MS);
