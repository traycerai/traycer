import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  STAGING_RELEASE_TOKEN_ENV,
} from "@traycer-clients/shared/github-release-auth";
import {
  createReleaseFetch,
  ReleaseAuthRequiredError,
  type ReleaseFetch,
} from "@traycer-clients/shared/github-release-auth/release-fetch";
import { config, configuredReleaseRepo } from "../config";
import {
  currentCliAuthMode,
  readManagedHostToken,
} from "../internal/managed-host-auth";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

let built: {
  readonly environment: string;
  readonly fetch: ReleaseFetch;
} | null = null;

/**
 * Each request follows the environment `config` holds when it is made. A
 * shipped build never changes it, so this builds once and keeps one GitHub
 * credential lease for the process.
 */
function releaseFetch(): ReleaseFetch {
  const { environment } = config;
  if (built === null || built.environment !== environment) {
    built = {
      environment,
      fetch: createReleaseFetch({
        environment,
        releaseRepo: configuredReleaseRepo(),
        authnBaseUrl: config.authnBaseUrl,
        readAuthMode: currentCliAuthMode,
        readManagedHostToken,
      }),
    };
  }
  return built.fetch;
}

export async function registryFetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await releaseFetch()(url, init);
  } catch (error) {
    if (error instanceof ReleaseAuthRequiredError) {
      throw authenticationCliError(error.managed);
    }
    throw error;
  }
}

function authenticationCliError(managed: boolean): Error {
  return cliError({
    code: CLI_ERROR_CODES.RELEASE_AUTHENTICATION_REQUIRED,
    message: managed
      ? "Could not get this machine access to Traycer Staging releases. Try again."
      : `${AUTHENTICATION_REQUIRED_MESSAGE} Set ${STAGING_RELEASE_TOKEN_ENV} or sign in with GitHub CLI (gh auth login).`,
    details: {
      environment: config.environment,
      releaseRepo: configuredReleaseRepo(),
    },
    exitCode: 1,
  });
}
