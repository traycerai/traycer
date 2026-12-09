import {
  AuthenticationRequiredError,
  cancelResponseBody,
  fetchWithGitHubReleaseAuth,
  type GitHubReleaseAuthPolicy,
  type GitHubReleaseCredentialResolver,
} from "@traycer-clients/shared/github-release-auth";
import { z } from "zod";

export const STAGING_CDN_ORIGIN = "https://releases.dev.traycer.ai";
const grantAssets = z.object({
  assets: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string(),
      state: z.string(),
    }),
  ),
});
const signedGrant = z.object({
  expires: z.number().int(),
  cookie: z
    .string()
    .regex(
      /^Cloud-CDN-Cookie=URLPrefix=[A-Za-z0-9_=-]+:Expires=\d+:KeyName=[A-Za-z0-9_-]+:Signature=[A-Za-z0-9_=-]+$/,
    ),
});

type StagingCdnGrant = z.infer<typeof signedGrant>;
/** Reads one fresh grant. The caching and the 403 retry around it are shared. */
type StagingCdnGrantSource = (
  signal: AbortSignal | null,
) => Promise<StagingCdnGrant>;

let cached: StagingCdnGrant | null = null;

/** A person's machine reads the hourly grant from the private GitHub release. */
export function gitHubStagingCdnGrants(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
): StagingCdnGrantSource {
  return (signal) => readGitHubGrant(resolver, policy, signal);
}

async function readGitHubGrant(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  signal: AbortSignal | null,
): Promise<StagingCdnGrant> {
  const { owner, repo } = policy.repository;
  const releases = `https://api.github.com/repos/${owner}/${repo}/releases`;
  // This release changes hourly. Discover its current asset ID on every refresh.
  const listing = await fetchWithGitHubReleaseAuth(
    resolver,
    policy,
    `${releases}/tags/staging-cdn-grants`,
    {
      headers: { accept: "application/vnd.github+json" },
      signal,
    },
  );
  if (!listing.ok) {
    await cancelResponseBody(listing);
    throw new Error(`Staging CDN grant lookup returned HTTP ${listing.status}`);
  }
  const { assets } = grantAssets.parse(await listing.json());
  const latest = assets
    .filter(
      ({ name, state }) =>
        state === "uploaded" && /^grant-\d{10}\.json$/.test(name),
    )
    .sort((a, b) => b.name.localeCompare(a.name))[0];
  if (!latest) {
    throw new Error("No current staging CDN grant has been published");
  }
  const response = await fetchWithGitHubReleaseAuth(
    resolver,
    policy,
    `${releases}/assets/${latest.id}`,
    {
      headers: { accept: "application/octet-stream" },
      signal,
    },
  );
  if (!response.ok) {
    await cancelResponseBody(response);
    throw new Error(
      `Staging CDN grant download returned HTTP ${response.status}`,
    );
  }
  const grant = await parseGrant(response, signal);
  if (grant === null || latest.name !== `grant-${grant.expires}.json`) {
    throw new Error("Invalid or expired staging CDN grant");
  }
  return grant;
}

const MANAGED_GRANT_REFUSED =
  "This managed host could not get a staging release grant.";

/**
 * A managed host has no GitHub credential. Authn, which knows the host, signs
 * it a grant against the host's own token. The token goes to `authnBaseUrl`
 * and nowhere else. Every way of not getting a grant, an aborted signal
 * included, is an `AuthenticationRequiredError`: a stalled authn call ended by
 * a registry watchdog is a failure to get a grant, and a caller that cancelled
 * tells that apart by its own signal.
 */
export function managedHostStagingCdnGrants(
  authnBaseUrl: string,
  readHostToken: () => Promise<string | null>,
): StagingCdnGrantSource {
  return async (signal) => {
    const token = await readHostToken();
    const grant =
      token === null
        ? null
        : await requestManagedGrant(authnBaseUrl, token, signal).catch(
            () => null,
          );
    if (grant === null)
      throw new AuthenticationRequiredError(MANAGED_GRANT_REFUSED);
    return grant;
  };
}

async function requestManagedGrant(
  authnBaseUrl: string,
  token: string,
  signal: AbortSignal | null,
): Promise<StagingCdnGrant | null> {
  const route = new URL(
    "api/v3/hosts/release-grant",
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  );
  const response = await fetch(route.href, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    await cancelResponseBody(response);
    return null;
  }
  return parseGrant(response, signal);
}

/** `null` for a body that is not a current, self-consistent grant. */
async function parseGrant(
  response: Response,
  signal: AbortSignal | null,
): Promise<StagingCdnGrant | null> {
  // JSON.parse errors can quote their input. Keep the bearer cookie out of diagnostics.
  const grant = signedGrant.safeParse(
    await response.json().catch(() => {
      signal?.throwIfAborted();
      return null;
    }),
  );
  if (
    !grant.success ||
    !grant.data.cookie.includes(`:Expires=${grant.data.expires}:`) ||
    grant.data.expires * 1000 <= Date.now()
  ) {
    return null;
  }
  return grant.data;
}

export function currentStagingCdnCookie(): string | null {
  return cached && cached.expires * 1000 > Date.now() ? cached.cookie : null;
}

export function discardStagingCdnGrant(): void {
  cached = null;
}

export async function stagingCdnCookie(
  grants: StagingCdnGrantSource,
  signal: AbortSignal | null,
): Promise<string> {
  const current = currentStagingCdnCookie();
  if (current !== null) return current;
  const grant = await grants(signal);
  cached = grant;
  return grant.cookie;
}

export async function fetchStagingCdn(
  url: URL,
  init: RequestInit,
  grants: StagingCdnGrantSource,
): Promise<Response> {
  if (url.origin !== STAGING_CDN_ORIGIN)
    throw new Error("Unexpected staging CDN origin");
  const headers = new Headers(init.headers);
  headers.delete("authorization");
  headers.delete("cookie");
  const current = currentStagingCdnCookie();
  if (current !== null) headers.set("cookie", current);
  // Public staging keeps working before enforcement. Once the CDN asks for a
  // grant, retry the same request (including Range) with fresh authorization.
  const request = { ...init, headers, redirect: "error" } as const;
  const response = await fetch(url.href, request);
  if (response.status !== 403) return response;
  await cancelResponseBody(response);
  cached = null;
  const grant = await grants(init.signal ?? null);
  cached = grant;
  headers.set("cookie", grant.cookie);
  const retry = await fetch(url.href, request);
  if (retry.status === 403 && cached === grant) cached = null;
  return retry;
}
