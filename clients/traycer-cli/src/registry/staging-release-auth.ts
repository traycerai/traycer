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
  // A managed machine reads staging releases from the CDN alone, with a grant
  // from authn, and never uses or asks for a GitHub credential. A mode marker
  // that cannot be read confirms neither kind of machine, so it sends none.
  const mode = currentCliAuthMode();
  const managed = mode !== "interactive";
  if (policy === null || mode === "unreadable")
    throw authenticationCliError(managed);
  const parsed = new URL(url);
  if (managed && parsed.origin !== STAGING_CDN_ORIGIN)
    throw authenticationCliError(true);
  try {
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
