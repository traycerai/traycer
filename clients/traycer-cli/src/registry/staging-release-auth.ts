import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  createStagingGitHubReleaseAuthPolicy,
  fetchGitHubReleaseAssetWithAuth,
  GitHubReleaseCredentialResolver,
  isAuthenticationRequiredError,
  STAGING_RELEASE_TOKEN_ENV,
} from "@traycer-clients/shared/github-release-auth";
import { config, configuredReleaseRepo } from "../config";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  fetchStagingCdn,
  STAGING_CDN_ORIGIN,
} from "@traycer-clients/shared/github-release-auth/staging-cdn";

const policy = createStagingGitHubReleaseAuthPolicy(configuredReleaseRepo());
const resolver = new GitHubReleaseCredentialResolver();

export async function registryFetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (config.environment !== "staging") return fetch(url, init);
  if (policy === null) throw authenticationCliError();
  try {
    const parsed = new URL(url);
    if (parsed.origin === STAGING_CDN_ORIGIN)
      return await fetchStagingCdn(parsed, init, resolver, policy);
    return await fetchGitHubReleaseAssetWithAuth(resolver, policy, url, init);
  } catch (error) {
    if (isAuthenticationRequiredError(error)) {
      throw authenticationCliError();
    }
    throw error;
  }
}

function authenticationCliError(): Error {
  return cliError({
    code: CLI_ERROR_CODES.RELEASE_AUTHENTICATION_REQUIRED,
    message: `${AUTHENTICATION_REQUIRED_MESSAGE} Set ${STAGING_RELEASE_TOKEN_ENV} or sign in with GitHub CLI (gh auth login).`,
    details: {
      environment: config.environment,
      releaseRepo: configuredReleaseRepo(),
    },
    exitCode: 1,
  });
}
