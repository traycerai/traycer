import { composeRequestAbort, untilAborted } from "./request-abort";

/**
 * Device push-token registration against authn-v3 (`/api/v3/user/push-tokens`).
 *
 * The registration binds a provider push token (APNs/FCM) to the CALLER'S OWN
 * session family - authn rejects a caller whose credential carries no session
 * family, and revoking that session cascades the token row away server-side.
 * Removal is `POST ./remove` rather than a DELETE because the token is a
 * deliverable address that has no business in a URL.
 *
 * Both calls are best-effort from every caller's point of view: a shell that
 * cannot register simply gets no pushes (the in-app feed and its 30s poll are
 * unaffected), and a shell that cannot unregister at sign-out leans on the
 * server-side session-revocation cascade that removes the row anyway. That is
 * why the results collapse to coarse variants instead of surfacing bodies.
 */

const PUSH_TOKEN_FETCH_TIMEOUT_MS = 10_000;

export type DevicePushPlatform = "ios" | "android";

/**
 * APNs sandbox/production axis. Android has no such split - authn rejects
 * `android` + `sandbox`, so Android callers always send `"production"`.
 */
export type DevicePushEnvironment = "sandbox" | "production";

export interface RegisterDevicePushTokenInput {
  readonly token: string;
  readonly platform: DevicePushPlatform;
  readonly environment: DevicePushEnvironment;
  /**
   * Severities this device is not to be pushed for. Always sent, `[]`
   * included: the registering device is the authority, so each registration
   * replaces whatever authn stored for the token before.
   */
  readonly mutedSeverities: readonly string[];
}

interface RemoveDevicePushTokenBody {
  readonly token: string;
}

type PushTokensRequestBody =
  | RegisterDevicePushTokenInput
  | RemoveDevicePushTokenBody;

export type PushTokenFetchResult =
  | { readonly kind: "ok" }
  | { readonly kind: "unauthorized" }
  /** authn refused the request shape (e.g. android+sandbox) - a caller bug,
   * not a transient; retrying the identical request cannot succeed. */
  | { readonly kind: "rejected" }
  | { readonly kind: "network-error" };

/** Named function types so callers can inject fakes without `typeof` chains. */
export type RegisterDevicePushTokenFn = (
  authnBaseUrl: string,
  bearerToken: string,
  input: RegisterDevicePushTokenInput,
) => Promise<PushTokenFetchResult>;

export type RemoveDevicePushTokenFn = (
  authnBaseUrl: string,
  bearerToken: string,
  token: string,
) => Promise<PushTokenFetchResult>;

export const REGISTER_DEVICE_PUSH_TOKEN_PATH = "api/v3/user/push-tokens";
export const REMOVE_DEVICE_PUSH_TOKEN_PATH = "api/v3/user/push-tokens/remove";

/** The authn URL of one of the two push-token paths above. */
export function pushTokensApiUrl(authnBaseUrl: string, path: string): string {
  return new URL(
    path.replace(/^\/+/, ""),
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  ).toString();
}

async function postPushTokens(
  authnBaseUrl: string,
  path: string,
  bearerToken: string,
  body: PushTokensRequestBody,
): Promise<PushTokenFetchResult> {
  // Not `AbortSignal.timeout`, which the iOS WebView floor lacks; see
  // `request-abort.ts`. No body is read, so it is cleared once fetch settles.
  const abort = composeRequestAbort(null, PUSH_TOKEN_FETCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await untilAborted(
      fetch(pushTokensApiUrl(authnBaseUrl, path), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
  } catch {
    return { kind: "network-error" };
  } finally {
    abort.clear();
  }
  return pushTokenResultForStatus(response.status);
}

/**
 * An authn answer's coarse result. Shared with the phone's native sender
 * (`clients/mobile/src/push-registration-sender.ts`), which reports only the
 * status. A redirect is not followed and counts as a failed call.
 */
export function pushTokenResultForStatus(status: number): PushTokenFetchResult {
  if (status >= 200 && status < 300) return { kind: "ok" };
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status === 400) return { kind: "rejected" };
  return { kind: "network-error" };
}

export const registerDevicePushTokenViaHttp: RegisterDevicePushTokenFn = (
  authnBaseUrl,
  bearerToken,
  input,
) =>
  postPushTokens(authnBaseUrl, REGISTER_DEVICE_PUSH_TOKEN_PATH, bearerToken, {
    token: input.token,
    platform: input.platform,
    environment: input.environment,
    mutedSeverities: input.mutedSeverities,
  });

export const removeDevicePushTokenViaHttp: RemoveDevicePushTokenFn = (
  authnBaseUrl,
  bearerToken,
  token,
) =>
  postPushTokens(authnBaseUrl, REMOVE_DEVICE_PUSH_TOKEN_PATH, bearerToken, {
    token,
  });
