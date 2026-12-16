import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxCancelWakeRequestSchema,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_ID_PATTERN,
  cancelSandboxWakeViaHttp,
  sandboxCapacityWait,
  sandboxCancellationOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { config } from "../config";
import { resolveHostAuth } from "../internal/host-auth";
import { signedOutCliError } from "../internal/host-door-words";
import { cliIapProxyToken } from "../internal/iap-proxy-token";
import {
  checkedTaskBearer,
  readTaskCloud,
  signInChanged,
} from "../internal/task-placement";
import {
  canCancelSandboxWake,
  cancelWakeInstruction,
  isUnauthorized401,
  readTaskSandboxes,
} from "../internal/task-sandbox";
import { CLI_ERROR_CODES, cliError, type CliErrorCode } from "../runner/errors";
import type { CommandFn } from "../runner/runner";

function failure(code: CliErrorCode, message: string) {
  return cliError({
    code,
    message: `traycer: ${message}`,
    details: null,
    exitCode: 1,
  });
}

async function sandboxCloud() {
  if (!canCancelSandboxWake()) {
    throw failure(
      CLI_ERROR_CODES.INVALID_ARGUMENT,
      "run this command in your own shell outside an agent session.",
    );
  }
  const auth = await resolveHostAuth("required");
  if (auth === null) throw signedOutCliError();
  return readTaskCloud(auth);
}

export const listSandboxWaitsCommand: CommandFn = async () => {
  const rows = await readTaskSandboxes(await sandboxCloud(), null);
  if (rows === undefined)
    throw failure(
      CLI_ERROR_CODES.AUTH_NETWORK,
      "couldn't read the sandbox list. Try again.",
    );
  const waits = rows.flatMap((row) => {
    const wait = sandboxCapacityWait(row);
    return wait !== null && SANDBOX_ID_PATTERN.test(row.id)
      ? [
          {
            sandboxId: row.id,
            operationId: wait.operationId,
            since: wait.since,
          },
        ]
      : [];
  });
  return {
    data: { waits },
    human:
      waits.length === 0
        ? "No sandbox is waiting for capacity."
        : waits
            .map(
              ({ sandboxId, operationId }) =>
                `${sandboxId} · Waiting for capacity\n  ${cancelWakeInstruction(sandboxId, operationId)}`,
            )
            .join("\n"),
    exitCode: 0,
  };
};

export function cancelSandboxWakeCommand(
  sandboxId: string,
  operationId: string,
): CommandFn {
  return async () => {
    if (
      !SANDBOX_ID_PATTERN.test(sandboxId) ||
      !sandboxCancelWakeRequestSchema.safeParse({ operationId }).success
    ) {
      throw failure(
        CLI_ERROR_CODES.INVALID_ARGUMENT,
        "use the sandbox and operation IDs from `traycer sandbox waits`.",
      );
    }
    const cloud = await sandboxCloud();
    const proxy = await cliIapProxyToken();
    // Send exactly what the person selected, even on replay. Looking up the
    // latest wait here could cancel a different request.
    const result = await cloud.sendTask({
      signal: null,
      bearer: null,
      send: (token) =>
        cancelSandboxWakeViaHttp(
          config.serverBaseUrl,
          token,
          proxy,
          sandboxId,
          operationId,
          null,
        ),
      isUnauthorized: isUnauthorized401,
    });
    if (result.kind === "unauthorized") throw signInChanged();
    await checkedTaskBearer(cloud);
    const cancelled = () => ({
      data: { sandboxId, operationId, outcome: "cancelled" },
      human: `Cancelled the capacity wait for ${sandboxId}.`,
      exitCode: 0,
    });
    if (result.kind === "ok") return cancelled();
    if (result.kind === "refused") {
      if (result.status === 404)
        throw failure(
          CLI_ERROR_CODES.NOT_FOUND,
          `sandbox ${sandboxId} is unavailable.`,
        );
      if (
        result.status === 409 &&
        result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT
      ) {
        const rows = await readTaskSandboxes(cloud, null);
        const current = rows?.find((row) => row.id === sandboxId);
        if (rows === undefined)
          throw failure(
            CLI_ERROR_CODES.AUTH_NETWORK,
            "couldn't read the sandbox list. Please try again with `traycer sandbox waits`.",
          );
        if (current === undefined)
          throw failure(
            CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
            "the sandbox isn't listed. Couldn't confirm cancellation.",
          );
        const outcome = sandboxCancellationOutcome(current, operationId);
        if (outcome === "cancelled") return cancelled();
        if (outcome === "unknown")
          throw failure(
            CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
            "couldn't confirm whether the wait was cancelled. Check `traycer sandbox waits`.",
          );
        const messages = {
          queued: "The sandbox is still waiting for capacity.",
          claimed: "The wake has already started. It was too late to cancel.",
          awake: "The sandbox is already awake. It was too late to cancel.",
          replaced:
            sandboxCapacityWait(current) !== null
              ? "A different wake is waiting for capacity."
              : `Another wake replaced that wait. The sandbox is ${current.state}.`,
        };
        throw failure(CLI_ERROR_CODES.HOST_BUSY, messages[outcome]);
      }
    }
    throw failure(
      CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      "couldn't confirm cancellation. Check `traycer sandbox waits` or repeat the same cancel command.",
    );
  };
}
