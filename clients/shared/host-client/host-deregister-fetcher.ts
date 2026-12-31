import { composeRequestAbort, untilAborted } from "../auth/request-abort";

/**
 * Desktop uses Electron main because authn-v3 allows the dashboard origin
 * but blocks the renderer via CORS. Browser and dev shells call directly.
 *
 * “Remove from account” stamps `deregisteredAt` and drops liveness, hiding
 * the host without revoking it, deleting data or changing the machine.
 * Running with the existing sign-in leaves it hidden. On re-enrollment
 * after a new sign-in, the service restores the same id, name and settings.
 * Reserve “deregister” in UI copy for local OS service removal.
 */

/** Per-request budget, mirrors `HOST_LIST_FETCH_TIMEOUT_MS`. */
const HOST_DEREGISTER_FETCH_TIMEOUT_MS = 10_000;

/**
 * Keep the result structured-clone-safe for Electron IPC. Removal is
 * idempotent, so an already removed host succeeds. A 404 also hides other
 * owners' hosts. A revoked tombstone is a conflict. Trust a 2xx even if
 * its body is malformed because the removal has already committed.
 */
export type DeregisterHostFetchResult =
  | { readonly kind: "ok" }
  | { readonly kind: "not-found" }
  | { readonly kind: "revoked" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

function hostDeregisterUrl(authnBaseUrl: string, hostId: string): string {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  return new URL(
    `api/v3/hosts/${encodeURIComponent(hostId)}/deregister`,
    base,
  ).toString();
}

/**
 * Removes one host from the signed-in account with the user bearer. Never
 * throws — every failure collapses into the discriminated result so callers
 * branch on `kind` instead of `try`/`catch`.
 */
export async function deregisterHostViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  hostId: string,
): Promise<DeregisterHostFetchResult> {
  // Not `AbortSignal.timeout`, which the iOS WebView floor lacks; see
  // `request-abort.ts`. No body is read, so it is cleared once fetch settles.
  const abort = composeRequestAbort(null, HOST_DEREGISTER_FETCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await untilAborted(
      fetch(hostDeregisterUrl(authnBaseUrl, hostId), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        // The route reads no body, but a request without a payload must not
        // leave its content type to the platform: on the Android phone such
        // a request is refused with 415 before the route runs.
        body: "{}",
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
  } catch {
    // A thrown `fetch` — transport failure or the per-attempt timeout — is
    // transient and retriable.
    return { kind: "network-error" };
  } finally {
    abort.clear();
  }

  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 404) {
    return { kind: "not-found" };
  }
  if (response.status === 409) {
    return { kind: "revoked" };
  }
  if (response.status < 200 || response.status >= 300) {
    return { kind: "network-error" };
  }
  // The 200 body (`{host_id, deregistered}`) carries nothing a caller needs
  // that it did not already know, so a body that fails to parse is not a
  // reason to report failure for a removal the server has already committed.
  return { kind: "ok" };
}
