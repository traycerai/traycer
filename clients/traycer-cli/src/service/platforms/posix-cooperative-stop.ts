import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import {
  requestCooperativeShutdownReporting,
  requestCooperativeShutdownReportingWithCause,
} from "./desktop-agent-shutdown";

/** When the host cannot answer, let the caller retain its service fallback. */
export function tryCooperativeServiceStop(
  environment: Environment,
  operation: "stop" | "restart",
  onHostAddressed: (() => void) | null,
): Promise<boolean> {
  return tryCooperativeServiceStopWithCause(
    environment,
    operation,
    onHostAddressed,
    undefined,
  );
}

export async function tryCooperativeServiceStopWithCause(
  environment: Environment,
  operation: "stop" | "restart",
  onHostAddressed: (() => void) | null,
  restartCause: "update" | undefined,
): Promise<boolean> {
  const intent =
    restartCause === "update" || operation === "restart"
      ? "restart"
      : "shutdown";
  const outcome =
    restartCause === undefined
      ? await requestCooperativeShutdownReporting(
          environment,
          operation,
          intent,
          onHostAddressed,
        )
      : await requestCooperativeShutdownReportingWithCause(
          environment,
          operation,
          intent,
          onHostAddressed,
          restartCause,
        );
  if (outcome.kind === "busy") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message:
        "The host has work in progress. Retry once it finishes, or use --force to stop it anyway.",
      details: null,
      exitCode: 1,
    });
  }
  return outcome.kind === "stopped";
}
