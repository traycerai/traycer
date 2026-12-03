import type { ShutdownClaimIntent } from "@traycer/protocol/host/lifecycle/schemas";
import type { StopServiceOptions } from "../index";
import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, cliError, type CliError } from "../../runner/errors";
import { requestStrictCooperativeShutdown } from "./desktop-agent-shutdown";

export function updateShutdownDeferred(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: "The host isn't ready to restart. The update is still waiting.",
    details: null,
    exitCode: 1,
  });
}

/** Only an acknowledged exit or a previously exited instance permits start-only recovery. */
export async function requireCooperativeShutdown(
  environment: Environment,
  intent: ShutdownClaimIntent,
  options: StopServiceOptions,
): Promise<"stopped" | "no-host"> {
  const outcome = await requestStrictCooperativeShutdown(
    environment,
    intent,
    options.onHostAddressed ?? null,
    options.onBeforeCooperativeCommit,
    options.expectedShutdownHost,
  );
  if (outcome.kind === "stopped" || outcome.kind === "no-host") {
    return outcome.kind;
  }
  throw updateShutdownDeferred();
}
