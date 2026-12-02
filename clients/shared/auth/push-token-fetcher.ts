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
 *
 * A body may carry a signed `binding` (an app build whose native store stamps
 * its writes, `clients/mobile/src/push-binding.ts`). authn then orders the
 * write by the phone's own revisions and answers what it did (`v: 1`), which
 * is read within the same deadline. An authn that predates stamps ignores
 * `binding`, takes the legacy fields and answers without `v`.
 */

const PUSH_TOKEN_FETCH_TIMEOUT_MS = 10_000;

export type DevicePushPlatform = "ios" | "android";

/**
 * APNs sandbox/production axis. Android has no such split - authn rejects
 * `android` + `sandbox`, so Android callers always send `"production"`.
 */
export type DevicePushEnvironment = "sandbox" | "production";

/** The signed envelope a stamped write carries (traycerai/traycer-internal#10895). */
export interface BindingEnvelope {
  /** base64url of the exact UTF-8 JSON bytes the phone signed. */
  readonly stamp: string;
  /** base64url of the DER ECDSA P-256 SHA-256 signature over those bytes. */
  readonly signature: string;
  /** The installation's SPKI, standard base64; `null` where the route takes none. */
  readonly publicKey: string | null;
}

export type BindingOutcome =
  | "applied"
  | "replay"
  | "superseded"
  | "closed"
  | "conflict"
  | "forbidden"
  | "not-enrolled"
  | "not-yet";

const BINDING_OUTCOMES: ReadonlySet<string> = new Set<BindingOutcome>([
  "applied",
  "replay",
  "superseded",
  "closed",
  "conflict",
  "forbidden",
  "not-enrolled",
  "not-yet",
]);

/**
 * What authn did with a stamped write. `incarnation` and `prefRevision`
 * describe the installation's current incarnation, so the phone acknowledges
 * only its own.
 */
export interface BindingAnswer {
  readonly outcome: BindingOutcome;
  readonly closedReason: string | null;
  readonly incarnation: number;
  readonly bindingRevision: number;
  readonly prefRevision: number;
}

/** The `v: 1` answer in `body`, or `null` for anything else (an authn that predates stamps). */
export function parseBindingAnswer(body: unknown): BindingAnswer | null {
  if (body === null || typeof body !== "object") return null;
  const v: unknown = Reflect.get(body, "v");
  const outcome: unknown = Reflect.get(body, "outcome");
  const closedReason: unknown = Reflect.get(body, "closedReason");
  const incarnation: unknown = Reflect.get(body, "incarnation");
  const bindingRevision: unknown = Reflect.get(body, "bindingRevision");
  const prefRevision: unknown = Reflect.get(body, "prefRevision");
  if (
    v !== 1 ||
    typeof outcome !== "string" ||
    !isBindingOutcome(outcome) ||
    (closedReason !== null && typeof closedReason !== "string") ||
    !isRevision(incarnation) ||
    !isRevision(bindingRevision) ||
    !isRevision(prefRevision)
  ) {
    return null;
  }
  return {
    outcome,
    closedReason,
    incarnation,
    bindingRevision,
    prefRevision,
  };
}

function isBindingOutcome(value: string): value is BindingOutcome {
  return BINDING_OUTCOMES.has(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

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
  /** The native store's signed stamp of this same write, when it issued one. */
  readonly binding?: BindingEnvelope;
}

interface RemoveDevicePushTokenBody {
  readonly token: string;
  readonly binding?: BindingEnvelope;
}

type PushTokensRequestBody =
  | RegisterDevicePushTokenInput
  | RemoveDevicePushTokenBody;

export type PushTokenFetchResult =
  /** `answer` only for a stamped write that a stamping authn answered. */
  | { readonly kind: "ok"; readonly answer?: BindingAnswer }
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
  /** The journaled remove's signed stamp; `null` for the released remove. */
  binding: BindingEnvelope | null,
) => Promise<PushTokenFetchResult>;

function authnApiUrl(authnBaseUrl: string, path: string): string {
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
  // `request-abort.ts`. A legacy write reads no body; a stamped one reads its
  // answer within the same deadline, and the timer is cleared once both settle.
  const abort = composeRequestAbort(null, PUSH_TOKEN_FETCH_TIMEOUT_MS);
  const stamped = body.binding !== undefined;
  let response: Response;
  let answer: BindingAnswer | null = null;
  try {
    response = await untilAborted(
      fetch(authnApiUrl(authnBaseUrl, path), {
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
    if (response.ok && stamped) {
      // A 2xx whose answer does not arrive in time reads as lost: the write
      // may have applied, and sending the same stamp again is a free replay.
      answer = parseBindingAnswer(
        await untilAborted(
          response.json().catch((): unknown => null),
          abort.signal,
        ),
      );
    }
  } catch {
    return { kind: "network-error" };
  } finally {
    abort.clear();
  }
  if (response.ok)
    return answer === null ? { kind: "ok" } : { kind: "ok", answer };
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 400) return { kind: "rejected" };
  return { kind: "network-error" };
}

export const registerDevicePushTokenViaHttp: RegisterDevicePushTokenFn = (
  authnBaseUrl,
  bearerToken,
  input,
) =>
  postPushTokens(authnBaseUrl, "api/v3/user/push-tokens", bearerToken, {
    token: input.token,
    platform: input.platform,
    environment: input.environment,
    mutedSeverities: input.mutedSeverities,
    ...(input.binding === undefined ? {} : { binding: input.binding }),
  });

export const removeDevicePushTokenViaHttp: RemoveDevicePushTokenFn = (
  authnBaseUrl,
  bearerToken,
  token,
  binding,
) =>
  postPushTokens(authnBaseUrl, "api/v3/user/push-tokens/remove", bearerToken, {
    token,
    ...(binding === null ? {} : { binding }),
  });
