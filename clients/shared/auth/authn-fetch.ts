export type AuthnFetch = (
  url: string | URL,
  init: RequestInit,
) => Promise<Response>;

let current: AuthnFetch = (url, init) => fetch(url, init);

/**
 * How this shell reaches the sign-in server: plain `fetch`, unless the shell
 * set another before its first request. A web page's sign-in is tied to its
 * browser, so its requests carry a proof (`web-session/browser-proof.ts`).
 */
export const authnFetch: AuthnFetch = (url, init) => current(url, init);

export function setAuthnFetch(next: AuthnFetch): void {
  current = next;
}
