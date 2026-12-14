import type { ShutdownClaimIntent } from "@traycer/protocol/host/lifecycle/schemas";
import type { StopServiceOptions, UpdateShutdownOptions } from "../index";
import { isHostBelowCompatibilityFloor } from "../../host/compat-recovery";
import {
  publishedHostProcessGoneAsync,
  readHostPidMetadata,
} from "../../host/pid-metadata";
import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, cliError, type CliError } from "../../runner/errors";
import {
  ReleasedHostShutdownIdentityError,
  requestStrictCooperativeShutdown,
} from "./desktop-agent-shutdown";
import { updateRefused } from "./update-refusal";

/** Keep the shutdown decision with a running host below the compatibility floor. */
export async function releasedHostUpdateShutdown(
  environment: Environment,
): Promise<UpdateShutdownOptions | undefined> {
  const metadata = await readHostPidMetadata(environment);
  if (
    metadata === null ||
    !isHostBelowCompatibilityFloor(metadata.version) ||
    (await publishedHostProcessGoneAsync(metadata))
  ) {
    return undefined;
  }
  if (metadata.processStartIdentity === null) {
    throw new ReleasedHostShutdownIdentityError();
  }
  return {
    shutdownMode: "require-cooperative",
    expectedShutdownHost: {
      pid: metadata.pid,
      startIdentity: metadata.processStartIdentity,
    },
  };
}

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
  if (outcome.kind === "update-refused") throw updateRefused(outcome);
  throw updateShutdownDeferred();
}
