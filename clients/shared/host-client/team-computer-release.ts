import { composeRequestAbort, untilAborted } from "../auth/request-abort";

export type TeamComputerReleaseResult =
  | { readonly kind: "ok" }
  | { readonly kind: "not-found" }
  | { readonly kind: "not-computer" }
  | { readonly kind: "read-only-seat" }
  | { readonly kind: "unauthorized" }
  /** The cloud answered with a refusal, or the request provably never left. */
  | { readonly kind: "network-error" }
  /** The request may have reached the cloud and no answer came back. */
  | { readonly kind: "no-answer" };

/** Failures of the connection itself: no request was written to it. */
const NEVER_SENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function requestNeverLeft(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : null;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string" &&
    NEVER_SENT_CODES.has(cause.code)
  );
}

/**
 * Claims the computer for the signed-in team member. The existing team-release
 * route runs in Electron main on desktop, like host-deregister-fetcher, for CORS.
 */
export async function releaseTeamComputerViaHttp(
  authnBaseUrl: string,
  bearer: string,
  hostId: string,
  target:
    | string
    | { readonly environmentId: string; readonly personalAt: number },
): Promise<TeamComputerReleaseResult> {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  const url = new URL(
    `api/v3/hosts/${encodeURIComponent(hostId)}/team-release`,
    base,
  );
  const abort = composeRequestAbort(null, 10_000);
  try {
    const response = await untilAborted(
      fetch(url.toString(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          typeof target === "string" ? { environmentId: target } : target,
        ),
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (response.status === 204) return { kind: "ok" };
    if (response.status === 401) return { kind: "unauthorized" };
    if (response.status === 403)
      return (await refusalCode(response, abort.signal)) ===
        "host_return_seat_read_only"
        ? { kind: "read-only-seat" }
        : { kind: "unauthorized" };
    if (response.status === 404) return { kind: "not-found" };
    if (
      response.status === 409 &&
      (await refusalCode(response, abort.signal)) === "host_return_not_computer"
    )
      return { kind: "not-computer" };
    return { kind: "network-error" };
  } catch (error) {
    // Only a connection that was never made proves the cloud did not get the
    // release. A wait that ran out, or a connection lost after it was made,
    // leaves a release the cloud may still take.
    return !abort.signal.aborted && requestNeverLeft(error)
      ? { kind: "network-error" }
      : { kind: "no-answer" };
  } finally {
    abort.clear();
  }
}

async function refusalCode(
  response: Response,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const body: unknown = JSON.parse(
      await untilAborted(response.text(), signal),
    );
    return typeof body === "object" &&
      body !== null &&
      "code" in body &&
      typeof body.code === "string"
      ? body.code
      : null;
  } catch {
    return null;
  }
}
