/**
 * Resolves the ambient agent/epic identifiers the `traycer agent`
 * subcommands operate under. A Traycer-launched session carries
 * `TRAYCER_AGENT_ID` and `TRAYCER_EPIC_ID` in its environment.
 *
 * `read*` variants return `null` when neither flag nor env supplies a
 * value. `resolve*` variants throw `INVALID_ARGUMENT` instead.
 */

import { cliError, CLI_ERROR_CODES } from "../runner/errors";

function readEnvOrFlag(flag: string | null, envKey: string): string | null {
  const value = flag ?? process.env[envKey] ?? null;
  if (value === null || value.length === 0) return null;
  return value;
}

function requireValue(value: string | null, missingMessage: string): string {
  if (value === null) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: missingMessage,
      details: null,
      exitCode: 1,
    });
  }
  return value;
}

export function readEpicId(flag: string | null): string | null {
  return readEnvOrFlag(flag, "TRAYCER_EPIC_ID");
}

export function readAgentId(flag: string | null): string | null {
  return readEnvOrFlag(flag, "TRAYCER_AGENT_ID");
}

export function resolveEpicId(flag: string | null): string {
  return requireValue(
    readEpicId(flag),
    "traycer: task id required - set TRAYCER_EPIC_ID.",
  );
}

/**
 * The Task or Factory of the shell or Monitor the host started
 * (`TRAYCER_SHELL_EPIC_ID`). A shell carries no agent identity, so a command
 * reading it acts as the person signed in on this computer.
 */
export function readShellEpicId(): string | null {
  return readEnvOrFlag(null, "TRAYCER_SHELL_EPIC_ID");
}

/** The shell or Monitor itself (`TRAYCER_SHELL_ID`): the same one when it starts again. */
export function readShellId(): string | null {
  return readEnvOrFlag(null, "TRAYCER_SHELL_ID");
}

export function resolveShellEpicId(): string {
  return requireValue(
    readShellEpicId(),
    "traycer: task id required - run this in a shell or Monitor that Traycer started (TRAYCER_SHELL_EPIC_ID).",
  );
}

export function resolveSenderAgentId(flag: string | null): string {
  return requireValue(
    readAgentId(flag),
    "traycer: sender agent id required.\nRun it from the agent's Traycer chat.",
  );
}
