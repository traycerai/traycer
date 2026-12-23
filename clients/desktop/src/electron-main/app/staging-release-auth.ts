import { getNetSession } from "electron-updater/out/electronHttpExecutor";
import {
  currentStagingCdnCookie,
  discardStagingCdnGrant,
  fetchStagingCdn,
  gitHubStagingCdnGrants,
  stagingCdnCookie,
  STAGING_CDN_ORIGIN,
} from "@traycer-clients/shared/github-release-auth/staging-cdn";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  cancelResponseBody,
  isRateLimited,
  createStagingGitHubReleaseAuthPolicy,
  fetchWithGitHubReleaseAuth,
  GitHubReleaseCredentialResolver,
  sanitizeCredentialTextWithSecrets,
} from "@traycer-clients/shared/github-release-auth";
import { config, configuredDesktopReleaseRepo } from "../../config";

const policy = createStagingGitHubReleaseAuthPolicy(
  configuredDesktopReleaseRepo(),
);
const resolver = new GitHubReleaseCredentialResolver();

export function stagingReleaseAuthRequired(): boolean {
  return config.environment === "staging";
}

export async function prepareStagingUpdateToken(): Promise<string | null> {
  if (!stagingReleaseAuthRequired() || policy === null) return null;
  try {
    return (await resolver.resolveOrThrow()).token;
  } catch {
    return null;
  }
}

export async function fetchStagingGitHubRelease(
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (!stagingReleaseAuthRequired() || policy === null) {
    return fetch(url, init);
  }
  return fetchWithGitHubReleaseAuth(resolver, policy, url, init);
}

// Electron's full and differential transports share this dedicated session.
// Apply the bearer at the network hop, after redirect resolution; never put it
// in provider options that electron-updater reuses for a redirected request.
let updaterSessionConfigured = false;
function configureStagingCdnSession(): void {
  if (updaterSessionConfigured || policy === null) return;
  const authPolicy = policy;
  const { webRequest } = getNetSession();
  webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "cookie") delete headers[key];
    }
    if (new URL(details.url).origin !== STAGING_CDN_ORIGIN) {
      callback({ requestHeaders: headers });
      return;
    }
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "authorization") delete headers[key];
    }
    void stagingCdnCookie(
      gitHubStagingCdnGrants(resolver, authPolicy),
      AbortSignal.timeout(20_000),
    ).then(
      (cookie) => callback({ requestHeaders: { ...headers, Cookie: cookie } }),
      () => callback({ cancel: true }),
    );
  });
  webRequest.onCompleted({ urls: [STAGING_CDN_ORIGIN + "/*"] }, (details) => {
    if (details.statusCode === 403) discardStagingCdnGrant();
  });
  updaterSessionConfigured = true;
}

export async function fetchDesktopReleaseObject(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const target = new URL(url);
  if (
    !stagingReleaseAuthRequired() ||
    target.origin !== STAGING_CDN_ORIGIN ||
    policy === null
  ) {
    return fetch(url, init);
  }
  const response = await fetchStagingCdn(
    target,
    init,
    gitHubStagingCdnGrants(resolver, policy),
  );
  if (response.ok && currentStagingCdnCookie() !== null)
    configureStagingCdnSession();
  return response;
}

export function discardStagingUpdateToken(): void {
  resolver.discardLease();
  discardStagingCdnGrant();
}

/**
 * `releaseTokens` are every token the message may quote: the current lease
 * AND the one a concurrent error path may already have discarded, since
 * electron-updater can both emit `error` and reject `downloadUpdate()` for
 * the same failure.
 */
export function stagingAuthLogMessage(
  error: unknown,
  releaseTokens: readonly string[],
): string {
  const message = error instanceof Error ? error.message : String(error);
  return sanitizeCredentialTextWithSecrets(message, releaseTokens);
}

export { AUTHENTICATION_REQUIRED_MESSAGE, cancelResponseBody, isRateLimited };
