import { CLI_ERROR_CODES, cliError, type CliError } from "../../runner/errors";
import type { UpdateRefusedOutcome } from "./desktop-agent-shutdown";

export function updateRefused(refused: UpdateRefusedOutcome): CliError {
  return refused.denied === "update-unverified"
    ? cliError({
        code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
        message:
          "The update wasn't installed: its signature could not be verified.",
        details: null,
        exitCode: 1,
      })
    : cliError({
        code: CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED,
        message:
          "The update wasn't installed: its signature could not be checked now. Try again later.",
        details: null,
        exitCode: 1,
      });
}
