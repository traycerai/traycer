import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  createStagingGitHubReleaseAuthPolicy,
  fetchGitHubReleaseAssetWithAuth,
  GitHubReleaseCredentialResolver,
  isAuthenticationRequiredError,
  STAGING_RELEASE_TOKEN_ENV,
} from "@traycer-clients/shared/github-release-auth";
import { config, configuredReleaseRepo } from "../config";
import {
  currentCliAuthMode,
  readManagedHostToken,
} from "../internal/managed-host-auth";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  fetchStagingCdn,
  gitHubStagingCdnGrants,
  managedHostStagingCdnGrants,
  STAGING_CDN_ORIGIN,
} from "@traycer-clients/shared/github-release-auth/staging-cdn";

const policy = createStagingGitHubReleaseAuthPolicy(configuredReleaseRepo());
const resolver = new GitHubReleaseCredentialResolver();

export async function registryFetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (config.environment !== "staging") return fetch(url, init);
  // A managed machine, or one whose mode marker cannot be read, gets its grant
  // from authn, never from a GitHub credential, and is never told to supply one.
  const managed = currentCliAuthMode() !== "interactive";
  if (policy === null) throw authenticationCliError(managed);
  try {
    const parsed = new URL(url);
    if (parsed.origin === STAGING_CDN_ORIGIN) {
      const grants = managed
        ? managedHostStagingCdnGrants(config.authnBaseUrl, readManagedHostToken)
        : gitHubStagingCdnGrants(resolver, policy);
      return await fetchStagingCdn(parsed, init, grants);
    }
    return await fetchGitHubReleaseAssetWithAuth(resolver, policy, url, init);
  } catch (error) {
    if (isAuthenticationRequiredError(error)) {
      throw authenticationCliError(managed);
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
