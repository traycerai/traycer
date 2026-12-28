import type { CliAuthMode } from "@traycer/protocol/config/managed-cli-auth";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  createStagingGitHubReleaseAuthPolicy,
  fetchGitHubReleaseAssetWithAuth,
  GitHubReleaseCredentialResolver,
  isAuthenticationRequiredError,
} from "@traycer-clients/shared/github-release-auth";
import {
  fetchStagingCdn,
  gitHubStagingCdnGrants,
  managedHostStagingCdnGrants,
  STAGING_CDN_ORIGIN,
} from "@traycer-clients/shared/github-release-auth/staging-cdn";

export interface ReleaseFetchOptions {
  readonly environment: string;
  readonly releaseRepo: string;
  readonly authnBaseUrl: string;
  /** Read on every staging request, before its first await. */
  readonly readAuthMode: () => CliAuthMode;
  /** The machine's own unexpired host token for authn's grant, or `null`. */
  readonly readManagedHostToken: () => Promise<string | null>;
  /** Registry watchdogs end the wait for a grant independently of the shared request. */
  readonly refuseAbortedManagedGrant?: boolean;
}

export type ReleaseFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

/**
 * A staging release that this machine has no way to read. `managed` is true
 * unless the mode marker confirmed a person's machine, whose fix is a GitHub
 * credential; any other machine can only try again.
 */
export class ReleaseAuthRequiredError extends Error {
  readonly name = "ReleaseAuthRequiredError";
  readonly managed: boolean;

  constructor({ managed }: { readonly managed: boolean }) {
    super(
      managed
        ? "This machine could not get access to Traycer Staging releases."
        : AUTHENTICATION_REQUIRED_MESSAGE,
    );
    this.managed = managed;
  }
}

/** Build once per process: the returned fetch holds one GitHub credential lease. */
export function createReleaseFetch(options: ReleaseFetchOptions): ReleaseFetch {
  const { environment, authnBaseUrl, readAuthMode, readManagedHostToken } =
    options;
  if (environment !== "staging") return (url, init) => fetch(url, init);
  const policy = createStagingGitHubReleaseAuthPolicy(options.releaseRepo);
  const resolver = new GitHubReleaseCredentialResolver();
  return async (url, init) => {
    // A managed machine reads staging releases from the CDN alone, with a grant
    // from authn, and never uses or asks for a GitHub credential. A mode marker
    // that cannot be read confirms neither kind of machine, so it sends none.
    const mode = readAuthMode();
    const managed = mode !== "interactive";
    if (policy === null || mode === "unreadable")
      throw new ReleaseAuthRequiredError({ managed });
    const parsed = new URL(url);
    if (managed && parsed.origin !== STAGING_CDN_ORIGIN)
      throw new ReleaseAuthRequiredError({ managed: true });
    try {
      if (parsed.origin === STAGING_CDN_ORIGIN) {
        const grants = managed
          ? managedHostStagingCdnGrants(
              authnBaseUrl,
              readManagedHostToken,
              options.refuseAbortedManagedGrant === true,
            )
          : gitHubStagingCdnGrants(resolver, policy);
        return await fetchStagingCdn(parsed, init, grants);
      }
      return await fetchGitHubReleaseAssetWithAuth(resolver, policy, url, init);
    } catch (error) {
      if (isAuthenticationRequiredError(error))
        throw new ReleaseAuthRequiredError({ managed });
      throw error;
    }
  };
}
