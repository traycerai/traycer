import { authnFetch } from "./authn-fetch";
import { composeRequestAbort, untilAborted } from "./request-abort";

const REQUEST_TIMEOUT_MS = 10_000;

/** An answer read to the end: its status and its JSON body, or `null`. */
export interface AuthnJsonAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** Whether a body is authn's own `success: true`, which a proxy's page isn't. */
export function saysSuccess(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "success" in body &&
    body.success === true
  );
}

/**
 * One signed-in request to authn, its body included, under one timeout; `null`
 * when nothing came back. The body is read before the abort is cleared: a
 * server that sends headers and then stalls must still time out, or the press
 * that waits for it would stay pending for good. A body that cannot be read, a
 * timed-out one included, is `null`.
 */
export async function requestAuthnJson(args: {
  readonly authnBaseUrl: string;
  readonly path: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly body: string | null;
  readonly bearerToken: string;
  readonly signal: AbortSignal | null;
}): Promise<AuthnJsonAnswer | null> {
  const { authnBaseUrl, body } = args;
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  const abort = composeRequestAbort(args.signal, REQUEST_TIMEOUT_MS);
  // The website's own browser proof, which authn may ask of anything but a read.
  const send = args.method === "GET" ? fetch : authnFetch;
  try {
    const response = await untilAborted(
      send(new URL(args.path, base).toString(), {
        method: args.method,
        headers: {
          Authorization: `Bearer ${args.bearerToken}`,
          Accept: "application/json",
          ...(body === null ? {} : { "Content-Type": "application/json" }),
        },
        body,
        signal: abort.signal,
        // Carries a credential: never follow a redirect.
        redirect: "manual",
      }),
      abort.signal,
    );
    const answer: unknown = await untilAborted(
      response.json(),
      abort.signal,
    ).catch(() => null);
    return { status: response.status, body: answer };
  } catch {
    return null;
  } finally {
    abort.clear();
  }
}
