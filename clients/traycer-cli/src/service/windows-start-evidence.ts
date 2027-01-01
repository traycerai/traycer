import type { SpawnAckMarkerState } from "@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error";
import type { SpawnEvidence } from "../host/spawn-evidence";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";

/** Only an actual child counts as a launch. A supervisor can publish
 * starting and even acknowledge its grant before a failed spawn. */
export function windowsLaunchVerdict(
  evidence:
    | SpawnEvidence
    | null
    | {
        kind: "acknowledgement";
        supervisor: number | void;
        hostSpawned: boolean;
      },
): "launched" | "starting" | "failed-to-spawn" | "legacy-ack" | "unknown" {
  if (evidence === null) return "unknown";
  if (evidence.kind === "acknowledgement") {
    const pid = evidence.supervisor;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0)
      return "unknown";
    return evidence.hostSpawned ? "launched" : "legacy-ack";
  }
  if (evidence.kind === "pid-metadata") {
    return evidence.pid !== null &&
      Number.isSafeInteger(evidence.pid) &&
      evidence.pid > 0
      ? "launched"
      : "unknown";
  }
  switch (evidence.marker?.phase) {
    case "failed-to-spawn":
      return "failed-to-spawn";
    case "exited":
    case "crashed":
    case "killed":
      return "launched";
    default:
      return evidence.kind === "starting-marker" ? "starting" : "unknown";
  }
}

export function windowsSpawnFailure(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: "The Windows supervisor could not start the host process.",
    details: { reason: "failed-to-spawn", registrationCommitted: true },
    exitCode: 1,
  });
}

function resultClass(value: string | null): string {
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
  private readonly result: string;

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

  sentryTags(): Record<string, string> {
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
