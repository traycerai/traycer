import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  STAGING_RELEASE_TOKEN_ENV,
} from "@traycer-clients/shared/github-release-auth";
import {
  createReleaseFetch,
  ReleaseAuthRequiredError,
} from "@traycer-clients/shared/github-release-auth/release-fetch";
import { config, configuredReleaseRepo } from "../config";
import {
  currentCliAuthMode,
  readManagedHostToken,
} from "../internal/managed-host-auth";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

const stagingFetch = createReleaseFetch({
  environment: "staging",
  releaseRepo: configuredReleaseRepo(),
  authnBaseUrl: config.authnBaseUrl,
  readAuthMode: currentCliAuthMode,
  readManagedHostToken,
  refuseAbortedManagedGrant: true,
});

export async function registryFetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (config.environment !== "staging") return fetch(url, init);
  try {
    return await stagingFetch(url, init);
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
