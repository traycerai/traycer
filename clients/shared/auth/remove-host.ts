import { requestAuthnJson } from "./authn-json-request";

export type RemoveHostFetchResult =
  | { readonly kind: "ok" }
  /** No such computer of this person's own: a team's, or someone else's. */
  | { readonly kind: "not-found" }
  | { readonly kind: "sandbox" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/**
 * Removes one of the person's own computers for good: its id never signs in
 * again, so a later sign-in on it makes a new computer. Removing it twice
 * succeeds twice. “Remove from account” keeps the id.
 */
export async function removeHostViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  hostId: string,
): Promise<RemoveHostFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: `api/v3/hosts/${encodeURIComponent(hostId)}`,
    method: "DELETE",
    // The route reads no body, but a request without one leaves its content
    // type to the platform, and Android's is refused.
    body: "{}",
    bearerToken,
    signal: null,
  });
  if (answer === null) return { kind: "network-error" };
  if (answer.status >= 200 && answer.status < 300) return { kind: "ok" };
  switch (answer.status) {
    case 401:
    case 403:
      return { kind: "unauthorized" };
    case 404:
      return { kind: "not-found" };
    case 409:
      return { kind: "sandbox" };
    default:
      return { kind: "network-error" };
  }
}
