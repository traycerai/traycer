import { ReleaseVerifyError } from "@traycer-clients/shared/release-verify/errors";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

// Map release refusals to CliError with exit 1. Preserve other errors.
export function toCliError(error: unknown): unknown {
  if (!(error instanceof ReleaseVerifyError)) return error;
  return cliError({
    code: CLI_ERROR_CODES[error.code],
    message: error.message,
    details: error.details,
    exitCode: 1,
  });
}
