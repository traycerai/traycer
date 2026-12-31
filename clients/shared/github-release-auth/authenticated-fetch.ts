import { isAuthorizedGitHubReleaseUrl } from "./policy";
import { AuthenticationRequiredError } from "./redact";
import type { GitHubReleaseCredentialResolver } from "./resolver";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  type GitHubReleaseAuthPolicy,
} from "./types";

const MAX_REDIRECTS = 10;

export async function fetchWithGitHubReleaseAuth(
  resolver: GitHubReleaseCredentialResolver,
  policy: GitHubReleaseAuthPolicy,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let currentUrl = url;
  let method = (init.method ?? "GET").toUpperCase();
  let body: BodyInit | null = init.body ?? null;
  let bodyDropped = false;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = new URL(currentUrl);
    const authorized = isAuthorizedGitHubReleaseUrl(parsed, policy);
    const headers = new Headers(init.headers);
    // Never carry caller/global auth across a hop. Re-add the release token
    // only for the exact GitHub repository origins covered by the policy.
    headers.delete("authorization");
    if (bodyDropped) {
      headers.delete("content-type");
      headers.delete("content-length");
    }
    if (authorized) {
      const lease = await resolver.resolveOrThrow();
      headers.set("authorization", `token ${lease.token}`);
      headers.set("user-agent", "traycer-staging-release-auth");
    }
    const response = await fetch(currentUrl, {
      ...init,
      method,
      body,
      headers,
      redirect: "manual",
    });
    // The rate-limit exception is 403-ONLY. GitHub overloads 403 with "slow
    // down", but a 401 is always a credential verdict - rate-limit headers can
    // ride along on one, and honouring them there would retain a token the
    // server just rejected.
    if (
      authorized &&
      (response.status === 401 ||
        (response.status === 403 && !isRateLimited(response)))
    ) {
      await cancelResponseBody(response);
      resolver.discardLease();
      throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
    }
    if (!isRedirect(response.status)) return response;
    const location = response.headers.get("location");
    if (location === null) return response;
    await cancelResponseBody(response);
    currentUrl = new URL(location, currentUrl).toString();
    // Browser redirect semantics: 301/302 turn only a POST into a GET, 303
    // turns everything but GET/HEAD into a GET, 307/308 preserve the request.
    // A request that became a GET carries no body.
    const becomesGet =
      response.status === 303
        ? method !== "GET" && method !== "HEAD"
        : (response.status === 301 || response.status === 302) &&
          method === "POST";
    if (becomesGet) {
      method = "GET";
      body = null;
      bodyDropped = true;
    }
  }
  throw new Error("GitHub release download exceeded the redirect limit");
}

/**
 * GitHub uses 403 for both permission failures and rate limits. A permission
 * failure requires discarding the lease and prompting for authentication, while
 * a rate limit must keep the same token so the caller can retry. GitHub signals
 * a primary limit with `x-ratelimit-remaining: 0` and a secondary one with
 * `retry-after`.
 */
export function isRateLimited(response: Response): boolean {
  if (response.headers.has("retry-after")) return true;
  return response.headers.get("x-ratelimit-remaining") === "0";
}

function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

/**
 * Exported because every caller that reaches a verdict WITHOUT reading the body
 * must release the socket, including the desktop updater's repository probe.
 * An unread body keeps an undici connection occupied
 * until the peer closes it or it times out, one per failed check.
 */
export async function cancelResponseBody(response: Response): Promise<void> {
  if (response.body === null) return;
  try {
    await response.body.cancel();
  } catch {
    // cancel() can reject on a failed connection, which already frees the
    // socket. Swallow the error here so it can't break a redirect chain,
    // prevent discarding a rejected token, or mask AuthenticationRequiredError
    // and cost the CLI its re-authentication guidance.
  }
}
