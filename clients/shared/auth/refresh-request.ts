import { authnFetch } from "./authn-fetch";
import {
  abortCauseOf,
  composeRequestAbort,
  untilAborted,
} from "./request-abort";

export const AUTH_FETCH_TIMEOUT_MS = 10_000;

/**
 * What a refresh rejection was about, read off the wire because it cannot be
 * recovered downstream. What each one costs the person is the caller's policy.
 *
 *   - `credential` — 400/401. On web only authn's own body ends the session.
 *   - `account`    — 403/404 answered by authn itself (its error envelope on
 *                    the body). A verdict about the account. The same status
 *                    from anything else at the URL is an outage and reads as
 *                    `network-error`.
 *
 * `revocation` refines a credential rejection without changing the verdict:
 * `user-epoch` is a "sign out everywhere". `null` covers an absent, malformed
 * or unrecognised scope - see {@link readRefreshRejection}.
 */
export type AuthRefreshRejection =
  | { readonly kind: "account" }
  | {
      readonly kind: "credential";
      readonly revocation: "user-epoch" | null;
    };

/**
 * Outcome of a forced access-token refresh (`POST /api/v3/auth/refresh`),
 * independent of any `/api/v3/user` validation. `refreshed` rotates BOTH the
 * bearer and the refresh token; `rejected` means the refresh credential is dead
 * (revoked / expired) and carries {@link AuthRefreshRejection} saying whether
 * the token or the account was refused; `network-error` is transient and leaves
 * the current credential untouched so a retry can follow.
 */
export type AuthTokenRefreshResult =
  | {
      readonly kind: "refreshed";
      readonly token: string;
      readonly refreshToken: string;
    }
  | {
      readonly kind: "rejected";
      readonly rejection: AuthRefreshRejection;
      /** Only an explicit Sign-in verdict can suppress retries across restarts. */
      readonly needsReauth?: true;
    }
  | { readonly kind: "network-error" };

interface AuthRefreshRequest {
  readonly authnBaseUrl: string;
  readonly token: string;
  readonly refreshToken: string;
  readonly rotationCode: string | null;
  readonly clientKind: "cli" | "desktop" | "web" | null;
  readonly signal: AbortSignal | null;
}

/**
 * Single-attempt, ~10s, abort-aware refresh — the exact shape the credentials
 * mutation store injects as its `RefreshFn`. It makes ONE
 * bounded attempt so it fits the "at most one refresh per lock hold" budget: the
 * locked rotate holds the credentials lock across this call, so a multi-attempt
 * helper would blow the lock hold time and starve a competing sign-out. The
 * caller's `signal` (the rotate/migration `AbortSignal`) is combined with a fresh
 * ~10s timeout, so either the caller aborting or the deadline firing collapses to
 * `network-error` (nothing spent — the retry re-enters under a fresh lock).
 */
export async function refreshOnceAbortable(
  args: AuthRefreshRequest,
): Promise<AuthTokenRefreshResult> {
  const answer = await requestAuthRefresh(args);
  // A 2xx whose body is no token pair: the pair cannot be adopted, and the
  // server said nothing about the account, so it is a credential rejection.
  return answer.kind === "unreadable"
    ? { kind: "rejected", rejection: { kind: "credential", revocation: null } }
    : answer;
}

/**
 * The attempt behind {@link refreshOnceAbortable}, telling a 2xx whose body is
 * no token pair (`unreadable`) apart from a rejection: a caller that saved its
 * `rotationCode` gets the same pair by sending it again.
 */
export async function requestAuthRefresh(
  args: AuthRefreshRequest,
): Promise<AuthTokenRefreshResult | { readonly kind: "unreadable" }> {
  const abort = composeRequestAbort(args.signal, AUTH_FETCH_TIMEOUT_MS);
  try {
    return await refreshAuthTokenOnceViaHttp(
      args.authnBaseUrl,
      args.token,
      args.refreshToken,
      args.clientKind,
      args.rotationCode,
      abort.signal,
    );
  } finally {
    abort.clear();
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Whether a 403/404 refresh answer is authn's own refusal of THIS request, as
 * opposed to a 403/404 minted by whatever else answered on authn's URL.
 *
 * authn serializes every refusal through one error handler
 * (`authn-v3/src/plugins/error-handler.ts`) as `{ statusCode, error }`: a
 * deleted user's refresh is a 404 whose body is
 * `{ "statusCode": 404, "error": "User not found" }`. Nothing else that can
 * answer a 404 on that URL produces that shape:
 *
 * - a gateway, a reverse proxy, a wrong base URL or another process holding
 *   authn's port answers with an empty, HTML or unrelated body.
 * - Fastify's own route-not-found, a deployment that lacks the route, answers
 *   `{ message, error: "Not Found", statusCode }`. authn's handler never emits
 *   `message`, and a missing route is a statement about the deployment, not the
 *   account.
 *
 * `statusCode` is checked against the status actually answered so a cached or
 * replayed envelope for some other status cannot pass as this one.
 */
async function isAuthnRefusal(
  response: Response,
  signal: AbortSignal,
): Promise<boolean> {
  let payload: unknown;
  try {
    payload = await untilAborted(response.json(), signal);
  } catch {
    return false;
  }
  return isRefusalBody(payload, response.status);
}

function isRefusalBody(payload: unknown, status: number): boolean {
  return (
    isRecord(payload) &&
    payload.statusCode === status &&
    typeof payload.error === "string" &&
    !("message" in payload)
  );
}

/**
 * Only Sign-in's explicit needs_reauth verdict survives a restart. A bare
 * 401 still ends this attempt but could come from a proxy.
 *
 * Sign-in stamps `revocation_scope` only on the per-user epoch gate — the routine "sign out
 * everywhere" tokenVersion bump — and deliberately omits it on the
 * fork-suspicious rejects (burned replay past grace, family kill), so ABSENCE
 * is itself the signal that something unusual happened.
 *
 * DIRECTION OF THE UNKNOWN CASE, and it is copied rather than re-derived. The
 * host already settled this at `traycer-host/src/coordination/coordination-api.ts`
 * (`readRevocationScope`): an exact match on `"user_epoch"`, and `null` for
 * absent, malformed OR unrecognised values — so an unknown scope falls in with
 * the fork-suspicious ones and fails toward paging. Writing this as
 * `scope === "user_epoch" ? routine : ...` and letting everything else read as
 * routine inverts that: a scope value added to authn tomorrow would silently
 * downgrade an unfamiliar rejection to the benign branch on every older client.
 * Two readers of one wire field disagreeing about the unknown case is the same
 * defect class as two surfaces disagreeing about entitlement.
 *
 * An unreadable body gives a null scope on installed clients. On the website
 * it gives no verdict at all, since a refusal would sign out every tab.
 */
async function readRefreshRejection(
  response: Response,
  signal: AbortSignal,
  clientKind: AuthRefreshRequest["clientKind"],
): Promise<AuthTokenRefreshResult> {
  let payload: unknown;
  try {
    payload = await untilAborted(response.json(), signal);
  } catch {
    payload = null;
  }
  // A gateway's answer must not end the shared sign-in in every browser tab.
  if (clientKind === "web" && !isRefusalBody(payload, response.status))
    return { kind: "network-error" };
  const body = isRecord(payload) ? payload : null;
  const revoked =
    body?.revocation_scope === "user_epoch" ||
    (isRecord(body?.error) && body.error.revocation_scope === "user_epoch");
  const needsReauth =
    response.status === 401 &&
    body?.statusCode === 401 &&
    typeof body.error === "string" &&
    body.reason === "needs_reauth";
  return {
    kind: "rejected",
    rejection: {
      kind: "credential",
      revocation: revoked ? "user-epoch" : null,
    },
    ...(needsReauth ? { needsReauth: true } : {}),
  };
}

async function refreshAuthTokenOnceViaHttp(
  authnBaseUrl: string,
  token: string,
  refreshToken: string,
  clientKind: AuthRefreshRequest["clientKind"],
  rotationCode: string | null,
  signal: AbortSignal,
): Promise<AuthTokenRefreshResult | { readonly kind: "unreadable" }> {
  let response: Response;
  try {
    response = await untilAborted(
      authnFetch(authnApiUrl(authnBaseUrl, "api/v3/auth/refresh"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          refreshToken,
          ...(clientKind === null ? {} : { clientKind }),
          ...(rotationCode === null ? {} : { rotationCode }),
        }),
        // Never follow a redirect: the body carries the refresh token.
        redirect: "manual",
        signal,
      }),
      signal,
    );
  } catch {
    return { kind: "network-error" };
  }

  // 400/401 rejects the pair (on web only with the server's error body).
  // 403/404 is about the account only on authn's own answer. A missing
  // deployment can also return 404. Every other non-2xx is `network-error`.
  if (response.status === 403 || response.status === 404) {
    return (await isAuthnRefusal(response, signal))
      ? { kind: "rejected", rejection: { kind: "account" } }
      : { kind: "network-error" };
  }

  if (response.status === 400 || response.status === 401) {
    return readRefreshRejection(response, signal, clientKind);
  }

  // Redirects (including opaque redirects with status zero) and a concurrent
  // refresh in progress (409) give no verdict on the credential.
  if (response.status < 200 || response.status >= 300) {
    return { kind: "network-error" };
  }

  const rotated = await readRotatedTokens(response, signal);
  if (rotated.kind === "transient") {
    return { kind: "network-error" };
  }
  if (rotated.kind === "invalid") {
    return { kind: "unreadable" };
  }
  return {
    kind: "refreshed",
    token: rotated.token,
    refreshToken: rotated.refreshToken,
  };
}

/**
 * Outcome of reading the rotated `{ token, refreshToken }` pair from a 2xx
 * token-mint body:
 *   - `ok`        - a valid non-empty pair;
 *   - `invalid`   - the body is malformed or missing a field (terminal);
 *   - `transient` - the body read was aborted/timed out after headers arrived
 *                   (retriable; must NOT be treated as a bad body).
 */
export type RotatedTokensOutcome =
  | {
      readonly takeoverIntentId?: string;
      readonly kind: "ok";
      readonly token: string;
      readonly refreshToken: string;
    }
  | {
      readonly kind: "invalid";
      /**
       * Boxed when the body READ threw something other than a parse failure:
       * the connection ended or stalled mid-body (undici's `terminated` with
       * `cause.code = UND_ERR_SOCKET`, `UND_ERR_BODY_TIMEOUT`), so no complete
       * body ever arrived. `null` for a body that arrived and is not a token
       * pair. The outcome is `invalid` either way, as it always was; the box
       * only lets a caller that logs say WHY.
       */
      readonly readFailure: { readonly error: unknown } | null;
    }
  | { readonly kind: "transient" };

/**
 * Parses the rotated `{ token, refreshToken }` pair from a 2xx token-mint
 * response body. Exported so the device-flow client (`device-auth.ts`) can
 * reuse the exact same 200-body shape that `exchange-code` / `refresh` use,
 * without duplicating the field validation. A body-read abort/timeout is
 * reported as `transient` so callers keep it retriable instead of collapsing it
 * into a terminal bad-body outcome; a malformed/missing-field body is `invalid`.
 */
export async function readRotatedTokens(
  response: Response,
  signal: AbortSignal,
): Promise<RotatedTokensOutcome> {
  let body: unknown;
  try {
    body = await untilAborted(response.json(), signal);
  } catch (error) {
    if (abortCauseOf(error) !== null) return { kind: "transient" };
    return {
      kind: "invalid",
      readFailure: error instanceof SyntaxError ? null : { error },
    };
  }

  if (body === null || typeof body !== "object") {
    return { kind: "invalid", readFailure: null };
  }

  const record = body as Record<string, unknown>;
  const token = record.token;
  const refreshToken = record.refreshToken;
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof refreshToken !== "string" ||
    refreshToken.length === 0
  ) {
    return { kind: "invalid", readFailure: null };
  }

  return {
    kind: "ok",
    token,
    refreshToken,
    ...(typeof record.takeoverIntentId === "string" &&
      record.takeoverIntentId.length > 0 &&
      record.takeoverIntentId.length <= 256 && {
        takeoverIntentId: record.takeoverIntentId,
      }),
  };
}

export function authnApiUrl(authnBaseUrl: string, path: string): string {
  return new URL(
    path,
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  ).toString();
}
