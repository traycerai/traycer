import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { requestCooperativeShutdownReporting } from "./desktop-agent-shutdown";

/** When the host cannot answer, let the caller retain its service fallback. */
export async function tryCooperativeServiceStop(
  environment: Environment,
  operation: "stop" | "restart",
  onHostAddressed: (() => void) | null,
): Promise<boolean> {
  const outcome = await requestCooperativeShutdownReporting(
    environment,
    operation,
    operation === "restart" ? "restart" : "shutdown",
    onHostAddressed,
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
