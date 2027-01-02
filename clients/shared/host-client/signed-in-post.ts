import type { SkillsRoute } from "./skills-request";
import type { A2aReviewRoute } from "./a2a-review-request";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/** The margin over the server's own 60 s request limit lets its answer arrive first. */
const SIGNED_IN_POST_TIMEOUT_MS = 70_000;

/**
 * `answered` carries any status the server gave, a refusal included, with its
 * text (null for a failure body too large to keep). `unauthorized` is the shell
 * holding no sign-in; a 401 arrives as `answered`.
 */
export type SignedInPostResult =
  | {
      readonly kind: "answered";
      readonly status: number;
      readonly text: string | null;
    }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "no_response" };

/**
 * `proxyToken`: the IAP id-token a staging shell mints, sent as
 * `Proxy-Authorization`. A caller with no IAP proxy passes `null`.
 */
export async function signedInPostViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  path: `api/skills/${SkillsRoute}` | `api/message-reviews/${A2aReviewRoute}`,
  body: object,
): Promise<SignedInPostResult> {
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;
  const headers: Record<string, string> =
    proxyToken === null
      ? {}
      : { "Proxy-Authorization": `Bearer ${proxyToken}` };
  headers.Authorization = `Bearer ${bearerToken}`;
  headers.Accept = "application/json";
  headers["Content-Type"] = "application/json";
  const abort = composeRequestAbort(null, SIGNED_IN_POST_TIMEOUT_MS);
  try {
    const answer = await untilAborted(
      transport({
        url: new URL(path, base).toString(),
        method: "POST",
        headers,
        body,
        signal: abort.signal,
      }),
      abort.signal,
    );
    return { kind: "answered", status: answer.status, text: answer.text };
  } catch {
    return { kind: "no_response" };
  } finally {
    abort.clear();
  }
}
