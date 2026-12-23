import { ReleaseVerifyError } from "@traycer-clients/shared/release-verify/errors";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

// A shared release check's refusal becomes the CliError the CLI has always
// thrown for it: the same code, message and details, exit 1. Anything else is
// returned as it is.
export function toCliError(error: unknown): unknown {
  if (!(error instanceof ReleaseVerifyError)) return error;
  return cliError({
    code: CLI_ERROR_CODES[error.code],
    message: error.message,
    details: error.details,
    exitCode: 1,
  });
}
