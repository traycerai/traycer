import { signedInPostViaHttp, type SignedInPostResult } from "./signed-in-post";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/** Only the four review operations a signed-in person can perform. */
export const A2A_REVIEW_ROUTES = [
  "list",
  "read",
  "decide",
  "screening/status",
] as const;
export type A2aReviewRoute = (typeof A2A_REVIEW_ROUTES)[number];
export type A2aReviewRequestResult = SignedInPostResult;

export function isA2aReviewRoute(value: unknown): value is A2aReviewRoute {
  return A2A_REVIEW_ROUTES.some((route) => route === value);
}

/**
 * `proxyToken`: the IAP id-token a staging shell mints, sent as
 * `Proxy-Authorization`. A caller with no IAP proxy passes `null`.
 */
export function a2aReviewRequestViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  route: A2aReviewRoute,
  body: object,
): Promise<A2aReviewRequestResult> {
  return signedInPostViaHttp(
    serverBaseUrl,
    bearerToken,
    proxyToken,
    transport,
    `api/message-reviews/${route}`,
    body,
  );
}
