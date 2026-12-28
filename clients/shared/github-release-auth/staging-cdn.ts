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
type StagingCdnGrantSource = {
  readonly managed: boolean;
  readonly request: (signal: AbortSignal | null) => Promise<StagingCdnGrant>;
};

/** Distinguish a registry deadline from a caller cancelling its own request. */
export class RegistryWatchdogAbort extends DOMException {
  constructor() {
    super("This operation was aborted", "AbortError");
  }
}

type InFlightStagingCdnGrant = {
  readonly promise: Promise<StagingCdnGrant>;
  readonly generation: number;
  readonly controller: AbortController;
  waiters: number;
};

let cached: StagingCdnGrant | null = null;
let grantGeneration = 0;
let refreshInFlight: InFlightStagingCdnGrant | null = null;

/** A person's machine reads the hourly grant from the private GitHub release. */
export function gitHubStagingCdnGrants(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
): StagingCdnGrantSource {
  return {
    managed: false,
    request: (signal) => readGitHubGrant(resolver, policy, signal),
  };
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
  return {
    managed: true,
    request: async (signal) => {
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
    },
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
  grantGeneration += 1;
  cached = null;
  refreshInFlight = null;
}

// A registry deadline ends only this wait. The shared grant request can
// still serve another caller, so it cannot classify this waiter's failure.
function grantWaitFailure(signal: AbortSignal, managed: boolean): Error {
  if (managed && signal.reason instanceof RegistryWatchdogAbort)
    return new AuthenticationRequiredError(MANAGED_GRANT_REFUSED);
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");
}

function awaitGrantWithSignal(
  inFlight: InFlightStagingCdnGrant,
  signal: AbortSignal | null,
  managed: boolean,
): Promise<StagingCdnGrant> {
  if (signal === null) {
    inFlight.waiters += 1;
    return inFlight.promise.finally(() => {
      inFlight.waiters -= 1;
    });
  }
  if (signal.aborted) {
    return Promise.reject(grantWaitFailure(signal, managed));
  }
  inFlight.waiters += 1;
  return new Promise<StagingCdnGrant>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      inFlight.waiters -= 1;
      if (inFlight.waiters === 0) {
        inFlight.controller.abort(signal.reason);
      }
      reject(grantWaitFailure(signal, managed));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void inFlight.promise.then(
      (grant) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        inFlight.waiters -= 1;
        resolve(grant);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        inFlight.waiters -= 1;
        reject(error);
      },
    );
  });
}

async function acquireStagingCdnGrant(
  grants: StagingCdnGrantSource,
  signal: AbortSignal | null,
  rejectedCookie: string | null,
): Promise<StagingCdnGrant> {
  const current =
    cached !== null && cached.expires * 1000 > Date.now() ? cached : null;
  if (
    current !== null &&
    (rejectedCookie === null || current.cookie !== rejectedCookie)
  ) {
    return current;
  }
  if (
    rejectedCookie !== null &&
    cached !== null &&
    cached.cookie === rejectedCookie
  ) {
    cached = null;
  }
  let inFlight = refreshInFlight;
  if (inFlight === null || inFlight.controller.signal.aborted) {
    if (signal?.aborted) {
      throw grantWaitFailure(signal, grants.managed);
    }
    const generation = grantGeneration;
    const controller = new AbortController();
    const promise = grants
      .request(controller.signal)
      .then((grant) => {
        if (grantGeneration === generation && !controller.signal.aborted) {
          cached = grant;
        }
        return grant;
      })
      .finally(() => {
        if (refreshInFlight?.promise === promise) {
          refreshInFlight = null;
        }
      });
    inFlight = { promise, generation, controller, waiters: 0 };
    refreshInFlight = inFlight;
  }
  return awaitGrantWithSignal(inFlight, signal, grants.managed);
}

export async function stagingCdnCookie(
  grants: StagingCdnGrantSource,
  signal: AbortSignal | null,
): Promise<string> {
  const grant = await acquireStagingCdnGrant(grants, signal, null);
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
  const grant = await acquireStagingCdnGrant(
    grants,
    init.signal ?? null,
    current,
  );
  headers.set("cookie", grant.cookie);
  const retry = await fetch(url.href, request);
  if (retry.status === 403 && cached === grant) cached = null;
  return retry;
}
