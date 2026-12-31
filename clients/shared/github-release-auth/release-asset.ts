import {
  cancelResponseBody,
  fetchWithGitHubReleaseAuth,
} from "./authenticated-fetch";
import { isAuthorizedGitHubReleaseUrl } from "./policy";
import { AuthenticationRequiredError } from "./redact";
import type { GitHubReleaseCredentialResolver } from "./resolver";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  type GitHubReleaseAuthPolicy,
} from "./types";

export interface GitHubReleaseDownloadRef {
  readonly tag: string;
  readonly assetName: string;
}

/**
 * `https://github.com/<owner>/<repo>/releases/download/<tag>/<asset>` for the
 * policy's repository; null for every other URL.
 */
export function parseGitHubReleaseDownloadUrl(
  url: URL,
  policy: GitHubReleaseAuthPolicy,
): GitHubReleaseDownloadRef | null {
  if (url.origin !== "https://github.com") return null;
  const segments = url.pathname.split("/").slice(1);
  if (
    segments.length !== 6 ||
    segments[2] !== "releases" ||
    segments[3] !== "download"
  ) {
    return null;
  }
  const [owner, repo, , , tag, assetName] = segments;
  if (
    owner.toLowerCase() !== policy.repository.owner.toLowerCase() ||
    repo.toLowerCase() !== policy.repository.repo.toLowerCase()
  ) {
    return null;
  }
  try {
    return {
      tag: decodeURIComponent(tag),
      assetName: decodeURIComponent(assetName),
    };
  } catch {
    return null;
  }
}

/**
 * Fetch a release asset of the policy's repository with the release token.
 *
 * GitHub's browser download URL honours only a browser session: on a private
 * repository it answers 404 to a token header. The supported authenticated
 * path is the release-assets API, which 302-redirects to a signed object-store
 * URL. A browser download URL is therefore resolved through
 * `releases/tags/<tag>` to the asset's `releases/assets/<id>` URL and fetched
 * from there with `application/octet-stream`; the caller's headers (a `Range`,
 * for instance) travel with it. Any other URL is fetched as given.
 */
export async function fetchGitHubReleaseAssetWithAuth(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const ref = parseGitHubReleaseDownloadUrl(new URL(url), policy);
  if (ref === null) {
    return fetchWithGitHubReleaseAuth(resolver, policy, url, init);
  }
  const { owner, repo } = policy.repository;
  const listingUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(ref.tag)}`;
  // Assets are stable during a download. Reuse the listing across resumed
  // attempts to avoid exhausting GitHub's API rate limit.
  const cacheKey = `${owner.toLowerCase()}/${repo.toLowerCase()}#${ref.tag}`;
  let release = releaseListingCache.get(cacheKey);
  if (release === undefined) {
    const listing = await fetchWithGitHubReleaseAuth(
      resolver,
      policy,
      listingUrl,
      {
        method: "GET",
        headers: { accept: "application/vnd.github+json" },
        signal: init.signal ?? null,
      },
    );
    if (!listing.ok) {
      // GitHub also returns 404 for inaccessible repositories. Probe visibility
      // so inaccessible repos fail auth while a missing tag keeps its 404.
      if (listing.status === 404) {
        await assertRepositoryVisible(resolver, policy, init.signal ?? null);
      }
      return listing;
    }
    release = await listing.json();
    releaseListingCache.set(cacheKey, release);
  }
  const assetUrl = releaseAssetApiUrl(release, ref.assetName, policy);
  if (assetUrl === null) {
    // A successful listing may be cached. A missing asset gets a local 404
    // without probing repository access.
    return new Response(null, { status: 404, statusText: "Not Found" });
  }
  const headers = new Headers(init.headers);
  headers.set("accept", "application/octet-stream");
  return fetchWithGitHubReleaseAuth(resolver, policy, assetUrl, {
    ...init,
    headers,
  });
}

/** Like the resolver, this cache lasts one process (one CLI command). */
const releaseListingCache = new Map<string, unknown>();

/** Test seam: a new process starts with no cache, and a test should too. */
export function clearGitHubReleaseListingCache(): void {
  releaseListingCache.clear();
}

/**
 * Turn a 404 from release discovery into an authentication error IF, and only
 * if, the repository itself is invisible to this token.
 *
 * `GET /repos/<owner>/<repo>` is the one request whose 404 cannot mean
 * "missing tag" or "missing asset" - the repository coordinate is baked at
 * build time, so a 404 means the credential cannot see it. A 2xx proves access
 * and the caller's original 404 stands on its own.
 *
 * Deliberately best-effort: a probe that fails for any other reason (offline,
 * 5xx) must not manufacture an authentication verdict out of a network blip.
 * `fetchWithGitHubReleaseAuth` already throws `AuthenticationRequiredError` on
 * a 401/403 that is not a rate limit, so that path needs no help here.
 */
async function assertRepositoryVisible(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  signal: AbortSignal | null,
): Promise<void> {
  const { owner, repo } = policy.repository;
  const probeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let probe: Response;
  try {
    probe = await fetchWithGitHubReleaseAuth(resolver, policy, probeUrl, {
      method: "GET",
      headers: { accept: "application/vnd.github+json" },
      signal,
    });
  } catch (error) {
    // Preserve auth failures and caller cancellation. Other probe errors
    // would mask the original 404 because registryFetch rethrows them.
    if (error instanceof AuthenticationRequiredError) throw error;
    if (signal !== null && signal.aborted) throw error;
    return;
  }
  // A raw cancel() rejection could mask the original 404 or skip both
  // lease invalidation and the CLI's re-authentication guidance below.
  await cancelResponseBody(probe);
  if (probe.status !== 404) return;
  resolver.discardLease();
  throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
}

function releaseAssetApiUrl(
  release: unknown,
  assetName: string,
  policy: GitHubReleaseAuthPolicy,
): string | null {
  if (release === null || typeof release !== "object") return null;
  const assets: unknown = Reflect.get(release, "assets");
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    if (asset === null || typeof asset !== "object") continue;
    const name: unknown = Reflect.get(asset, "name");
    const apiUrl: unknown = Reflect.get(asset, "url");
    if (name !== assetName || typeof apiUrl !== "string") continue;
    let parsed: URL;
    try {
      parsed = new URL(apiUrl);
    } catch {
      return null;
    }
    // The token is attached only to the repository's own API origin; an
    // asset URL pointing anywhere else is not one GitHub issued for it.
    return isAuthorizedGitHubReleaseUrl(parsed, policy) ? apiUrl : null;
  }
  return null;
}
