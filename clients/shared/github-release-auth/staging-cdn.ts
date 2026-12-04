import {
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

type Grant = z.infer<typeof signedGrant>;
let cached: Grant | null = null;

async function readGrant(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  signal: AbortSignal | null,
): Promise<Grant> {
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
  // JSON.parse errors can quote their input. Keep the bearer cookie out of diagnostics.
  const grant = signedGrant.safeParse(
    await response.json().catch(() => {
      signal?.throwIfAborted();
      return null;
    }),
  );
  if (
    !grant.success ||
    latest.name !== `grant-${grant.data.expires}.json` ||
    !grant.data.cookie.includes(`:Expires=${grant.data.expires}:`) ||
    grant.data.expires * 1000 <= Date.now()
  ) {
    throw new Error("Invalid or expired staging CDN grant");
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
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  signal: AbortSignal | null,
): Promise<string> {
  const current = currentStagingCdnCookie();
  if (current !== null) return current;
  const grant = await readGrant(resolver, policy, signal);
  cached = grant;
  return grant.cookie;
}

export async function fetchStagingCdn(
  url: URL,
  init: RequestInit,
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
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
  const grant = await readGrant(resolver, policy, init.signal ?? null);
  cached = grant;
  headers.set("cookie", grant.cookie);
  const retry = await fetch(url.href, request);
  if (retry.status === 403 && cached === grant) cached = null;
  return retry;
}
