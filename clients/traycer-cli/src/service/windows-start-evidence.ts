import type { SpawnAckMarkerState } from "@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";

type TaskResult = "unavailable" | "running" | "zero" | "refused" | "other";
export type WindowsStartTags = {
  readonly windows_start_result: TaskResult;
  readonly windows_start_evidence: SpawnAckMarkerState;
  readonly windows_start_grant: WindowsStartEvidenceTimeout["grant"];
  readonly windows_start_retry: WindowsStartEvidenceTimeout["retry"];
  readonly windows_start_readiness: "unknown" | "unchecked";
};

function resultClass(value: string | null): TaskResult {
  switch (value?.toLowerCase()) {
    case undefined:
      return "unavailable";
    case "267009":
    case "0x41301":
    case "0x00041301":
      return "running";
    case "0":
    case "0x0":
    case "0x00000000":
      return "zero";
    case "-2147020576":
    case "2147946720":
    case "0x800710e0":
      return "refused";
    default:
      return "other";
  }
}

/** Only the poll after an accepted /Run can produce this failure. */
export class WindowsStartEvidenceTimeout extends CliError {
  // The later lease wait can already have observed a marker that the poll missed.
  evidence: SpawnAckMarkerState = "none";
  grant:
    | "absent"
    | "withdrawn"
    | "timed-out"
    | "failed"
    | "unconfirmed"
    | "acknowledged" = "absent";
  retry: "none" | "withheld" | "retried" = "none";
  private readonly result: TaskResult;

  constructor(
    task: string,
    lastRunResult: string | null,
    verifyTimeoutMs: number,
  ) {
    const suffix =
      lastRunResult === null ? "" : ` (Last Run Result: ${lastRunResult})`;
    super({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `schtasks /Run for ${task} accepted the request but no host spawn evidence appeared within ${verifyTimeoutMs}ms${suffix}`,
      details: {
        task,
        lastRunResult,
        verifyTimeoutMs,
        registrationCommitted: true,
      },
      exitCode: 1,
    });
    this.result = resultClass(lastRunResult);
  }

  sentryTags(): WindowsStartTags {
    return {
      windows_start_result: this.result,
      windows_start_evidence: this.evidence,
      windows_start_grant: this.grant,
      windows_start_retry: this.retry,
      windows_start_readiness:
        this.retry === "withheld" ? "unknown" : "unchecked",
    };
  }
}
